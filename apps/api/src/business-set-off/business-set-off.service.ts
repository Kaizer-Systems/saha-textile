import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	LedgerEntry,
	TdsReceivable,
	type Business,
	type DateStamp,
	type SetOffChoices,
	type SetOffLeftOut,
	type SetOffWrite,
} from '@saha-textile/contracts';
import {
	accountTurn,
	businessSetOffPosting,
	checkSetOff,
	defaultStockLocation,
	istDay,
	roundMoney,
	setOffSides,
	spreadSetOff,
	type AuditLogRepository,
	type CashRepository,
	type CompanyRepository,
	type LedgerRepository,
	type LocationRepository,
	type SetOffRefusal,
	type SetOffSpreadRefusal,
	type TdsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { Actor } from '../admin-orders/admin-orders.service';
import { codedRefusal } from '../common/coded-refusal';
import type { DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import { signedFacts } from '../date-rules/records-books';
import { setOffUndoFacts } from '../date-rules/records-money';
import {
	AUDIT_LOG_REPOSITORY,
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	TDS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { TdsService } from '../ledger/tds.service';
import { BusinessesService, entryMoment } from '../orders-setup/businesses.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { auditOrdersChange } from '../orders-setup/orders-audit';
import { SetOffBills, type SupplierSide } from './set-off-bills';
import { type CustomerSide, SetOffOrders } from './set-off-orders';

/** Every reason a set-off or its undo is refused here; each has words in the admin (`pnpm check:refusal-words`). */
type Refusal =
	| SetOffRefusal
	| SetOffSpreadRefusal
	| `paper_${SetOffLeftOut}`
	| 'switched_off'
	| 'abroad'
	| 'books_not_set_up'
	| 'already_recorded'
	| 'already_reversed'
	| 'entry_missing';

/** Why a set-off is refused, in the shape every refusal of the business page has. */
const refuse = (code: Refusal, words: string, path = 'amountINR', params?: Record<string, string | number>) =>
	new ConflictException(codedRefusal(`setoff_${code}`, words, path, params));

/** The key its entry is posted under: a set-off enters the books once. */
const bookKey = (documentId: string): string => `businessSetOff:${documentId}`;

/** The TDS the customer deducted from what it owes us, or nought. */
const theirTdsOf = (input: Pick<SetOffWrite, 'tdsDeducted'>): number => input.tdsDeducted?.amountINR ?? 0;

/** A bill among the picks, whichever kind it is. */
const billKey = (bill: { kind: string; id: string }): string => `${bill.kind}:${bill.id}`;

/** Both sides of a business on a set-off's day, and the most it can come to. */
interface Sides {
	supplier: SupplierSide;
	customer: CustomerSide;
	owesUsINR: number;
	weOweINR: number;
	mostINR: number;
}

/**
 * A set-off between a business's two accounts: what it owes us on its tax invoices against what we owe it on its bills
 * (brief so01–so04; audit A-34; owner, 25 Dec 2026). No money moves. One transaction, taken in the account's turn,
 * enters it in the books (Sundry creditors against Sundry debtors), keeps it on every bill and order it settles as one
 * more payment, and writes the customer account's row, which is the set-off's own record. One number everywhere: the
 * journal voucher's.
 */
@Injectable()
export class BusinessSetOffService {
	constructor(
		private readonly businesses: BusinessesService,
		private readonly bills: SetOffBills,
		private readonly orders: SetOffOrders,
		private readonly numbers: DocumentNumbersService,
		@Inject(LedgerService)
		private readonly books: Pick<LedgerService, 'post' | 'undoHold' | 'undoByKeys' | 'ensureRoleLedger'>,
		@Inject(TdsService) private readonly tds: Pick<TdsService, 'prepare' | 'reverse' | 'workedOn'>,
		@Inject(TDS_REPOSITORY)
		private readonly deducted: Pick<TdsRepository, 'insertReceivable' | 'reverseReceivables'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'booksSetUp'>,
		@Inject(LEDGER_REPOSITORY)
		private readonly accounts: Pick<LedgerRepository, 'append' | 'balance' | 'forDocument' | 'findReversalOf'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getFeatures'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		/** The date rules: the set-off's own day, the day its one-off agreement was signed, and the day it is undone. */
		@Inject(DateRulesService) private readonly dates: DayChecks,
	) {}

	/** Both sides read one after the other, so they may join the caller's transaction. */
	private async sidesOf(businessId: string, on: string): Promise<Sides> {
		const supplier = await this.bills.open(businessId, on);
		const customer = await this.orders.unpaid(businessId, on);
		const sides = setOffSides({
			orders: customer.orders.map(({ orderId, date, leftINR }) => ({ id: orderId, date, leftINR })),
			accountINR: await this.accounts.balance(businessId, 'receivable'),
			notInvoicedINR: customer.notInvoicedINR,
			bills: supplier.bills,
			// With the set-offs recorded before set-offs settled bills, as every screen that says what we owe counts them.
			billsNetINR: roundMoney(supplier.netINR + (await this.accounts.balance(businessId, 'payable'))),
			advanceINR: supplier.advanceINR,
		});
		return { supplier, customer, ...sides };
	}

	/** The company's switch, as every rule here reads it. */
	allowedNow(): Promise<boolean> {
		return this.businesses.setOffOpen();
	}

	/** What a set-off on one day could settle, both sides, for the pop-up. */
	async choices(id: string, on: string | undefined, now = new Date()): Promise<SetOffChoices> {
		await this.businesses.get(id);
		const day = on ?? istDay(now);
		const { supplier, customer, owesUsINR, weOweINR, mostINR } = await this.sidesOf(id, day);
		// What earlier payments of a bill had TDS worked on already is never offered again.
		const worked = await this.tds.workedOn(id);
		return {
			on: day,
			bills: supplier.bills.map(({ locationId: _place, beforeGstINR, ...bill }) => ({
				...bill,
				leftBeforeGstINR: Math.max(
					0,
					Math.min(bill.leftBeforeGstINR, roundMoney(beforeGstINR - (worked.get(bill.id) ?? 0))),
				),
			})),
			orders: customer.orders,
			leftOut: [...supplier.leftOut, ...customer.leftOut],
			owesUsINR,
			weOweINR,
			advanceINR: supplier.advanceINR,
			mostINR,
		};
	}

	/** What must hold before any set-off of this business can be recorded, whatever it settles; answers its day's stamp. */
	private async allowed(
		business: Business,
		{ basis }: SetOffWrite,
		on: string,
		actor: Actor,
		now: Date,
	): Promise<DateStamp | null> {
		if (!(await this.allowedNow()))
			throw refuse('switched_off', 'Set-off is switched off. Settle each side by a payment.');
		// The day dates the journal and decides the year of its number: never after today in India, nor in a shut month.
		const judged = { person: actor.dates ?? null, now };
		const stamp = await this.dates.check('businessSetOff.on', on, judged);
		if (basis.kind === 'oneOff')
			await this.dates.check('businessAgreement.signedOn', basis.signedOn, {
				...judged,
				record: signedFacts(on),
				path: 'basis.signedOn',
			});
		// A payment to or from another country is reported to the bank (Forms 15CA and 15CB, the export's own remittance):
		// netting the two would leave both without one, so each side is settled by its payment.
		if (business.abroad)
			throw refuse('abroad', 'A business abroad settles each side by a payment, never by a set-off');
		if (!(await this.templates.booksSetUp()))
			throw refuse('books_not_set_up', 'The books are not set up yet, so a set-off has nowhere to go');
		return stamp;
	}

	/**
	 * The same press sent again answers the set-off it made (the form's key makes its id). Sent with other figures it is
	 * a second set-off under the first one's key: refused, the first left as it stands.
	 */
	private sameAgain(rows: LedgerEntry[], id: string, input: SetOffWrite): LedgerEntry[] {
		const [row] = rows as [LedgerEntry];
		const kept = row.setOff;
		const same = (picked: string[], had: string[]) =>
			!picked.length || [...picked].sort().join() === [...had].sort().join();
		const again =
			row.businessId === id &&
			// The TDS they deducted takes off their account with the set-off, in the one row.
			row.amountINR === -roundMoney(input.amountINR + theirTdsOf(input)) &&
			(kept?.tdsDeducted?.amountINR ?? 0) === theirTdsOf(input) &&
			(!input.on || input.on === kept?.on) &&
			same(
				input.bills.map((bill) => `${billKey(bill)}=${bill.amountINR}`),
				(kept?.bills ?? []).map((bill) => `${billKey(bill)}=${bill.amountINR}`),
			) &&
			same(
				input.orders.map((order) => `${order.orderId}=${order.amountINR}`),
				[
					...(kept?.orders ?? []).map((order) => `${order.orderId}=${order.amountINR}`),
					...(kept?.openings ?? []).map((opening) => `${opening.id}=${opening.amountINR}`),
				],
			);
		if (!again)
			throw refuse('already_recorded', 'This set-off was already recorded with other figures', 'amountINR', {
				amountINR: roundMoney(Math.abs(row.amountINR) - (kept?.tdsDeducted?.amountINR ?? 0)),
				number: row.documentNumber ?? '',
			});
		return rows;
	}

	/** Which papers it settles and by how much, both sides; each refusal says which paper and why. */
	private spread(sides: Sides, input: SetOffWrite, tdsINR: number) {
		const leftOut = [...sides.supplier.leftOut, ...sides.customer.leftOut];
		const side = (
			papers: { id: string; date: string; leftINR: number }[],
			totalINR: number,
			picked: { id: string; amountINR: number }[],
			path: 'bills' | 'orders',
		) => {
			const spread = spreadSetOff(papers, totalINR, picked);
			if ('shares' in spread) return new Map(spread.shares.map((share) => [share.id, share.amountINR]));
			const out = leftOut.find((paper) => picked.some((pick) => pick.id.split(':').pop() === paper.id));
			if (spread.refusal === 'paperUnknown' && out)
				throw refuse(`paper_${out.why}`, 'A paper picked can’t be set off', path, { paper: out.number });
			throw refuse(spread.refusal, 'The papers picked don’t fit this set-off', path);
		};
		const billShares = side(
			sides.supplier.bills.map((bill) => ({ ...bill, id: billKey(bill) })),
			roundMoney(input.amountINR + tdsINR),
			input.bills.map((bill) => ({ id: billKey(bill), amountINR: bill.amountINR })),
			'bills',
		);
		const orderShares = side(
			sides.customer.orders.map(({ orderId, date, leftINR }) => ({ id: orderId, date, leftINR })),
			roundMoney(input.amountINR + theirTdsOf(input)),
			input.orders.map(({ orderId, amountINR }) => ({ id: orderId, amountINR })),
			'orders',
		);
		return {
			bills: sides.supplier.bills.flatMap((bill) => {
				const amountINR = billShares.get(billKey(bill));
				return amountINR ? [{ ...bill, amountINR }] : [];
			}),
			orders: sides.customer.orders.flatMap((order) => {
				const amountINR = orderShares.get(order.orderId);
				return amountINR ? [{ ...order, amountINR }] : [];
			}),
		};
	}

	/** Refused when the agreement does not cover its day, or it is more than the smaller side. */
	private check(business: Business, input: SetOffWrite, on: string, sides: Sides, tdsINR: number): void {
		const refusal = checkSetOff({
			setting:
				business.setOff.mode === 'agreement'
					? {
							mode: 'agreement',
							signedOn: business.setOff.signedOn,
							validUntil: business.setOff.validUntil,
						}
					: { mode: 'never' },
			basis: input.basis.kind,
			...(input.basis.kind === 'oneOff' ? { oneOffSignedOn: input.basis.signedOn } : {}),
			// TDS settles a side beside the set-off, so it takes from what that side owes first: theirs from what they owe
			// us, ours from what we owe them.
			receivableINR: roundMoney(sides.owesUsINR - theirTdsOf(input)),
			payableINR: roundMoney(sides.weOweINR - tdsINR),
			amountINR: input.amountINR,
			on,
		});
		if (refusal)
			throw refuse(refusal, 'This set-off can’t be recorded', 'amountINR', {
				receivableINR: sides.owesUsINR,
				payableINR: sides.weOweINR,
			});
	}

	/** Records a set-off: its entry, every paper it settles and the account's row, together or not at all. */
	async record(id: string, input: SetOffWrite, actor: Actor, now = new Date()): Promise<LedgerEntry[]> {
		const on = input.on ?? istDay(now);
		const stamp = await this.allowed(await this.businesses.get(id), input, on, actor, now);
		const tds = input.tds ? await this.tds.prepare(input.tds, id, on) : null;
		const tdsINR = tds?.amountINR ?? 0;
		// A paper with no location of its own is booked where the company's other entries without one are.
		const home = defaultStockLocation(await this.locations.list());
		if (!home) throw new ConflictException(accountsRefusal('books_need_a_location'));
		const documentId = `jv_setoff_${input.requestKey}`;
		const at = now.toISOString();
		const who = { by: actor.id, at };
		const { rows, already } = await this.transactions.withTransaction(async (context) => {
			// R1-27: everything it is judged by is read in the account's turn, so two set-offs of one business at once
			// never both use one balance, whichever copy of the API each press reached.
			await this.turns.takeTurns([accountTurn(id)], null, context);
			const made = (await this.accounts.forDocument(documentId, context)).filter((row) => row.kind === 'setOff');
			if (made.length) return { rows: this.sameAgain(made, id, input), already: true };
			const business = await this.businesses.get(id);
			const sides = await this.sidesOf(id, on);
			this.check(business, input, on, sides, tdsINR);
			const settled = this.spread(sides, input, tdsINR);
			if (input.tdsDeducted)
				await this.books.ensureRoleLedger('tds_receivable', 'TDS receivable', 'loans_and_advances', actor.id);
			const voucher = await this.books.post(
				{
					date: on,
					narration: `Set-off · ${business.legalName} · ${input.note}`.slice(0, 500),
					lines: businessSetOffPosting(
						settled.bills.map((bill) => ({
							locationId: bill.locationId ?? home,
							amountINR: bill.amountINR,
						})),
						tdsINR,
						theirTdsOf(input),
					).map((line) => ({ ...line, narration: business.legalName })),
					source: { type: 'businessSetOff', id: documentId },
					idempotencyKey: bookKey(documentId),
					stamp,
					about: { party: business.legalName, reason: input.note },
					mayPostWhenClosed: !!actor.mayPostWhenClosed,
					// A shut month is refused in words, never moved: every paper it settles is dated the same day as its entry.
					late: 'never',
				},
				context,
				actor.id,
			);
			const number = voucher.number;
			for (const bill of settled.bills)
				await this.bills.settle(
					bill.kind,
					bill.id,
					{ setOffId: documentId, number, date: on, amountINR: bill.amountINR },
					who,
					context,
				);
			await tds?.keep({ type: 'businessSetOff', id: documentId, number }, actor.id, context);
			// It joins the list checked against our 26AS, as one deducted from a receipt does. The name is kept as issued on
			// purpose: it is who deducted it, on that day.
			if (input.tdsDeducted)
				await this.deducted.insertReceivable(
					TdsReceivable.parse({
						id: `tdsr_${documentId}`,
						date: on,
						businessId: id,
						partyName: business.legalName,
						section: input.tdsDeducted.section,
						amountINR: input.tdsDeducted.amountINR,
						receiptId: documentId,
						receiptNumber: number,
						createdAt: at,
						createdBy: actor.id,
					}),
					context,
				);
			const orders = [];
			const openings = [];
			for (const { orderId, orderNumber, amountINR, opening } of settled.orders)
				if (opening)
					openings.push(
						await this.orders.settleOpening(
							{ id: orderId, number: orderNumber },
							amountINR,
							{ id: documentId, number, on },
							context,
							now,
						),
					);
				else
					orders.push(
						await this.orders.settle(
							{ orderId, orderNumber },
							amountINR,
							{ number, on },
							actor,
							context,
							now,
						),
					);
			// The account's own row, and the set-off's record. Its papers' numbers are copied values, kept as issued on
			// purpose: a posted paper's number never changes. A second row under this id is refused by the database.
			const row = await this.accounts.append(
				LedgerEntry.parse({
					id: `led_${documentId}_receivable`,
					businessId: id,
					side: 'receivable',
					kind: 'setOff',
					// What their orders were settled by: the set-off and the TDS they deducted.
					amountINR: -roundMoney(input.amountINR + theirTdsOf(input)),
					documentType: 'journal',
					documentId,
					documentNumber: number,
					note: input.note,
					agreement:
						input.basis.kind === 'oneOff'
							? {
									reference: input.basis.reference,
									signedOn: input.basis.signedOn,
									mediaId: input.basis.mediaId,
								}
							: null,
					setOff: {
						voucherId: voucher.id,
						on,
						tdsINR,
						tdsDeducted: input.tdsDeducted,
						bills: settled.bills.map(({ kind, id: billId, number: billNumber, amountINR }) => ({
							kind,
							id: billId,
							number: billNumber,
							amountINR,
						})),
						orders,
						openings,
					},
					at: entryMoment(on, now),
					by: actor.id ?? 'system',
				}),
				context,
			);
			return { rows: [row], already: false };
		});
		if (!already)
			await auditOrdersChange(this.audit, actor.id, 'business.setoff', 'business', id, {
				amountINR: input.amountINR,
				tdsINR,
				tdsDeductedINR: theirTdsOf(input),
				number: (rows as [LedgerEntry])[0].documentNumber,
				date: on,
			});
		return rows;
	}

	/**
	 * Undoes a set-off on a day with a reason (so04): never edited or deleted. A reversing entry, both accounts and every
	 * paper it settled as before; once only. Allowed with the switch off, so a set-off never outlives the switch.
	 */
	async undo(
		id: string,
		documentId: string,
		write: { reason: string; on: string | null },
		actor: Actor,
		now = new Date(),
	): Promise<LedgerEntry[]> {
		const { legalName } = await this.businesses.get(id);
		const today = istDay(now);
		const on = write.on ?? today;
		const [record] = (await this.standing(id, documentId)) as [LedgerEntry];
		const stamp = await this.dates.check('setOff.undoneOn', on, {
			person: actor.dates ?? null,
			record: setOffUndoFacts(record),
			now,
			path: 'on',
		});
		await this.refuseHeld(documentId, on, today);
		const { entries, booked } = await this.transactions.withTransaction(async (context) => {
			// Read again and written in the account's turn, so two presses can never both find it standing; each reversing
			// row's id is made from the row it turns, and the database refuses a second one.
			await this.turns.takeTurns([accountTurn(id)], null, context);
			const originals = await this.standing(id, documentId, context);
			const setOff = originals.find((row) => row.setOff);
			const reversal = setOff
				? await this.undoPapers(
						setOff,
						{ on, reason: write.reason, stamp, party: legalName },
						actor,
						context,
						now,
					)
				: await this.reversalNumber(on, actor, context);
			// One write after the other: a transaction's session takes one operation at a time (as A-07).
			const written: LedgerEntry[] = [];
			for (const original of originals)
				written.push(
					await this.accounts.append(
						LedgerEntry.parse({
							id: `${original.id}_reversed`,
							businessId: id,
							side: original.side,
							kind: 'reversal',
							amountINR: -original.amountINR,
							documentType: 'journal',
							documentId: reversal.id,
							documentNumber: reversal.number,
							note: write.reason,
							reversalOf: original.id,
							agreement: null,
							at: entryMoment(on, now),
							by: actor.id ?? 'system',
						}),
						context,
					),
				);
			return { entries: written, booked: !!setOff };
		});
		await auditOrdersChange(
			this.audit,
			actor.id,
			'business.setoff_reversed',
			'business',
			id,
			stamped(
				{
					documentId,
					number: (entries as [LedgerEntry])[0].documentNumber,
					reason: write.reason,
					date: on,
				},
				// The reversing entry's own line says the day; here only for a set-off from before one entered the books.
				booked ? null : stamp,
			),
		);
		return entries;
	}

	/** Refuses an undo the books hold back: a day after today, or before the entry's own. */
	private async refuseHeld(documentId: string, on: string, today: string): Promise<void> {
		const hold = await this.books.undoHold([bookKey(documentId)], on, today);
		if (hold) throw new ConflictException(accountsRefusal(hold));
	}

	/** The rows of a set-off that still stands; refused when there is none, or it was undone. */
	private async standing(id: string, documentId: string, context?: TransactionContext): Promise<LedgerEntry[]> {
		const rows = (await this.accounts.forDocument(documentId, context)).filter(
			(row) => row.businessId === id && row.kind === 'setOff',
		);
		if (!rows.length)
			throw new NotFoundException(codedRefusal('setoff_missing', 'That set-off does not exist', 'documentId'));
		for (const row of rows)
			if (await this.accounts.findReversalOf(id, row.id, context))
				throw refuse('already_reversed', 'That set-off was already reversed', 'documentId');
		return rows;
	}

	/** Every paper of the set-off as before, its TDS and its entry turned round. Answers with the reversing entry. */
	private async undoPapers(
		row: LedgerEntry,
		undo: { on: string; reason: string; stamp: DateStamp | null; party: string },
		actor: Actor,
		context: TransactionContext,
		now: Date,
	): Promise<{ id: string; number: string }> {
		const setOff = row.setOff as NonNullable<LedgerEntry['setOff']>;
		const refusal = await this.orders.undoRefusal(setOff.orders);
		if (refusal) throw refusal;
		const reversal = await this.books.undoByKeys(
			[bookKey(row.documentId)],
			{ ...undo, reason: `Set-off ${row.documentNumber} undone: ${undo.reason}` },
			context,
			actor.id,
			!!actor.mayPostWhenClosed,
		);
		// A set-off is posted with its record, in one transaction: no entry under its key means the books were changed by
		// hand, and turning the papers alone would part them from the books.
		if (!reversal) throw refuse('entry_missing', 'The entry of this set-off is not in the books', 'documentId');
		const at = now.toISOString();
		const undone = { on: undo.on, reason: undo.reason, at, by: actor.id, number: reversal.number };
		for (const bill of setOff.bills)
			await this.bills.undo(bill.kind, bill.id, row.documentId, undone, { by: actor.id, at }, context);
		if (setOff.tdsINR > 0)
			await this.tds.reverse(
				'businessSetOff',
				row.documentId,
				{ at, by: actor.id, reason: undo.reason },
				context,
			);
		if (setOff.tdsDeducted) await this.deducted.reverseReceivables(row.documentId, context);
		for (const order of setOff.orders)
			await this.orders.undo(
				order,
				{ on: undo.on, reason: undo.reason, voucherId: reversal.id },
				actor,
				context,
				now,
			);
		for (const opening of setOff.openings)
			await this.orders.undoOpening(opening.id, row.documentId, undone, context);
		return { id: reversal.id, number: reversal.number };
	}

	/** A set-off recorded before one entered the books: its two rows are turned under a journal number of their own. */
	private async reversalNumber(
		on: string,
		actor: Actor,
		context: TransactionContext,
	): Promise<{ id: string; number: string }> {
		const id = `jv_${randomUUID()}`;
		const number = await this.numbers.issue(
			'journal',
			{ date: on, holder: { kind: 'businessJournal', id }, by: actor.id },
			context,
		);
		return { id, number };
	}
}
