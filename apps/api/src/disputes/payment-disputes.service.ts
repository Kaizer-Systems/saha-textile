import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type ChargebackRecovery,
	type ChargebackRecoveryMethod,
	type ChargebackRecoveryWrite,
	type ChargebackWriteOffApprove,
	type ChargebackWriteOffWrite,
	type DisputeHoldReleaseWrite,
	type CreditNote,
	type CustomerOwedRow,
	type CreditNoteRefund,
	type DateStamp,
	type DisputeLostPreview,
	type Order,
	type OrderDisputesView,
	type OrderHistoryEntry,
	type OrderPayment,
	PaymentDispute,
	type PaymentDisputeCloseWrite,
	type PaymentDisputeConfirmWrite,
	type PaymentDisputeDiscardWrite,
	type PaymentDisputeKind,
	type PaymentDisputeOpenWrite,
	type PaymentDisputeSource,
	PaymentGatewayId,
	type WorklistRow,
	type VoucherSourceType,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	bankLanding,
	caseAnswered,
	casesToldTwice,
	casesWaiting,
	cashBuyerOf,
	chargebackRecoveryPosting,
	chargebackWriteOffPosting,
	type CreditNoteRepository,
	CUSTOMER_WALLET_LEDGER_NAME,
	defaultStockLocation,
	disputableLeft,
	disputedShareINR,
	disputeHoldsAfter,
	type DisputeHoldStep,
	disputeLostPosting,
	disputeOpenPosting,
	disputeOwedINR,
	disputeWonPosting,
	istDay,
	ledgerClass,
	type LocationRepository,
	type LostSplit,
	lostSplit,
	type MoneyLandingRepository,
	type OrderPaymentRepository,
	type PaymentDisputeRepository,
	receiptLanding,
	resolveRole,
	roundMoney,
	StaleRevisionError,
	standingDispute,
	type TaxInvoiceRepository,
	toPaise,
	type TransactionContext,
	type TransactionManagerPort,
	upiLanding,
	walletOwner,
} from '@saha-textile/core-domain';

import { AdminOrdersService } from '../admin-orders/admin-orders.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CashPayments } from '../cash/cash-payments';
import { CashReceiptLimit } from '../cash/cash-receipt-limit';
import { addingOnce } from '../common/once/adding-once';
import { DateRulesService } from '../date-rules/date-rules.service';
import { afterPaymentFacts, disputeStepFacts, paypalPaymentOf } from '../date-rules/records-money';
import {
	ADMIN_ORDER_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	LOCATION_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import type { ReceiptPayment } from '../documents/record-prints';
import { BooksPostingService } from '../ledger/books-posting';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { refuseOthersCashBox } from '../returns/refund-cash-box';
import { refuseWhileRefundIsSent, ReturnsService } from '../returns/returns.service';
import { RefundReask } from './refund-reask';
import { WalletService } from '../wallet/wallet.service';

type Ref = { role: string } | { id: string };
/** An online payment, which a buyer or their bank can dispute with its gateway. */
type DisputedPayment = OrderPayment & { gateway: NonNullable<OrderPayment['gateway']> };
/** W18: where a payment back landed, what it keeps of the pick, and the rows to mark used. */
interface RecoveryLanding {
	ledgerId: string;
	facts: Partial<ChargebackRecovery>;
	used: string[];
}
const refuse = (code: string) => new ConflictException(accountsRefusal(code));
/** Somebody else saved the order between a step's reading and its writing: said as a dispute that changed. */
const orderMoved = (error: unknown): never => {
	throw error instanceof StaleRevisionError ? refuse('payment_dispute_changed') : error;
};
/** W19: how many lost cases a customer's page looks through; lost disputes are few, this is only a ceiling. */
const LOST_CASES_SCANNED = 500;
/** W20: a currency's sign for a worklist row ("£" for GBP): zero in that currency, without its digits. */
const currencySymbol = (code: string): string =>
	new Intl.NumberFormat('en-IN', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' })
		.format(0)
		.replace(/[\d.,\s]/g, '');
/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);

/** What a gateway notice or the scheduled check knows of a new case. */
export interface DisputeNotice {
	gateway: string;
	caseId: string;
	/** The disputed payment's gateway reference (PayPal's capture ID). */
	paymentReference: string;
	amount: number;
	currency: string;
	reason: string;
	kind: PaymentDisputeKind;
	source: Exclude<PaymentDisputeSource, 'staff'>;
	openedOn: string;
}

/**
 * Payment disputes and chargebacks (orders chat's three stages, 30 Nov 2026; ledgers agreed with the accounts chat).
 * Stage 1: the gateway took the money (by hand, or a draft from a notice or the scheduled check that staff confirm with
 * the gateway's own figures). Stage 2 (the gateway making up its balance) is never booked here. Stage 3: won or lost,
 * then for a lost one what the customer later pays back, or a write-off a super admin approves.
 */
@Injectable()
export class PaymentDisputesService {
	constructor(
		@Inject(PAYMENT_DISPUTE_REPOSITORY) private readonly records: PaymentDisputeRepository,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<
			OrderPaymentRepository,
			'listByOrder' | 'findByGatewayReference' | 'claimRefund' | 'settleRefund'
		>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly notes: Pick<CreditNoteRepository, 'get'>,
		@Inject(MONEY_LANDING_REPOSITORY) private readonly landing: Pick<MoneyLandingRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly ledger: LedgerService,
		private readonly wallet: WalletService,
		private readonly returns: ReturnsService,
		private readonly log: EditLogService,
		/** Brief 26 revision 8: a gateway's own clearing once it has a bank (the accounts side's helper). */
		@Inject(BooksPostingService) private readonly books: Pick<BooksPostingService, 'gatewayClearing'>,
		/** W18: the method, instrument and place a payment back is taken by, as Record payment's are. */
		@Inject(PaymentMethodsService)
		private readonly methods: Pick<PaymentMethodsService, 'placeOf' | 'resolve' | 'landingFor' | 'markUsed'>,
		/** W17/W18: a payment back gets its receipt, from the RC series every payment on an order takes. */
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'issue'>,
		/**
		 * The order money rule (audit verdict, 23 Dec 2026): what a lost dispute may still take of its payment is the
		 * rule's figure, and the order's summary is worked out again in the dispute's own transaction.
		 */
		@Inject(AdminOrdersService) private readonly orderMoney: Pick<AdminOrdersService, 'moneyOf' | 'moneyMoved'>,
		/** Audit L-09: refunds with no answer from their gateway for the set number of days, as Worklist rows; last. */
		@Optional()
		@Inject(RefundReask)
		private readonly refundsWaiting: Pick<RefundReask, 'worklistRows'> | null = null,
		/** A-65: the limit on cash from one person. The app always wires it: a missing provider stops the start. */
		@Inject(CashReceiptLimit)
		private readonly cashReceipts: Pick<CashReceiptLimit, 'refuseOver'> | null = null,
		/** The date rules (Part 9): which days money may be given. The app always wires them: a missing provider stops the start. */
		@Inject(DateRulesService)
		private readonly dates: Pick<DateRulesService, 'check'> | null = null,
		/** R4-18: the cash boxes a person may use. The app always wires it: a missing provider stops the start. */
		@Inject(CashPayments)
		private readonly cash: Pick<CashPayments, 'leaves'> | null = null,
	) {}

	listForOrder(orderId: string): Promise<PaymentDispute[]> {
		return this.records.listForOrder(orderId);
	}

	/** Wallet brief W13–W17: the order page's disputes, and whether the one looking may approve a write-off. */
	async orderView(orderId: string, principal?: AuthenticatedPrincipal): Promise<OrderDisputesView> {
		const [disputes, canApproveWriteOff] = await Promise.all([
			this.records.listForOrder(orderId),
			this.ledger.isSuperAdmin(principal),
		]);
		return { disputes, canApproveWriteOff };
	}

	/** Drafts and open disputes, oldest first: the staff worklist (and the list for the year-end note). */
	listOpen(limit = 100): Promise<PaymentDispute[]> {
		return this.records.listOpen(limit);
	}

	/** Stage 1 by hand: the case, the rupees the gateway took and its fee, posted at once. */
	async open(orderId: string, write: PaymentDisputeOpenWrite, actorId: string | null, now = new Date()) {
		const order = await this.order(orderId);
		const payment = await this.gatewayPayment(order, write.paymentId);
		const stamp = await this.checkOpened(write.openedOn, payment, now);
		const locationId = await this.locationOf(order);
		const money = await this.moneyOf(write, payment.gateway.id, actorId);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			this.refuseSecond(payment, await this.records.listForOrder(orderId), write.amount);
			// A case of this payment that staff discarded as a draft and now record themselves: the same record again.
			const before = await this.discardedOf(payment.id, payment.gateway.id, write.caseId);
			const id = before?.id ?? `pdp_${randomUUID()}`;
			const voucher = await this.postOpen(
				id,
				write.caseId,
				order,
				write,
				money,
				locationId,
				actorId,
				context,
				stamp,
			);
			const record = await this.withHold(
				order,
				PaymentDispute.parse({
					...write,
					id,
					orderId,
					orderNumber: order.orderNumber,
					paymentId: payment.id,
					gateway: payment.gateway.id,
					source: 'staff',
					status: 'open',
					currency: payment.currency,
					openVoucherId: voucher,
					locationId,
					discards: before?.discards,
					createdAt: at,
					createdBy: actorId,
					confirmedAt: at,
					confirmedBy: actorId,
					updatedAt: at,
				}),
				context,
			);
			const saved = await this.keep(record, before, context);
			await this.noteOnOrder(
				order,
				record,
				'open',
				{ heldINR: write.heldINR },
				actorId,
				at,
				context,
				null,
				'recorded',
			);
			await this.log.append(
				actorId,
				'paymentDispute.open',
				'order',
				orderId,
				[],
				{ caseId: write.caseId },
				context,
			);
			return saved;
		});
	}

	/**
	 * A case a gateway notice or the scheduled check found: a draft on its order, with what is in the wallet of the
	 * disputed payment held, for staff to confirm against the gateway's figures. Once per case, so a later notice of the
	 * same case changes nothing, and one staff discarded comes back only when the gateway says something new of it (core
	 * `caseAnswered`); null when no payment of ours matches. One chargeback can come as two cases (a dispute and
	 * a reversed payment), so another case of a payment whose case still stands, or whose lost cases took all of it, is
	 * kept on that case and makes no second draft (audit A-44); one about another part of the payment has its turn when
	 * that case closes (`nextWaiting`).
	 */
	async draft(notice: DisputeNotice, now = new Date()): Promise<PaymentDispute | null> {
		const told = { ...notice, gatewayReason: notice.reason.slice(0, 120) };
		const known = await this.records.findByCase(notice.gateway, notice.caseId);
		if (known && caseAnswered([known], told)) return known;
		const payment = await this.payments.findByGatewayReference(notice.gateway, notice.paymentReference);
		const order = payment ? await this.orders.findById(payment.orderId) : null;
		if (!payment || !order) return known;
		const locationId = await this.locationOf(order);
		return this.tx.withTransaction(async (context) => {
			const cases = (await this.records.listForOrder(order.id)).filter((one) => one.paymentId === payment.id);
			const answered = caseAnswered(cases, told);
			if (answered) return answered;
			const left = disputableLeft(payment, cases);
			const taken = left > 0 ? undefined : cases.findLast((one) => one.status === 'lost');
			const same = standingDispute(cases, payment.id) ?? taken;
			if (same) return this.alsoNamed(order, same, notice, context);
			return this.makeDraft(order, { ...told, paymentId: payment.id, locationId }, left, now, context);
		});
	}

	/**
	 * A draft as it is saved. It is never for more than its payment has left, so that it can be confirmed (A-44). A case
	 * staff discarded and its gateway has news of is a draft again on its own record, which keeps who discarded it and why.
	 */
	private async makeDraft(
		order: Order,
		told: NonNullable<PaymentDispute['otherCases']>[number] &
			Pick<PaymentDispute, 'paymentId' | 'gateway' | 'locationId' | 'otherCases'>,
		left: number,
		now: Date,
		context: TransactionContext,
	): Promise<PaymentDispute> {
		const at = now.toISOString();
		const before = await this.discardedOf(told.paymentId, told.gateway, told.caseId);
		const record = await this.withHold(
			order,
			PaymentDispute.parse({
				...told,
				id: before?.id ?? `pdp_${randomUUID()}`,
				orderId: order.id,
				orderNumber: order.orderNumber,
				status: 'draft',
				amount: Math.min(told.amount, left),
				reportedAmount: told.amount > left ? told.amount : undefined,
				discards: before?.discards,
				createdAt: at,
				updatedAt: at,
			}),
			context,
		);
		const saved = await this.keep(record, before, context);
		await this.noteOnOrder(order, record, 'draft', { amount: record.amount }, null, at, context, null, 'draft');
		const about = { caseId: record.caseId };
		await this.log.append(null, 'paymentDispute.draft', 'order', order.id, [], about, context);
		return saved;
	}

	/**
	 * In the step that closes a case: the oldest case that waited for it, about another part of the payment, becomes the
	 * payment's draft, and the others wait for that one. None does when lost cases took the whole payment. One that was
	 * discarded before has its turn for the news it waited with.
	 */
	private async nextWaiting(closed: PaymentDispute, now: Date, context: TransactionContext): Promise<void> {
		const [next, ...otherCases] = casesWaiting(closed);
		if (!next) return;
		const known = await this.records.findByCase(closed.gateway, next.caseId);
		if (known && caseAnswered([known], next)) return;
		const { orderId, paymentId, gateway, locationId } = closed;
		const payment = (await this.payments.listByOrder(orderId)).find(({ id }) => id === paymentId) as OrderPayment;
		const left = disputableLeft(payment, await this.records.listForOrder(orderId));
		if (left <= 0) return;
		const told = { ...next, paymentId, gateway, locationId, otherCases };
		await this.makeDraft(await this.order(orderId), told, left, now, context);
	}

	/**
	 * Another case number for a payment whose case is known: kept on that case, with a line in the edit log. A case that
	 * still stands holds the payment's money in the wallet for it too, when it is about another part.
	 */
	private async alsoNamed(
		order: Order,
		record: PaymentDispute,
		{ caseId, kind, source, openedOn, currency, amount, reason }: DisputeNotice,
		context: TransactionContext,
	): Promise<PaymentDispute> {
		const other = { caseId, kind, source, openedOn, currency, amount, gatewayReason: reason.slice(0, 120) };
		const named = { ...record, otherCases: [...(record.otherCases ?? []), other] };
		const next = record.status === 'lost' ? named : await this.withHold(order, named, context);
		const saved = await this.save(next, record.version, context);
		const about = { caseId: record.caseId, otherCaseId: caseId };
		await this.log.append(null, 'paymentDispute.otherCase', 'order', record.orderId, [], about, context);
		return saved;
	}

	/**
	 * Audit A-44: a payment has one case open at a time, each taking its money out of the books, and never more of them
	 * than was paid. `own` is the draft being confirmed, which is not a second one.
	 */
	private refuseSecond(
		payment: Pick<OrderPayment, 'id' | 'amount'>,
		cases: readonly PaymentDispute[],
		amount: number,
		own?: PaymentDispute,
	): void {
		const others = cases.filter((one) => one.id !== own?.id && !(own && one.status === 'draft'));
		const standing = standingDispute(others, payment.id);
		if (standing)
			throw new ConflictException(accountsRefusal('payment_dispute_payment_open', { caseId: standing.caseId }));
		if (toPaise(amount) > toPaise(disputableLeft(payment, others))) throw refuse('payment_dispute_over_payment');
	}

	/** A draft confirmed with the gateway's own figures: posted as stage 1. */
	async confirm(id: string, write: PaymentDisputeConfirmWrite, actorId: string | null, now = new Date()) {
		const record = await this.get(id);
		if (record.status !== 'draft') throw refuse('payment_dispute_not_draft');
		const order = await this.order(record.orderId);
		const payment = (await this.payments.listByOrder(order.id)).find(({ id }) => id === record.paymentId);
		const stamp = await this.checkOpened(record.openedOn, payment, now);
		const money = await this.moneyOf(write, record.gateway, actorId);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			await this.asRead(id, write.version, context);
			if (payment) this.refuseSecond(payment, await this.records.listForOrder(order.id), record.amount, record);
			const voucher = await this.postOpen(
				id,
				record.caseId,
				order,
				{ ...write, openedOn: record.openedOn },
				money,
				record.locationId,
				actorId,
				context,
				stamp,
			);
			const next = await this.withHold(
				order,
				PaymentDispute.parse({
					...record,
					...write,
					status: 'open',
					openVoucherId: voucher,
					confirmedAt: at,
					confirmedBy: actorId,
					updatedAt: at,
				}),
				context,
			);
			await this.noteOnOrder(order, next, 'open', { heldINR: write.heldINR }, actorId, at, context);
			return this.save(next, write.version, context);
		});
	}

	/**
	 * A draft that is no dispute of ours (developer, 2 Jan 2027), discarded with why. What it held is let go in the same
	 * step: the order, the customer's wallet money, and its line in the Worklist, which lists the drafts. Nothing was
	 * posted for it, so nothing is taken back in the books. A second press finds it discarded and changes nothing. The case
	 * stays on record, so that the same notice again makes no new draft; a case that waited for this one has its turn.
	 */
	async discard(id: string, write: PaymentDisputeDiscardWrite, actorId: string | null, now = new Date()) {
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const record = await this.get(id, context);
			if (record.status === 'discarded') return record;
			if (record.status !== 'draft') throw refuse('payment_dispute_discard_not_draft');
			if (record.version !== write.version) throw refuse('payment_dispute_changed');
			const { orderId, caseId } = record;
			const { reason } = write;
			const order = await this.order(orderId);
			const customerId = walletOwner(order.buyer);
			if (customerId) await this.wallet.release(customerId, record.walletHeldINR, context);
			await this.noteOnOrder(order, record, 'discarded', {}, actorId, at, context, reason, 'discarded').catch(
				orderMoved,
			);
			const about = { caseId, reason };
			await this.log.append(actorId, 'paymentDispute.discard', 'order', orderId, [], about, context);
			const told = [{ ...record, amount: record.reportedAmount ?? record.amount }, ...casesToldTwice(record)];
			const discards = [...(record.discards ?? []), ...told.map((one) => ({ ...one, at, by: actorId, reason }))];
			const saved = await this.save(
				{ ...record, status: 'discarded', walletHeldINR: 0, discards },
				record.version,
				context,
			);
			await this.nextWaiting(saved, now, context);
			// Another open case of the order may hold what this one let go of.
			if (customerId) await this.wallet.settleHolds(customerId, orderId, context);
			return saved;
		});
	}

	/**
	 * Stage 3, lost: what the customer was owed for the disputed payment, and where each part is settled (lostSplit): the
	 * payment's money still in the wallet, which the case holds (worked out now, so a refund made while the case was open
	 * counts too, `walletLeftINR`), the payment still an advance when nothing is invoiced, the credit note chosen, the rest
	 * owed.
	 * What is still an advance on the payment is the order money rule's own figure (what a new refund could still take of
	 * it: paid, less every refund claimed, sent or gone, and earlier lost disputes), never the payment's stored counter.
	 */
	private async lostSettlement(
		record: PaymentDispute,
		order: Order,
		creditNoteId: string | null,
	): Promise<{
		owedINR: number;
		walletLeftINR: number;
		split: LostSplit;
		payment: OrderPayment;
		/** What the payment can still give back, by the order money rule. */
		leftINR: number;
		note: CreditNote | null;
	}> {
		const worked = await this.orderMoney.moneyOf(order);
		const payment = worked.payments.find((p) => p.id === record.paymentId) as OrderPayment;
		const invoiced = (await this.invoices.listForOrder(record.orderId)).some((i) => i.status === 'issued');
		const leftINR = worked.money.payments.find((row) => row.id === payment.id)?.leftINR ?? 0;
		const note = creditNoteId ? await this.notes.get(creditNoteId) : null;
		if (
			creditNoteId &&
			(!note ||
				note.orderId !== record.orderId ||
				note.status !== 'issued' ||
				!!note.debitNoteId ||
				note.refund?.status !== 'due')
		)
			throw refuse('payment_dispute_note_not_open');
		if (note) refuseWhileRefundIsSent(note);
		const owedINR = disputedShareINR(payment, record.amount);
		const customerId = walletOwner(order.buyer);
		const walletLeftINR = customerId ? await this.wallet.heldFor(customerId, record) : 0;
		return {
			owedINR,
			walletLeftINR,
			payment,
			leftINR,
			note,
			split: lostSplit({
				owedINR,
				walletLeftINR,
				advanceINR: invoiced ? 0 : leftINR,
				// What the note may still give back, never its total: it first lowered what the order owes.
				creditNoteINR: note ? await this.returns.refundableINR(note) : 0,
			}),
		};
	}

	/** Wallet brief W16: the lost dispute's settlement, shown in the popup before it is saved. Nothing is written. */
	async lostPreview(id: string, creditNoteId: string | null): Promise<DisputeLostPreview> {
		const record = await this.get(id);
		if (record.status !== 'open' || record.heldINR === null) throw refuse('payment_dispute_not_open');
		const { owedINR, split } = await this.lostSettlement(record, await this.order(record.orderId), creditNoteId);
		return { owedINR, ...split, differenceINR: round2(record.heldINR - owedINR) };
	}

	/** Stage 3: won (the money back out of the hold) or lost (it becomes the customer's refund). */
	async close(id: string, write: PaymentDisputeCloseWrite, actorId: string | null, now = new Date()) {
		const record = await this.get(id);
		if (record.status !== 'open' || record.heldINR === null) throw refuse('payment_dispute_not_open');
		const stamp = await this.checkStep('dispute.closedOn', write.on, record, now);
		const order = await this.order(record.orderId);
		const party = order.buyer?.name;
		const held = record.heldINR;
		const money = await this.moneyOf(record, record.gateway, actorId);
		const at = now.toISOString();
		const customerId = walletOwner(order.buyer);
		if (write.outcome === 'won')
			return this.tx.withTransaction(async (context) => {
				await this.asRead(id, write.version, context);
				const voucher = await this.post(
					record,
					'won',
					write.on,
					disputeWonPosting({ heldINR: held, money, ...write }),
					actorId,
					context,
					{ stamp, party },
				);
				if (customerId) await this.wallet.release(customerId, record.walletHeldINR, context);
				await this.noteOnOrder(
					order,
					record,
					'won',
					{ backINR: write.backINR },
					actorId,
					at,
					context,
					null,
					'won',
				);
				const close = {
					...write,
					voucherId: voucher,
					differenceINR: round2(held - write.backINR),
					at,
					by: actorId,
				};
				const saved = await this.save(
					{ ...record, status: 'won', walletHeldINR: 0, close: { ...this.blankClose(), ...close } },
					write.version,
					context,
				);
				await this.nextWaiting(saved, now, context);
				// Another open case of the same payment may hold what this one let go of.
				if (customerId) await this.wallet.settleHolds(customerId, record.orderId, context);
				return saved;
			});
		const { owedINR, walletLeftINR, split, payment, leftINR, note } = await this.lostSettlement(
			record,
			order,
			write.creditNoteId,
		);
		const walletLedger: Ref =
			split.walletINR > 0
				? {
						id: await this.ledger.ensureRoleLedger(
							'customer_wallet',
							CUSTOMER_WALLET_LEDGER_NAME,
							'current_liabilities',
							actorId,
						),
					}
				: { role: 'customer_wallet' };
		// One transaction. Everything read before it is held inside it by a guard of its own: the case by its version, the
		// order by its revision (the History row, written first: an invoice made or a piece cancelled meanwhile refuses
		// the step), the payment by its refund cap, the credit note by its version, the wallet's money by working out again
		// what the case holds. Nothing is taken from a copy.
		return this.tx.withTransaction(async (context) => {
			await this.asRead(id, write.version, context);
			const voucher = await this.post(
				record,
				'lost',
				write.on,
				disputeLostPosting({ heldINR: held, split, walletLedger }),
				actorId,
				context,
				{ stamp, party },
			);
			await this.noteOnOrder(
				order,
				record,
				'lost',
				{ owedINR: split.receivableINR, walletINR: split.walletINR },
				actorId,
				at,
				context,
				null,
				'lost',
			).catch(orderMoved);
			if (customerId) {
				const held = await this.wallet.holdFor(customerId, record, context);
				if (toPaise(held) !== toPaise(walletLeftINR)) throw refuse('payment_dispute_changed');
				await this.wallet.release(customerId, held, context);
				if (split.walletINR > 0)
					await this.wallet.move(
						{
							customerId,
							kind: 'taken_back_dispute',
							amountINR: split.walletINR,
							order: { id: order.id, number: order.orderNumber },
							document: { type: 'paymentDispute', id: record.id, number: record.caseId },
							from: [{ paymentId: payment.id, amountINR: split.walletINR }],
							note: 'Dispute lost',
							by: actorId,
						},
						now,
						context,
					);
			}
			if (split.advanceINR > 0) {
				// The advance the gateway took is a refund of the payment in all but name: it takes its part of the
				// payment's cap by the one guarded update (a refund claimed on the same payment since the settlement was
				// read leaves less than this, and the step is refused, to be opened again with today's figures), and the
				// payment's refunded total rises from the stored figure in this same transaction, never from a copy.
				const paise = toPaise(split.advanceINR);
				if (!(await this.payments.claimRefund(payment.id, paise, context)))
					throw refuse('payment_dispute_changed');
				await this.payments.settleRefund(payment.id, paise, context);
			}
			if (note && split.creditNoteINR > 0) {
				// The note's part is money of this payment as a refund of it would be, so it is claimed on the payment too: the
				// rest of the note, and every other refund, is shared by what the payment really has left (R1-14, R1-15).
				const claim = Math.min(toPaise(split.creditNoteINR), toPaise(leftINR) - toPaise(split.advanceINR));
				if (claim > 0 && !(await this.payments.claimRefund(payment.id, claim, context)))
					throw refuse('payment_dispute_changed');
				const refund: CreditNoteRefund = {
					status: 'paid',
					paidAt: at,
					paidBy: actorId,
					method: 'paypal',
					reference: record.caseId,
					voucherId: voucher,
					paymentId: payment.id,
					currency: record.currency,
					amount: record.amount,
					wallet: null,
					buyerAsked: null,
				};
				await this.returns.paidElsewhere(
					note,
					refund,
					{ way: 'dispute', amountINR: split.creditNoteINR },
					actorId,
					now,
					context,
				);
			}
			const close = {
				...this.blankClose(),
				outcome: 'lost' as const,
				on: write.on,
				owedINR,
				...split,
				creditNoteId: note?.id ?? null,
				differenceINR: round2(held - owedINR),
				voucherId: voucher,
				note: write.note,
				at,
				by: actorId,
			};
			const saved = await this.save(
				{ ...record, status: 'lost', walletHeldINR: 0, close },
				write.version,
				context,
			);
			await this.nextWaiting(saved, now, context);
			if (customerId) await this.wallet.settleHolds(customerId, record.orderId, context);
			// Copied values: the order's summary (balance, payment status, held money) follows the lost dispute in this
			// same transaction, worked out again by the order money rule with the case now lost.
			await this.orderMoney.moneyMoved(record.orderId, context, now);
			return saved;
		});
	}

	/** What the customer pays back on a lost dispute: into a bank or cash ledger, off the receivable. */
	async recover(
		id: string,
		write: ChargebackRecoveryWrite,
		actorId: string | null,
		now = new Date(),
		/** The person at the screen, for whose cash box the money lands in (R4-18). */
		principal?: AuthenticatedPrincipal,
	) {
		const record = await this.get(id);
		if (write.amountINR > this.owing(record)) throw refuse('payment_dispute_nothing_owed');
		const stamp = await this.checkStep('dispute.paidBackOn', write.on, record, now);
		const { buyer } = await this.order(record.orderId);
		const landed = write.method
			? await this.pickedLanding(write.method, write, actorId)
			: await this.listedLanding(write.ledgerId as string, actorId, principal);
		const recovered = async (context: TransactionContext) => {
			// A-65: cash paid back is cash received from the buyer, for this order: judged beside their other cash of the
			// day and the order's cash of any day, before anything of it is written.
			if (landed.facts.method === 'cash')
				await this.cashReceipts?.refuseOver(
					{
						day: write.on,
						buyer: cashBuyerOf(await this.order(record.orderId)),
						cashINR: write.amountINR,
						orders: [{ orderId: record.orderId, cashINR: write.amountINR }],
					},
					context,
				);
			const voucher = await this.post(
				record,
				`recovery${record.recoveries.length + 1}`,
				write.on,
				chargebackRecoveryPosting(write.amountINR, { id: landed.ledgerId }),
				actorId,
				context,
				{ type: 'chargebackRecovery', stamp, party: buyer?.name },
			);
			if (landed.used.length) await this.methods.markUsed(landed.used, context);
			// Accounts chat, 1 Dec: the RC series, numbered when it is entered, as Record payment's are, so the series runs
			// in order and a late entry never takes a closed year's number; `on` stays the day it was received.
			// N4: money paid back after a lost dispute settles what the customer owes, so a money receipt (core
			// `MONEY_PAPERS`), which the company counts.
			const receiptNumber = await this.numbers.issue(
				{ money: 'disputeRecovered' },
				// N7: the day it was received, as typed; core `PAPER_KINDS` dates and numbers a money receipt by the day it
				// is issued (the accounts chat's choice of 1 Dec, now one table entry), with "received on" beside it in print.
				{ date: write.on, locationId: null, holder: { kind: 'paymentDispute', id: record.id }, by: actorId },
				context,
			);
			const recovery: ChargebackRecovery = {
				amountINR: write.amountINR,
				on: write.on,
				reference: write.reference,
				ledgerId: landed.ledgerId,
				...landed.facts,
				receiptNumber,
				voucherId: voucher,
				at: now.toISOString(),
				by: actorId,
			};
			await this.noteOnOrder(
				await this.order(record.orderId),
				record,
				'recovery',
				{ amountINR: write.amountINR },
				actorId,
				recovery.at,
				context,
			);
			const saved = await this.save(
				{ ...record, recoveries: [...record.recoveries, recovery] },
				write.version,
				context,
			);
			// Copied value: the order's payment status counts what the buyer still owes on the case (A-46).
			await this.orderMoney.moneyMoved(record.orderId, context, now);
			return { saved, receiptNumber };
		};
		const { saved } = await addingOnce(this.tx, 'disputeRecovery', recovered, (added) => ({
			id: added.saved.id,
			number: added.receiptNumber,
		}));
		return saved;
	}

	/**
	 * A-46: staff let an order go although this dispute holds it, with why. Nothing is posted and the case goes on; the
	 * hold comes off the order in one step over its revision, so of two presses one is refused.
	 */
	async letGo(id: string, write: DisputeHoldReleaseWrite, actorId: string | null, now = new Date()) {
		const record = await this.get(id);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const order = await this.order(record.orderId);
			if (!order.disputeHolds?.some((hold) => hold.disputeId === id)) throw refuse('payment_dispute_no_hold');
			await this.noteOnOrder(order, record, 'letGo', {}, actorId, at, context, write.reason, 'letGo').catch(
				orderMoved,
			);
			await this.log.append(
				actorId,
				'paymentDispute.letGo',
				'order',
				record.orderId,
				[],
				{ caseId: record.caseId, reason: write.reason },
				context,
			);
			return record;
		});
	}

	/**
	 * Wallet brief version 5 (Q21 A, approved 1 Dec): a payment back's receipt, shaped as a payment's for the Receipt
	 * format: the amount, how it came, its reference, the day received and its RC number. Refused when it has none.
	 */
	async recoveryReceipt(id: string, index: number): Promise<{ order: Order; payment: ReceiptPayment }> {
		const record = await this.get(id);
		const recovery = record.recoveries[index];
		if (!recovery?.receiptNumber) throw new NotFoundException(accountsRefusal('receipt_not_issued'));
		return {
			order: await this.order(record.orderId),
			payment: {
				receiptNumber: recovery.receiptNumber,
				receivedOn: recovery.on,
				recordedAt: recovery.at,
				amountINR: recovery.amountINR,
				method: recovery.method ?? 'bankTransfer',
				reference: recovery.reference,
				gateway: null,
			},
		};
	}

	/** A screen with no payment methods set up: a cash or bank ledger from the books' list. */
	private async listedLanding(
		ledgerId: string,
		actorId: string | null,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<RecoveryLanding> {
		const chart = await this.ledger.chart();
		const into = chart.ledgers.find((l) => l.id === ledgerId);
		const kind = into ? ledgerClass(into, chart.groups) : 'other';
		if (!into || kind === 'other')
			throw new BadRequestException(accountsRefusal('payment_dispute_needs_cash_or_bank'));
		await refuseOthersCashBox(this.cash, chart, into.id, actorId, principal);
		// Cash is cash whichever list it was picked from: its receipt says so, and the limit on cash counts it.
		return { ledgerId: into.id, facts: kind === 'cash' ? { method: 'cash' } : {}, used: [] };
	}

	/**
	 * W18 (wallet brief version 3, Q17 A; accounts chat, 1 Dec): taken as Record payment takes it. The place, then the
	 * method row and instrument checked against what Record payment lists there; the money lands where that row's does
	 * (a bank account, a machine's or QR code's clearing), else by its kind: cash in the cash ledger, UPI and card in
	 * the UPI and card clearing, a transfer in "Where money lands"' bank.
	 */
	private async pickedLanding(
		method: ChargebackRecoveryMethod,
		write: ChargebackRecoveryWrite,
		actorId: string | null,
	): Promise<RecoveryLanding> {
		const place = await this.methods.placeOf(actorId, write.placeLocationId);
		const pick = await this.methods.resolve(
			'recordPayment',
			place.locationId ?? undefined,
			method,
			write.methodId,
			write.instrumentId,
		);
		if (method === 'card' && !pick.methodId)
			throw new BadRequestException(accountsRefusal('payment_dispute_card_needs_machine'));
		const own = method === 'cash' ? null : await this.methods.landingFor(pick.methodId, pick.instrumentId, actorId);
		const ref = method === 'cash' ? { role: 'cash' } : (own ?? (await this.landsBy(method)));
		return {
			ledgerId: 'id' in ref ? ref.id : await this.roleLedger(ref.role),
			facts: {
				method,
				methodId: pick.methodId,
				instrumentId: pick.instrumentId,
				methodName: pick.methodName,
				instrumentName: pick.instrumentName,
				placeLocationId: place.locationId,
				placeName: place.name,
			},
			used: [pick.methodId, pick.instrumentId].filter((used): used is string => !!used),
		};
	}

	/** Where money of a kind lands when its row names no bank or clearing ("Where money lands"). */
	private async landsBy(method: 'upi' | 'card' | 'bankTransfer'): Promise<Ref> {
		const landing = await this.landing.get();
		try {
			return method === 'bankTransfer' ? bankLanding(landing) : upiLanding(landing);
		} catch (error) {
			throw new BadRequestException(accountsRefusal((error as Error).message));
		}
	}

	/** The one ledger playing a role, so the payment back keeps the ledger it landed in. */
	private async roleLedger(role: string): Promise<string> {
		const chart = await this.ledger.chart();
		try {
			return resolveRole(chart.ledgers, role).id;
		} catch (error) {
			throw new BadRequestException(accountsRefusal(`voucher_problem:${(error as Error).message}`));
		}
	}

	/** A write-off of what is still owed: asked with a reason; a super admin asking approves it at once. */
	async writeOff(
		id: string,
		write: ChargebackWriteOffWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	) {
		const by = principal?.userId ?? null;
		const record = await this.get(id);
		const owing = this.owing(record);
		if (owing <= 0) throw refuse('payment_dispute_nothing_owed');
		if (record.writeOff && !record.writeOff.approvedAt) throw refuse('payment_dispute_write_off_pending');
		const at = now.toISOString();
		const asked = {
			...record,
			writeOff: {
				amountINR: owing,
				reason: write.reason,
				requestedAt: at,
				requestedBy: by,
				approvedAt: null,
				approvedBy: null,
				on: null,
				voucherId: null,
			},
		};
		if (!(await this.ledger.isSuperAdmin(principal)))
			return this.tx.withTransaction(async (context) => {
				await this.noteOnOrder(
					await this.order(record.orderId),
					record,
					'writeOffAsked',
					{ amountINR: owing },
					by,
					at,
					context,
				);
				return this.save(asked, write.version, context);
			});
		return this.approved(asked, write.version, istDay(now), by, at);
	}

	/** A super admin approves an asked write-off: posted in full, dated in the month it is written off. */
	async approveWriteOff(
		id: string,
		write: ChargebackWriteOffApprove,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	) {
		const by = principal?.userId ?? null;
		if (!(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('payment_dispute_write_off_super_admin'));
		const record = await this.get(id);
		if (!record.writeOff || record.writeOff.approvedAt) throw refuse('payment_dispute_write_off_not_asked');
		const stamp = await this.checkStep('dispute.writtenOffOn', write.on, record, now);
		return this.approved(record, write.version, write.on, by, now.toISOString(), stamp);
	}

	/**
	 * Wallet brief W20 (approved 30 Nov): the worklist's Accounts rows. A dispute PayPal reported, to confirm with its
	 * figures, for whoever may post to the books; a write-off of what a customer owes, waiting for a super admin; and
	 * (audit L-09) a refund its gateway has not answered for the set number of days, for whoever may refund.
	 */
	async worklistRows(principal: AuthenticatedPrincipal | undefined): Promise<WorklistRow[]> {
		const rows: WorklistRow[] = [];
		if (principal?.permissions.includes('accounts.post'))
			for (const record of await this.records.listDrafts(100))
				rows.push({
					id: `dispute_to_confirm:${record.id}`,
					kind: 'dispute_to_confirm',
					needs: 'check',
					area: 'accounts',
					params: {
						caseId: record.caseId,
						orderNumber: record.orderNumber,
						symbol: currencySymbol(record.currency),
						amount: record.amount,
					},
					askedBy: null,
					since: record.createdAt,
					open: { path: ['/order/details', record.orderId], query: {} },
					answerable: false,
				});
		if (await this.ledger.isSuperAdmin(principal))
			for (const record of await this.records.listWaitingWriteOffs(100)) {
				const writeOff = record.writeOff as NonNullable<PaymentDispute['writeOff']>;
				const order = await this.orders.findById(record.orderId);
				rows.push({
					id: `write_off_to_approve:${record.id}`,
					kind: 'write_off_to_approve',
					needs: 'approve',
					area: 'accounts',
					params: {
						amount: writeOff.amountINR,
						name: order?.buyer?.name ?? record.orderNumber,
						orderNumber: record.orderNumber,
						caseId: record.caseId,
						reason: writeOff.reason,
					},
					askedBy: writeOff.requestedBy,
					since: writeOff.requestedAt,
					open: { path: ['/order/details', record.orderId], query: {} },
					answerable: true,
				});
			}
		// Audit L-09: a refund its gateway has not answered for the set number of days, for those who may refund.
		if (this.refundsWaiting) rows.push(...(await this.refundsWaiting.worklistRows(principal)));
		return rows;
	}

	/**
	 * Wallet brief W19: what this customer or business account still owes after lost disputes, one row per case, the
	 * latest closed first. A case leaves the list once paid back or written off.
	 */
	async owedBy(ownerId: string): Promise<CustomerOwedRow[]> {
		const rows: CustomerOwedRow[] = [];
		for (const record of await this.records.listLostOwing(LOST_CASES_SCANNED)) {
			const left = this.owing(record);
			const order = left > 0 ? await this.orders.findById(record.orderId) : null;
			if (!order || walletOwner(order.buyer) !== ownerId) continue;
			const close = record.close as NonNullable<PaymentDispute['close']>;
			rows.push({
				disputeId: record.id,
				caseId: record.caseId,
				orderId: record.orderId,
				orderNumber: record.orderNumber,
				since: close.on,
				owedINR: close.receivableINR,
				paidBackINR: Math.round(record.recoveries.reduce((sum, r) => sum + r.amountINR * 100, 0)) / 100,
				leftINR: left,
				status: record.writeOff && !record.writeOff.approvedAt ? 'writeOffAsked' : 'owed',
			});
		}
		return rows;
	}

	/**
	 * W20: ✓ or ✕ on a write-off in the worklist. ✓ approves it, dated today; ✕ declines it with a reason, which the
	 * order's History keeps for the person who asked; they may ask again. Super admins only.
	 */
	async answerWriteOff(
		id: string,
		approve: boolean,
		reason: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	) {
		if (!(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('payment_dispute_write_off_super_admin'));
		const record = await this.get(id);
		const writeOff = record.writeOff;
		if (!writeOff || writeOff.approvedAt) throw refuse('payment_dispute_write_off_not_asked');
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		if (approve) return this.approved(record, record.version, istDay(now), by, at);
		return this.tx.withTransaction(async (context) => {
			await this.noteOnOrder(
				await this.order(record.orderId),
				record,
				'writeOffDeclined',
				{ amountINR: writeOff.amountINR },
				by,
				at,
				context,
				reason.trim() || null,
			);
			await this.log.append(
				by,
				'paymentDispute.writeOffDeclined',
				'order',
				record.orderId,
				[],
				{
					caseId: record.caseId,
					amountINR: writeOff.amountINR,
					reason,
					requestedBy: writeOff.requestedBy,
				},
				context,
			);
			return this.save({ ...record, writeOff: null }, record.version, context);
		});
	}

	private approved(
		record: PaymentDispute,
		version: number,
		on: string,
		by: string | null,
		at: string,
		/** The day a super admin typed; written off as it is asked, it is today's and has none. */
		stamp: DateStamp | null = null,
	) {
		const writeOff = record.writeOff as NonNullable<PaymentDispute['writeOff']>;
		return this.tx.withTransaction(async (context) => {
			const order = await this.order(record.orderId);
			const voucher = await this.post(
				record,
				'writeOff',
				on,
				chargebackWriteOffPosting(writeOff.amountINR),
				by,
				context,
				{ type: 'chargebackWriteOff', stamp, party: order.buyer?.name },
			);
			await this.noteOnOrder(order, record, 'writtenOff', { amountINR: writeOff.amountINR }, by, at, context);
			await this.log.append(
				by,
				'paymentDispute.writeOff',
				'order',
				record.orderId,
				[],
				{
					caseId: record.caseId,
					amountINR: writeOff.amountINR,
					reason: writeOff.reason,
					requestedBy: writeOff.requestedBy,
				},
				context,
			);
			const saved = await this.save(
				{ ...record, writeOff: { ...writeOff, approvedAt: at, approvedBy: by, on, voucherId: voucher } },
				version,
				context,
			);
			// Copied value: nothing is owed on the case any more, and the order's payment status says so (A-46).
			await this.orderMoney.moneyMoved(record.orderId, context, new Date(at));
			return saved;
		});
	}

	/* ------------------------------------------------------------------ helpers */

	/**
	 * Wallet brief W15/W17: the order's History says what happened to the case (staff only; the customer is never
	 * told). Written in the same transaction as the step itself.
	 */
	private async noteOnOrder(
		order: Order,
		record: PaymentDispute,
		to:
			| 'draft'
			| 'open'
			| 'won'
			| 'lost'
			| 'recovery'
			| 'writeOffAsked'
			| 'writtenOff'
			| 'writeOffDeclined'
			| 'letGo'
			| 'discarded',
		detail: Record<string, number>,
		by: string | null,
		at: string,
		context: TransactionContext,
		comment: string | null = null,
		/** A-46: what this step does to the order's hold; a step that does nothing to it leaves it as it is. */
		hold: DisputeHoldStep | null = null,
	): Promise<void> {
		const entry: OrderHistoryEntry = {
			at,
			by,
			byName: null,
			kind: 'dispute',
			from: null,
			to,
			comment,
			messages: [],
			detail: { caseId: record.caseId, kind: record.kind, ...detail },
		};
		// Copied value: the hold follows its dispute in this same transaction, and moves the order's revision, so a step
		// that packs, invoices or sends from a copy read before it is refused.
		const held = hold ? { disputeHolds: disputeHoldsAfter(order.disputeHolds, record, hold, at) } : {};
		await this.orders.update({ ...order, ...held, history: [...order.history, entry] }, order.revision, context);
	}

	/** What a lost dispute still leaves the customer owing: the receivable less what came back and was written off. */
	private owing(record: PaymentDispute): number {
		return disputeOwedINR(record);
	}

	private blankClose() {
		return {
			backINR: 0,
			feeBackINR: 0,
			feeGstBackINR: 0,
			owedINR: 0,
			walletINR: 0,
			advanceINR: 0,
			creditNoteINR: 0,
			creditNoteId: null,
			receivableINR: 0,
			differenceINR: 0,
			note: '',
		};
	}

	/**
	 * Where the gateway took the money from: its own clearing once it has a bank (brief 26 revision 8), else where Where
	 * money lands puts gateway money; or the bank ledger it debited.
	 */
	private async moneyOf(
		write: { moneyFrom: string; bankLedgerId: string | null },
		gateway: string,
		actorId: string | null,
	): Promise<Ref> {
		if (write.moneyFrom === 'gateway_balance') {
			const known = PaymentGatewayId.safeParse(gateway);
			const own = known.success ? await this.books.gatewayClearing(known.data, actorId) : null;
			return own ?? (receiptLanding('gateway', await this.landing.get()) as Ref);
		}
		const chart = await this.ledger.chart();
		const bank = chart.ledgers.find((l) => l.id === write.bankLedgerId);
		if (!bank || ledgerClass(bank, chart.groups) !== 'bank')
			throw new BadRequestException(accountsRefusal('payment_dispute_needs_bank'));
		return { id: bank.id };
	}

	private postOpen(
		id: string,
		caseId: string,
		order: Order,
		write: { openedOn: string; heldINR: number; feeINR: number; feeGstINR: number },
		money: Ref,
		locationId: string,
		actorId: string | null,
		context: TransactionContext,
		stamp: DateStamp | null,
	): Promise<string> {
		return this.post(
			{ id, caseId, orderNumber: order.orderNumber, locationId },
			'open',
			write.openedOn,
			disputeOpenPosting({ heldINR: write.heldINR, money, feeINR: write.feeINR, feeGstINR: write.feeGstINR }),
			actorId,
			context,
			{ stamp, party: order.buyer?.name },
		);
	}

	private async post(
		record: Pick<PaymentDispute, 'id' | 'caseId' | 'orderNumber' | 'locationId'>,
		step: string,
		date: string,
		lines: { ledger: Ref; debitPaise?: number; creditPaise?: number }[],
		actorId: string | null,
		context: TransactionContext,
		/** `stamp`: the day typed and how late, with whose payment it is, for Accounts › Keyed late. */
		{
			type = 'paymentDispute',
			stamp = null,
			party,
		}: { type?: VoucherSourceType; stamp?: DateStamp | null; party?: string } = {},
	): Promise<string> {
		const voucher = await this.ledger.post(
			{
				date,
				narration: `Payment dispute ${record.caseId} · ${step} · ${record.orderNumber}`,
				lines: lines.map((line) => ({ ...line, locationId: record.locationId })),
				source: { type, id: record.id, number: record.caseId },
				idempotencyKey: `paymentDispute:${record.id}:${step}`,
				// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
				late: 'automatic',
				stamp,
				about: { party },
			},
			context,
			actorId,
		);
		return voucher.id;
	}

	/**
	 * The case with what it holds of the customer's wallet: the disputed payment's money that refunds put there and that is
	 * still there. A refund made while the case is open is held as it comes in (`WalletService.move`).
	 */
	private async withHold(order: Order, record: PaymentDispute, context: TransactionContext): Promise<PaymentDispute> {
		const customerId = walletOwner(order.buyer);
		const walletHeldINR = customerId ? await this.wallet.holdFor(customerId, record, context) : 0;
		return { ...record, walletHeldINR };
	}

	/** The case is still as the person saw it: a refund made meanwhile changes what it holds, and so the case. */
	private async asRead(id: string, version: number, context: TransactionContext): Promise<void> {
		if ((await this.records.get(id, context))?.version !== version) throw refuse('payment_dispute_changed');
	}

	/*
	 * The days of a dispute, checked before anything of a step is written. Whoever records them posts by hand already, so
	 * nobody's rights change them. Each answers its day's stamp, for the edit log's line of the step.
	 */
	private async checkOpened(
		openedOn: string,
		payment: OrderPayment | undefined,
		now: Date,
	): Promise<DateStamp | null> {
		const record = afterPaymentFacts(payment);
		return (await this.dates?.check('dispute.openedOn', openedOn, { person: null, record, now })) ?? null;
	}

	private async checkStep(
		field: 'dispute.closedOn' | 'dispute.paidBackOn' | 'dispute.writtenOffOn',
		on: string,
		record: PaymentDispute,
		now: Date,
	): Promise<DateStamp | null> {
		const facts = disputeStepFacts(record);
		return (await this.dates?.check(field, on, { person: null, record: facts, now, path: 'on' })) ?? null;
	}

	/** The online payment a case is about: the one named, whatever gateway took it (NA-33), else the PayPal one. */
	private async gatewayPayment(order: Order, paymentId?: string): Promise<DisputedPayment> {
		const payments = await this.payments.listByOrder(order.id);
		const payment = paymentId ? payments.find(({ id }) => id === paymentId) : paypalPaymentOf(payments);
		if (!payment?.gateway || payment.state === 'failed' || payment.state === 'void')
			throw refuse('payment_dispute_no_gateway_payment');
		return { ...payment, gateway: payment.gateway };
	}

	private async locationOf(order: Order): Promise<string> {
		const id = order.shipsFromLocationId ?? defaultStockLocation(await this.locations.list());
		if (!id) throw new BadRequestException(accountsRefusal('books_need_a_location'));
		return id;
	}

	private async order(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		return order;
	}

	async get(id: string, context?: TransactionContext): Promise<PaymentDispute> {
		const record = await this.records.get(id, context);
		if (!record) throw new NotFoundException(accountsRefusal('payment_dispute_not_found'));
		return record;
	}

	/**
	 * The record of a payment's case that staff discarded, read in the step: a case has one record, so it is used again
	 * when the case comes back or staff record it themselves.
	 */
	private async discardedOf(paymentId: string, gateway: string, caseId: string): Promise<PaymentDispute | null> {
		const known = await this.records.findByCase(gateway, caseId);
		return known?.status === 'discarded' && known.paymentId === paymentId ? known : null;
	}

	/** A case as it stands now: on a record of its own, or on the one it had when it was discarded (`before`). */
	private keep(record: PaymentDispute, before: PaymentDispute | null, context: TransactionContext) {
		return before ? this.save(record, before.version, context) : this.insert(record, context);
	}

	private insert(record: PaymentDispute, context: TransactionContext): Promise<PaymentDispute> {
		return this.records.insert(record, context).catch((error: unknown) => {
			throw (error as Error).message === 'duplicate_payment_dispute' ? refuse('payment_dispute_recorded') : error;
		});
	}

	private save(record: PaymentDispute, version: number, context: TransactionContext): Promise<PaymentDispute> {
		return this.records
			.save(PaymentDispute.parse({ ...record, updatedAt: new Date().toISOString() }), version, context)
			.catch((error: unknown) => {
				throw (error as Error).message === 'payment_dispute_changed'
					? refuse('payment_dispute_changed')
					: error;
			});
	}
}
