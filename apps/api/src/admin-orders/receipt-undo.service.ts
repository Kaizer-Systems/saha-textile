import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	LedgerEntry,
	type OrderPayment,
	type ReceiptBounced,
	type ReceiptEnteredWrongly,
	type ReceiptUndoWay,
	type ReceiptUndone,
} from '@saha-textile/contracts';
import {
	bouncedNote,
	istDay,
	paymentUndoRefusal,
	receiptTakenBack,
	receiptWay,
	roundMoney,
	tdsKeptShares,
	type LedgerRepository,
	type OrderPaymentRepository,
	type TaxInvoiceRepository,
	type TdsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { receivedFacts } from '../date-rules/records-books';
import {
	LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TDS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService, businessReceiptKey } from '../ledger/books-posting';
import { LedgerService } from '../ledger/ledger.service';
import { BusinessesService } from '../orders-setup/businesses.service';
import { OpeningBills } from '../party-openings/opening-bills';
import { AccountMoneyService } from '../party-openings/account-money.service';
import { AdminOrdersService, type Actor } from './admin-orders.service';

const refuse = (code: string, params?: Record<string, string | number>) =>
	new BadRequestException(accountsRefusal(code, params));
const paise = (inr: number): number => Math.round(inr * 100);

/**
 * A run meeting what an earlier one wrote (the same account row by its id, the same voucher by its key, its entry
 * already turned round, a payment already taken back): the earlier one stands and this one changed nothing.
 */
const metTheFirst = (error: unknown): boolean =>
	(error as { code?: number } | null)?.code === 11000 ||
	/duplicate|receipt_changed|already_reversed/i.test((error as Error | null)?.message ?? '');

/** What a business receipt settled: its payments on orders, its part of each opening bill, and what TDS keeps settled. */
interface ReceiptSettled {
	orders: OrderPayment[];
	openings: Awaited<ReturnType<OpeningBills['settledBy']>>;
	kept: { orderId: string; amountINR: number }[];
}

/** Why a receipt already taken back is not taken back in the other way. */
const TAKEN_BACK = { bounced: 'receipt_already_bounced', entered_wrongly: 'receipt_already_reversed' } as const;

/** The key of the entry an order payment posted (books-posting). */
const paymentKey = (paymentId: string): string => `receipt:${paymentId}`;

/**
 * "Cheque bounced" and "Receipt entered wrongly" (audit A-31, C-03; owner, 23 and 24 Dec 2026): the two ways a
 * recorded receipt is taken back, on a business's receipt on account and on an order payment a person typed in.
 *
 * - **Entered wrongly**: the receipt never happened. All of it goes back: its entry (and the TDS leg, when it was
 *   booked apart) is turned round, the customer's account gets its reversing rows, the TDS row is marked reversed,
 *   and every order it settled stops counting it. Dated the day asked (today by default), in an open month; refused
 *   when an accepted bank line is matched to it (the money did come: it is a bounce, or the match is wrong).
 * - **Bounced**: the money came and failed. The entry is turned round on the bank's return day (never after today,
 *   never before the receipt); when that month is shut the person is offered the first open day (`bookOn`). TDS the
 *   customer deducted stands: it is booked again against the customer and keeps settling the same orders, oldest
 *   first. A bank's charge passed on is an ordinary entry, only when the person adds it with its amount and ledger.
 *
 * A receipt the books never took (recorded before they were set up, or not posted late yet) has nothing to turn round,
 * and once taken back it is never posted. A bounce books its TDS and the bank's charge all the same, so the customer's
 * account and Customers agree; while the books are not set up, "Post them" books both afterwards, under the same keys.
 * A cheque from before the books start is in the opening balances: returned since, it goes back out of Customers and its
 * bank on the return day. One entered wrongly from before them posts nothing: the opening balances were wrong.
 *
 * Both are linked reversals through `LedgerService.reverseByKey`, each under its own key (`<key>:undo`,
 * `<key>:bounced`: one journal voucher per idempotency key, `once-per.ts`), and each payment is taken back by one
 * guarded write (`voidPayment`). Everything is one transaction: a double click or two API copies make one. A business
 * receipt's transaction takes the account's turn first and reads there what the receipt settled (`inTurn`).
 *
 * The order's money is never patched: a voided payment simply stops counting in the one order money rule, and
 * `AdminOrdersService.settle` works the balance out again from it. An on-account invoice's due is not stored either;
 * its "nothing left due" mark is taken off so the reminder round reads it again.
 */
@Injectable()
export class ReceiptUndoService {
	constructor(
		private readonly businesses: BusinessesService,
		private readonly orders: AdminOrdersService,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'forDocument' | 'append'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'findById' | 'listByReceiptNumber' | 'voidPayment'>,
		@Inject(TDS_REPOSITORY) private readonly tds: Pick<TdsRepository, 'reverseReceivables'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'reopenCredit'>,
		@Inject(LedgerService)
		private readonly books: Pick<
			LedgerService,
			'voucherByKey' | 'chart' | 'undoHold' | 'reverseByKey' | 'lateDayFor' | 'beforeBooks'
		>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(BooksPostingService)
		private readonly posting: Pick<
			BooksPostingService,
			'owedAgain' | 'takesDay' | 'bouncedOpening' | 'bouncedTds' | 'bounceCharge'
		>,
		@Inject(OpeningBills) private readonly openings: Pick<OpeningBills, 'settledBy' | 'settle' | 'unsettle'>,
		@Inject(AccountMoneyService) private readonly accountMoney: Pick<AccountMoneyService, 'takeTurn' | 'usedOf'>,
		/** The date rules: the day the bank returned a cheque. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/** The day a bounce's entries are dated: the return day, or the first open day the person accepted. */
	private async bounceDay(
		write: ReceiptBounced,
		receivedOn: string,
		sourceType: 'businessReceipt' | 'orderPayment',
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<string> {
		await checkDay(this.dates, 'businessReceipt.returnedOn', write.returnedOn, principal, {
			record: receivedFacts(receivedOn),
			now,
		});
		const mayPost = !!principal?.permissions.includes('accounts.lock');
		const { postOn, why } = await this.books.lateDayFor(write.returnedOn, sourceType, mayPost, istDay(now));
		if (!why) return write.returnedOn;
		// The return day's month is shut: offered once, taken only when the person sends that same day back.
		if (!postOn || write.bookOn !== postOn)
			throw refuse(`voucher_problem:${why}`, postOn ? { bookOn: postOn } : undefined);
		return postOn;
	}

	/**
	 * Takes each payment back by its guarded write and works each order's money out again by the order money rule,
	 * inside the caller's transaction. A payment that no longer stands as it was read undoes the whole transaction.
	 */
	private async takeBack(
		shares: readonly OrderPayment[],
		voided: NonNullable<OrderPayment['voided']>,
		/** What each order keeps settled after it (a bounced receipt's TDS), written as a payment of its own. */
		kept: readonly { orderId: string; amountINR: number }[],
		receipt: { number: string | null; receivedOn: string },
		actor: Actor,
		context: TransactionContext,
		now: Date,
	): Promise<string[]> {
		for (const share of shares)
			if (!(await this.payments.voidPayment(share.id, voided, context)))
				throw new ConflictException(accountsRefusal('receipt_changed'));
		const orderIds = [...new Set(shares.map((share) => share.orderId))];
		for (const orderId of orderIds) {
			const order = await this.orders.get(orderId);
			await this.orders.settle(order, order.revision, actor, now.toISOString(), context, {
				kind: 'payment',
				comment: voided.reason,
				detail: {
					undone: voided.why,
					amountINR: -roundMoney(
						shares.filter((s) => s.orderId === orderId).reduce((sum, s) => sum + s.amountINR, 0),
					),
					receipt: receipt.number,
					on: voided.on,
				},
			});
			const stays = kept.find((share) => share.orderId === orderId);
			if (stays)
				// The TDS that stands is a payment of its own on the order; recording it settles the order again.
				await this.orders.settleFromReceipt(
					orderId,
					{
						amountINR: stays.amountINR,
						receiptNumber: receipt.number,
						reference: 'TDS deducted',
						receivedOn: receipt.receivedOn,
					},
					actor,
					context,
					now,
				);
			// What an invoice on credit still owes is worked out from the order's money, never stored: it is read again.
			await this.invoices.reopenCredit(orderId, context);
		}
		return orderIds;
	}

	/** A business receipt's rows on the account, and how it stands. */
	private async receiptOf(businessId: string, receiptId: string) {
		await this.businesses.get(businessId);
		const rows = (await this.accounts.forDocument(receiptId)).filter((row) => row.businessId === businessId);
		// A payment on one order has its own two actions on that order's page: here only the account's own receipts.
		const receipt = rows.find((row) => row.kind === 'receipt' && row.documentType === 'receipt');
		if (!receipt) throw new NotFoundException(accountsRefusal('receipt_not_found'));
		const tdsRow = rows.find((row) => row.kind === 'tdsDeducted') ?? null;
		const standing = receiptTakenBack(rows);
		return { receipt, tdsRow, standing, amountINR: -receipt.amountINR, tdsINR: tdsRow ? -tdsRow.amountINR : 0 };
	}

	/** The receipt's shares of its orders that still count, each checked: one a refund reached stops the undo. */
	private async sharesOf(receiptNumber: string | null): Promise<OrderPayment[]> {
		if (!receiptNumber) return [];
		const shares = (await this.payments.listByReceiptNumber(receiptNumber)).filter(
			(payment) => payment.method === 'onAccount' && payment.state !== 'void',
		);
		for (const share of shares) {
			const why = paymentUndoRefusal(share, 'receipt');
			if (why) throw refuse(why);
		}
		return shares;
	}

	/**
	 * What the receipt settled: orders, and the customer's opening bills, which are the older. Refused while money it
	 * left on the account was put on an order since: that order would then be paid with nothing.
	 */
	private async settledBy(receipt: LedgerEntry, totalINR: number, tdsStaysINR: number): Promise<ReceiptSettled> {
		const orders = await this.sharesOf(receipt.documentNumber);
		const openings = await this.openings.settledBy(receipt.businessId, receipt.documentId);
		const all = [...openings.map(({ id, share }) => ({ orderId: id, amountINR: share.amountINR })), ...orders];
		const kept = tdsKeptShares(all, tdsStaysINR);
		const sum = (list: readonly { amountINR: number }[]) => list.reduce((each, row) => each + row.amountINR, 0);
		const leftINR = await this.accountMoney.usedOf(
			receipt.businessId,
			roundMoney(totalINR - tdsStaysINR + sum(kept) - sum(all)),
		);
		if (leftINR !== null) throw refuse('receipt_left_over_used', { leftINR });
		return { orders, openings, kept };
	}

	/**
	 * The account's turn, the first thing of a business receipt's undo, and only then what the receipt settled: money it
	 * left on the account can't be put on an order between that check and the undo. Null when another run took the
	 * receipt back in the same way while this one waited: what that run did is the answer.
	 */
	private async inTurn(
		receipt: LedgerEntry,
		way: ReceiptUndoWay,
		totalINR: number,
		tdsStaysINR: number,
		context: TransactionContext,
	): Promise<ReceiptSettled | null> {
		await this.accountMoney.takeTurn(receipt.businessId, context);
		const { standing } = await this.receiptOf(receipt.businessId, receipt.documentId);
		if (standing === way) return null;
		if (standing) throw refuse(TAKEN_BACK[standing]);
		return this.settledBy(receipt, totalINR, tdsStaysINR);
	}

	/** The receipt's part of each opening bill taken off again; the TDS that stands after a bounce goes on settling it. */
	private async takeOffOpenings(
		receipt: LedgerEntry,
		{ openings, kept }: ReceiptSettled,
		voided: NonNullable<OrderPayment['voided']>,
		reversal: { number: string | null } | null,
		context: TransactionContext,
	): Promise<void> {
		const { on, reason, at, by } = voided;
		for (const { id, share } of openings) {
			const undone = { on, reason, at, by, number: reversal?.number ?? null };
			await this.openings.unsettle(id, receipt.documentId, undone, at, context);
			const stays = kept.find((row) => row.orderId === id);
			if (!stays) continue;
			const { cashINR: _cash, ...rest } = share;
			await this.openings.settle(id, { ...rest, amountINR: stays.amountINR }, at, context);
		}
	}

	/**
	 * A row on the customer's account for a receipt taken back. Its id is made from the receipt and what the row is,
	 * so the same row can be written once only (an `_id` is unique by nature): a second run, or another API copy at
	 * the same moment, meets a duplicate and its whole transaction is undone.
	 */
	private accountRow(
		receipt: LedgerEntry,
		what: 'bounced' | 'reversed' | 'reversed_tds' | 'bounce_charge',
		kind: LedgerEntry['kind'],
		amountINR: number,
		note: string,
		reversalOf: string | null,
		actor: Actor,
		now: Date,
	): LedgerEntry {
		return LedgerEntry.parse({
			id: `led_${receipt.documentId}_${what}`,
			businessId: receipt.businessId,
			side: 'receivable',
			kind,
			amountINR,
			documentType: 'receipt',
			documentId: receipt.documentId,
			documentNumber: receipt.documentNumber,
			note: note.slice(0, 500),
			reversalOf,
			at: now.toISOString(),
			by: actor.id ?? 'system',
		});
	}

	/** "Receipt entered wrongly" on a business's receipt on account. */
	async receiptEnteredWrongly(
		businessId: string,
		receiptId: string,
		write: ReceiptEnteredWrongly,
		principal: AuthenticatedPrincipal | undefined,
		actor: Actor,
		now = new Date(),
	): Promise<ReceiptUndone> {
		const found = await this.receiptOf(businessId, receiptId);
		const today = istDay(now);
		const on = write.on ?? today;
		const key = businessReceiptKey(receiptId);
		if (found.standing === 'bounced') throw refuse(TAKEN_BACK.bounced);
		if (found.standing === 'entered_wrongly') return this.done('entered_wrongly', on, key, []);
		// The TDS leg of a receipt recorded before it was booked with the receipt has its own entry (books-catch-up).
		const keys = [key, `${key}:tds`];
		const hold = await this.books.undoHold(keys, on, today);
		if (hold) throw refuse(hold);
		const totalINR = roundMoney(found.amountINR + found.tdsINR);
		const mayPost = !!principal?.permissions.includes('accounts.lock');
		const receivedOn = istDay(new Date(found.receipt.at));
		const standing = async () => (await this.receiptOf(businessId, receiptId)).standing;
		const result = await this.once('entered_wrongly', on, key, standing, async (context) => {
			const settled = await this.inTurn(found.receipt, 'entered_wrongly', totalINR, 0, context);
			if (!settled) return this.done('entered_wrongly', on, key, []);
			let voucherId: string | null = null;
			for (const each of keys) {
				const reversal = await this.books.reverseByKey(
					each,
					{
						date: on,
						reason: `Receipt ${found.receipt.documentNumber ?? ''} entered wrongly: ${write.reason}`,
						idempotencyKey: `${each}:undo`,
					},
					context,
					actor.id,
					mayPost,
				);
				voucherId = voucherId ?? reversal?.id ?? null;
			}
			const voided = {
				why: 'entered_wrongly' as const,
				on,
				reason: write.reason,
				at: now.toISOString(),
				by: actor.id,
				voucherId,
			};
			const orderIds = await this.takeBack(
				settled.orders,
				voided,
				[],
				{ number: found.receipt.documentNumber, receivedOn },
				actor,
				context,
				now,
			);
			await this.takeOffOpenings(found.receipt, settled, voided, null, context);
			// Copied values: the reversing rows carry the receipt's own number and amounts, kept as issued.
			await this.accounts.append(
				this.accountRow(
					found.receipt,
					'reversed',
					'receiptReversed',
					found.amountINR,
					write.reason,
					found.receipt.id,
					actor,
					now,
				),
				context,
			);
			if (found.tdsRow)
				await this.accounts.append(
					this.accountRow(
						found.receipt,
						'reversed_tds',
						'reversal',
						found.tdsINR,
						`TDS ${found.tdsRow.note ?? ''}: ${write.reason}`,
						found.tdsRow.id,
						actor,
						now,
					),
					context,
				);
			await this.tds.reverseReceivables(receiptId, context);
			return { way: 'entered_wrongly' as const, on, bookedOn: on, voucherId, orderIds };
		});
		return result;
	}

	/** "Cheque bounced" on a business's receipt on account. */
	async receiptBounced(
		businessId: string,
		receiptId: string,
		write: ReceiptBounced,
		principal: AuthenticatedPrincipal | undefined,
		actor: Actor,
		now = new Date(),
	): Promise<ReceiptUndone> {
		const found = await this.receiptOf(businessId, receiptId);
		const key = businessReceiptKey(receiptId);
		if (found.standing === 'entered_wrongly') throw refuse(TAKEN_BACK.entered_wrongly);
		if (found.standing === 'bounced') return this.done('bounced', write.returnedOn, key, []);
		// The day the cheque came, also when its receipt was booked later because that month was shut.
		const receivedOn = istDay(new Date(found.receipt.at));
		const mayPost = !!principal?.permissions.includes('accounts.lock');
		const asked = await this.bounceDay(write, receivedOn, 'businessReceipt', principal, now);
		const totalINR = roundMoney(found.amountINR + found.tdsINR);
		const charge = write.charge;
		if (charge) {
			const ledger = (await this.books.chart()).ledgers.find((l) => l.id === charge.ledgerId);
			if (!ledger || ledger.active === false || !ledger.handPosting) throw refuse('bounce_charge_ledger');
		}
		const receipt = { id: receiptId, number: found.receipt.documentNumber };
		const standing = async () => (await this.receiptOf(businessId, receiptId)).standing;
		const result = await this.once('bounced', write.returnedOn, key, standing, async (context) => {
			const settled = await this.inTurn(found.receipt, 'bounced', totalINR, found.tdsINR, context);
			if (!settled) return this.done('bounced', write.returnedOn, key, []);
			// Read in the account's turn: "Post them" may have posted the receipt while this one waited.
			const original = await this.books.voucherByKey(key, context);
			// A receipt booked late sits after its own day: its reversal is never dated before it.
			const postOn = original && original.date > asked ? original.date : asked;
			const reversal = await this.books.reverseByKey(
				key,
				{
					date: postOn,
					reason: `Cheque bounced on ${write.returnedOn}, receipt ${receipt.number}: ${write.reason}`,
					idempotencyKey: `${key}:bounced`,
				},
				context,
				actor.id,
				mayPost,
			);
			const at = { locationId: original?.lines[0]?.locationId, mayPostWhenClosed: mayPost };
			// The day was settled above (the return day, or the first open day the person accepted).
			const onReturn = { ...at, date: postOn, late: 'never' as const };
			// Received before the books start, returned since. When both lie before them, the opening balances hold both.
			const inOpening =
				!original &&
				(await this.books.beforeBooks(receivedOn)) &&
				(await this.posting.takesDay(write.returnedOn));
			const money = { amountINR: found.amountINR, returnedOn: write.returnedOn, way: receiptWay(found.receipt) };
			const wentBack = inOpening
				? await this.posting.bouncedOpening(receipt, money, onReturn, context, actor.id)
				: reversal;
			// The TDS the customer deducted stands. Held by the receipt's own entry, it went back with the rest and is booked
			// again against them on the same day; booked apart (`<key>:tds`), it was not touched. A receipt the books never
			// took has it booked alone, on the receipt's own day as if its money had come and gone, or by itself on the
			// first open day after it when that month is shut.
			if (original && original.totalPaise > paise(found.amountINR))
				await this.posting.bouncedTds(receipt, found.tdsINR, onReturn, context, actor.id);
			else if (!original && found.tdsINR && (await this.posting.takesDay(receivedOn)))
				await this.posting.bouncedTds(
					receipt,
					found.tdsINR,
					{ ...at, date: receivedOn, late: 'automatic' },
					context,
					actor.id,
				);
			const passedOn = charge && { ...charge, returnedOn: write.returnedOn };
			if (passedOn && (await this.posting.takesDay(postOn)))
				await this.posting.bounceCharge(receipt, passedOn, onReturn, context, actor.id);
			const voided = {
				why: 'bounced' as const,
				on: write.returnedOn,
				reason: write.reason,
				at: now.toISOString(),
				by: actor.id,
				voucherId: wentBack?.id ?? null,
			};
			const orderIds = await this.takeBack(
				settled.orders,
				voided,
				settled.kept,
				{ number: found.receipt.documentNumber, receivedOn },
				actor,
				context,
				now,
			);
			await this.takeOffOpenings(found.receipt, settled, voided, wentBack, context);
			// Copied values: the rows carry the receipt's own number and the amounts of the day, kept as issued.
			await this.accounts.append(
				this.accountRow(
					found.receipt,
					'bounced',
					'receiptBounced',
					found.amountINR,
					bouncedNote(write.returnedOn, write.reason),
					found.receipt.id,
					actor,
					now,
				),
				context,
			);
			if (charge)
				await this.accounts.append(
					{
						...this.accountRow(
							found.receipt,
							'bounce_charge',
							'bounceCharge',
							charge.amountINR,
							`Bank's charge, cheque returned on ${write.returnedOn}`,
							null,
							actor,
							now,
						),
						// Copied values, kept as recorded on purpose: "Post them" books the charge by them when the books
						// were not set up yet.
						charge: { ledgerId: charge.ledgerId, returnedOn: write.returnedOn, postOn },
					},
					context,
				);
			return {
				way: 'bounced' as const,
				on: write.returnedOn,
				bookedOn: postOn,
				voucherId: wentBack?.id ?? null,
				orderIds,
			};
		});
		return result;
	}

	/**
	 * Runs an action's one transaction. A run that meets what an earlier one wrote (a double click, a retry, another
	 * API copy at the same moment) is undone whole by the database. It answers what the earlier one did when that took
	 * the money back in the same way; taken back in the other way, this one is refused and says so.
	 */
	private async once(
		way: ReceiptUndoWay,
		on: string,
		key: string,
		standing: () => Promise<ReceiptUndoWay | null>,
		work: (context: TransactionContext) => Promise<ReceiptUndone>,
	): Promise<ReceiptUndone> {
		try {
			return await this.transactions.withTransaction(work);
		} catch (error) {
			const now = metTheFirst(error) ? await standing() : null;
			if (now === way) return this.done(way, on, key, []);
			throw now ? refuse(TAKEN_BACK[now]) : error;
		}
	}

	/** An order payment a person typed in, read for either action; one already taken back answers how it stands. */
	private async paymentOf(orderId: string, paymentId: string): Promise<OrderPayment> {
		const payment = await this.payments.findById(paymentId);
		if (!payment || payment.orderId !== orderId) throw new NotFoundException(accountsRefusal('payment_not_found'));
		return payment;
	}

	private async done(way: ReceiptUndoWay, on: string, key: string, orderIds: string[]): Promise<ReceiptUndone> {
		// Asked again (a second press, another copy): what the first one did.
		const original = await this.books.voucherByKey(key);
		const reversal = await this.books.voucherByKey(`${key}:${way === 'bounced' ? 'bounced' : 'undo'}`);
		return {
			way,
			on,
			bookedOn: reversal?.date ?? on,
			voucherId: reversal?.id ?? original?.reversedById ?? null,
			orderIds,
		};
	}

	/**
	 * Either action on an order payment a person typed in: its whole entry turned round, what its money had already paid
	 * owed again on Customers (`BooksPostingService.owedAgain`), and the order worked out again.
	 */
	private async orderPaymentUndone(
		orderId: string,
		paymentId: string,
		way: ReceiptUndoWay,
		write: { on: string; postOn: string; reason: string },
		mayPost: boolean,
		actor: Actor,
		now: Date,
	): Promise<ReceiptUndone> {
		const payment = await this.paymentOf(orderId, paymentId);
		const key = paymentKey(payment.id);
		const standing = async () => (await this.paymentOf(orderId, paymentId)).voided?.why ?? null;
		return this.once(way, write.on, key, standing, async (context) => {
			// Read in this transaction: "Post them" may post the payment at this moment. It writes the payment's record, as
			// the void below does, so whichever is second starts again and reads what the first one did.
			const original = await this.books.voucherByKey(key, context);
			const postOn = original && original.date > write.postOn ? original.date : write.postOn;
			const reversal = await this.books.reverseByKey(
				key,
				{
					date: postOn,
					reason:
						way === 'bounced'
							? `Cheque bounced on ${write.on}: ${write.reason}`
							: `Payment entered wrongly: ${write.reason}`,
					idempotencyKey: `${key}:${way === 'bounced' ? 'bounced' : 'undo'}`,
				},
				context,
				actor.id,
				mayPost,
			);
			// Its money already used (an invoice took it): the customer owes that invoice again, on Customers.
			const order = await this.orders.get(orderId);
			await this.posting.owedAgain(payment, order.orderNumber, postOn, context, actor.id, mayPost);
			const voided = {
				why: way,
				on: write.on,
				reason: write.reason,
				at: now.toISOString(),
				by: actor.id,
				voucherId: reversal?.id ?? null,
			};
			const orderIds = await this.takeBack(
				[payment],
				voided,
				[],
				{
					number: payment.receiptNumber,
					receivedOn: payment.receivedOn ?? istDay(new Date(payment.recordedAt)),
				},
				actor,
				context,
				now,
			);
			return { way, on: write.on, bookedOn: postOn, voucherId: reversal?.id ?? null, orderIds };
		});
	}

	/** "Receipt entered wrongly" on an order payment typed in by hand. */
	async paymentEnteredWrongly(
		orderId: string,
		paymentId: string,
		write: ReceiptEnteredWrongly,
		principal: AuthenticatedPrincipal | undefined,
		actor: Actor,
		now = new Date(),
	): Promise<ReceiptUndone> {
		const payment = await this.paymentOf(orderId, paymentId);
		const today = istDay(now);
		const on = write.on ?? today;
		if (payment.state === 'void' && payment.voided) {
			if (payment.voided.why !== 'entered_wrongly') throw refuse(TAKEN_BACK.bounced);
			return this.done('entered_wrongly', payment.voided.on, paymentKey(payment.id), [orderId]);
		}
		const why = paymentUndoRefusal(payment, 'order');
		if (why) throw refuse(why);
		const hold = await this.books.undoHold([paymentKey(payment.id)], on, today);
		if (hold) throw refuse(hold);
		return this.orderPaymentUndone(
			orderId,
			paymentId,
			'entered_wrongly',
			{ on, postOn: on, reason: write.reason },
			!!principal?.permissions.includes('accounts.lock'),
			actor,
			now,
		);
	}

	/** "Cheque bounced" on an order payment typed in by hand. A bank's charge is not offered here: the order's buyer has no account to carry it. */
	async paymentBounced(
		orderId: string,
		paymentId: string,
		write: ReceiptBounced,
		principal: AuthenticatedPrincipal | undefined,
		actor: Actor,
		now = new Date(),
	): Promise<ReceiptUndone> {
		const payment = await this.paymentOf(orderId, paymentId);
		if (payment.state === 'void' && payment.voided) {
			if (payment.voided.why !== 'bounced') throw refuse(TAKEN_BACK.entered_wrongly);
			return this.done('bounced', payment.voided.on, paymentKey(payment.id), [orderId]);
		}
		const why = paymentUndoRefusal(payment, 'order');
		if (why) throw refuse(why);
		if (write.charge) throw refuse('bounce_charge_needs_account');
		const mayPost = !!principal?.permissions.includes('accounts.lock');
		const receivedOn = payment.receivedOn ?? istDay(new Date(payment.recordedAt));
		const postOn = await this.bounceDay(write, receivedOn, 'orderPayment', principal, now);
		return this.orderPaymentUndone(
			orderId,
			paymentId,
			'bounced',
			{ on: write.returnedOn, postOn, reason: write.reason },
			mayPost,
			actor,
			now,
		);
	}
}
