import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import {
	ReturnSettings,
	mainCategoryId,
	type CommissionEntry,
	type CommissionPaidBy,
	type CommissionRuleSetVersion,
	type CreditNote,
	type Employee,
	type Order,
	type OrderLine,
	type OrderSalesman,
	type OrderSalesmanWrite,
	type TaxInvoice,
	type VoucherSourceType,
} from '@saha-textile/contracts';
import {
	StaleRevisionError,
	commissionByLine,
	commissionRuleFor,
	commissionVersionOn,
	entriesOfPresentSalesman,
	evaluateCommission,
	istDay,
	levelCommission,
	planCommissionTakeBack,
	roundMoney,
	salesmanChangedAt,
	type AdminOrderRepository,
	type AuditLogRepository,
	type CommissionRepository,
	type CommissionTakeBackItem,
	type CreditNoteRepository,
	type EmployeeRepository,
	type ProductRepository,
	type SiteSettingsRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { historyEntry, metaOf } from '../admin-orders/admin-orders.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMMISSION_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	PRODUCT_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { LocationsService } from '../locations/locations.service';
import { commissionLedgers, type CommissionLedgerIds } from './commission-ledgers';
import {
	commissionSaleOf,
	earnedEntries,
	paiseOf,
	piecesGone,
	salesmanFacts,
	type CommissionSaleFacts,
} from './commission-sale';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** Whether Sales commission is worked out for a bill, and by which rule set (none: an exception says no commission). */
export interface CommissionDecision {
	on: boolean;
	ruleSetId: string | null;
}

/** What a take-back is for: a credit note, or a changed salesman. */
interface TakeBackCause {
	reason: 'return' | 'salesmanChanged';
	creditNote: { id: string; number: string } | null;
	/** The day it happened: a minus line's pay date, and the day of the books entry. */
	date: string;
	keyOf: (entry: CommissionEntry) => string;
	bookKey: string;
	narration: string;
	source: { type: VoucherSourceType; id: string; number: string | null };
}

/**
 * What each counter bill earns its salesman (Salesman and commission brief, decisions S6, S7, S9, S10, S13). Entries
 * are written in the transaction of the sale, the credit note or the salesman change that makes them, each with a
 * once-per key (`packages/adapters-db-mongo/src/once-per.ts`), so a second run of the same thing writes nothing; a
 * change to an entry names the version it read, so a payroll approval and a return never both win on one entry.
 *
 * Books (S9): the expense on the sale day with a "Commission payable — on hold" liability; a take-back, before or after
 * payout, turns it round on the day it happens; payroll clears the liability when it pays.
 */
@Injectable()
export class CommissionEntriesService {
	constructor(
		@Inject(COMMISSION_REPOSITORY) private readonly repo: CommissionRepository,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'get'>,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'get' | 'listForOrder'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly notes: Pick<CreditNoteRepository, 'listForInvoice'>,
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: Pick<SiteSettingsRepository, 'get'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'chart' | 'addLedger' | 'post'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(LocationsService) private readonly reach: Pick<LocationsService, 'scope'>,
		@Inject(PRODUCT_REPOSITORY) private readonly products: Pick<ProductRepository, 'findById'>,
	) {}

	/**
	 * The salesman of a counter bill (S4, the owner's note on R3-2): one is needed on every counter sale, and only the
	 * counter shop's own staff, on the payroll on that day (joined, not left), are taken.
	 */
	async salesmanAt(employeeId: string | null | undefined, locationId: string, day: string): Promise<Employee> {
		if (!employeeId) throw refuse('counter_salesman_needed');
		const employee = await this.employees.get(employeeId);
		const here =
			!!employee &&
			employee.locationId === locationId &&
			employee.joinedOn <= day &&
			(!employee.leftOn || employee.leftOn >= day);
		if (!here) throw refuse('counter_salesman_not_here');
		return employee;
	}

	/**
	 * A counter bill's lines with each product's categories and main category, which the commission rules and the
	 * reports by kind read. Copied values, kept as issued on purpose: a bill keeps the categories its products were
	 * filed under on the sale day, as a shop order's lines do.
	 */
	async withCategories(lines: readonly OrderLine[]): Promise<OrderLine[]> {
		const found = new Map<string, string[]>();
		const out: OrderLine[] = [];
		for (const line of lines) {
			if (!found.has(line.productId))
				found.set(line.productId, (await this.products.findById(line.productId, 'admin'))?.categoryIds ?? []);
			const categoryIds = found.get(line.productId) as string[];
			out.push({ ...line, categoryIds, mainCategoryId: mainCategoryId(categoryIds) });
		}
		return out;
	}

	/**
	 * Before a sale's transaction: the two commission ledgers, made at first use, while Sales commission is on for the
	 * business. Null while it is off (nothing will post).
	 */
	async ready(by: string | null): Promise<CommissionLedgerIds | null> {
		const settings = await this.repo.getSettings();
		return settings?.enabled ? commissionLedgers(this.ledger, by) : null;
	}

	/**
	 * Inside the sale's transaction: whether commission is worked out for this bill (the business switch and the shop's
	 * own, read now, never before the transaction), and the rule set that decides it: the person's own exception, their
	 * designation's, else the shop's.
	 */
	async decide(
		salesman: Pick<Employee, 'id' | 'designation'>,
		locationId: string,
		context: TransactionContext,
	): Promise<CommissionDecision> {
		const settings = await this.repo.getSettings(context);
		const exceptions = await this.repo.listExceptions(context);
		const choice = commissionRuleFor({
			settings,
			exceptions,
			employeeId: salesman.id,
			designation: salesman.designation,
			locationId,
		});
		return { on: choice.on, ruleSetId: choice.ruleSetId };
	}

	/** The shop's return window in days, `accounts.returns` (S6: nothing is paid before it ends). */
	private async returnWindow(): Promise<number> {
		return ReturnSettings.parse((await this.settings.get('accounts.returns')) ?? {}).windowDays;
	}

	/** A rule set's version in force on a sale day, with the set's name as it is today (kept on the entries). */
	private async inForce(ruleSetId: string | null, day: string, context: TransactionContext) {
		if (!ruleSetId) return null;
		const version = commissionVersionOn(await this.repo.versionsOf([ruleSetId], context), day);
		if (!version) return null;
		const ruleSet = await this.repo.findRuleSet(ruleSetId);
		return { id: ruleSetId, name: ruleSet?.name ?? '', version: version.version, body: version.body };
	}

	/** The version an entry was worked out on; null when it names none, or one no longer kept. */
	private async versionOf(
		entry: Pick<CommissionEntry, 'ruleSetId' | 'ruleSetVersion'>,
		context: TransactionContext,
	): Promise<CommissionRuleSetVersion | null> {
		if (!entry.ruleSetId) return null;
		const versions = await this.repo.versionsOf([entry.ruleSetId], context);
		return versions.find((version) => version.version === entry.ruleSetVersion) ?? null;
	}

	/**
	 * Saves the bill as it stands in this transaction. Commission taken back or given back on it and a change of its
	 * salesman at the same moment then never both go by the bill as it was before: one waits for the other and is
	 * worked out again, or is refused.
	 */
	private async hold(order: Order, context: TransactionContext): Promise<void> {
		await this.orders.update(order, order.revision, context, metaOf(order));
	}

	private async insert(entries: readonly CommissionEntry[], context: TransactionContext): Promise<void> {
		try {
			await this.repo.insertEntries(entries, context);
		} catch (error) {
			// The unique key refused a second write of the same sale line, change or take-back: nothing is written twice.
			if (error instanceof Error && error.message === 'commission_entry_exists')
				throw new ConflictException(accountsRefusal('commission_entry_exists'));
			throw error;
		}
	}

	/** Saves an entry over the version read; refused when a payroll approval or another return changed it first. */
	private async save(entry: CommissionEntry, context: TransactionContext): Promise<void> {
		if (!(await this.repo.saveEntry(entry, entry.version, context)))
			throw new ConflictException(accountsRefusal('commission_entry_changed'));
	}

	/** The books entry of commission earned (expense, on hold) or taken back (the other way round). */
	private async book(
		way: 'earn' | 'back',
		paise: number,
		at: { date: string; locationId: string; key: string; narration: string; source: TakeBackCause['source'] },
		ledgers: CommissionLedgerIds | null,
		by: string | null,
		context: TransactionContext,
	): Promise<void> {
		if (paise <= 0) return;
		// Made before the transaction on the usual path; here only when the switch was turned on in between.
		const ids = ledgers ?? (await commissionLedgers(this.ledger, by));
		const [debit, credit] = way === 'earn' ? [ids.expense, ids.onHold] : [ids.onHold, ids.expense];
		await this.ledger.post(
			{
				kind: 'journal',
				date: at.date,
				narration: at.narration,
				source: at.source,
				idempotencyKey: at.key,
				// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
				late: 'automatic',
				lines: [
					{ ledger: { id: debit }, locationId: at.locationId, debitPaise: paise },
					{ ledger: { id: credit }, locationId: at.locationId, creditPaise: paise },
				],
			},
			context,
			by,
		);
	}

	/**
	 * A counter sale's commission, in the sale's own transaction (S6: earned on the bill). Nothing is written while
	 * Sales commission is off for the business or the shop (the bill still names its salesman). While it is on, every
	 * line gets an entry, nothing-amounts too, so the salesman's sales of the month can be read from them.
	 */
	async earn(
		input: {
			order: Order;
			invoice: TaxInvoice;
			salesman: Employee;
			decision: CommissionDecision;
			paidBy: readonly CommissionPaidBy[];
			at: string;
			by: string | null;
			ledgers: CommissionLedgerIds | null;
		},
		context: TransactionContext,
	): Promise<void> {
		if (!input.decision.on) return;
		const { order, invoice, salesman } = input;
		const saleDate = invoice.date;
		const facts: CommissionSaleFacts = {
			paidBy: [...input.paidBy],
			buyerHasGstin: !!order.buyer?.gstin,
			salesmanSalesThisMonthINR: await this.repo.salesBetween(
				salesman.id,
				`${saleDate.slice(0, 7)}-01`,
				saleDate,
				context,
			),
			...salesmanFacts(salesman),
			returnWindowDays: await this.returnWindow(),
		};
		const sale = commissionSaleOf({ invoice, order, employeeId: salesman.id, facts });
		const ruleSet = await this.inForce(input.decision.ruleSetId, saleDate, context);
		const entries = earnedEntries(
			sale,
			ruleSet ? evaluateCommission(ruleSet.body, sale) : null,
			{
				employee: salesman,
				locationId: invoice.locationId,
				order,
				invoice,
				saleDate,
				ruleSet,
				facts,
				at: input.at,
				by: input.by,
			},
			(lineId, stepId) => `earn:sale:${order.id}:${lineId}:${stepId}`,
		);
		await this.insert(entries, context);
		await this.book(
			'earn',
			sum(entries.map((entry) => paiseOf(entry.amountINR))),
			{
				date: saleDate,
				locationId: invoice.locationId,
				key: `commissionEarn:${order.id}`,
				narration: `Sales commission · ${invoice.number} · ${salesman.name}`,
				source: { type: 'commission', id: order.id, number: order.orderNumber },
			},
			input.ledgers,
			input.by,
			context,
		);
	}

	/**
	 * What each line of a bill earns now: the bill worked out again with the pieces that are left (the credit notes in
	 * force taken off), on the version that earned it and the sale's facts kept on its entries, so a slab on the bill's
	 * value or a cap per bill gives what the smaller bill earns. Entries without a version (made with no rule set in
	 * force) earn nothing either way; entries without their facts or whose version is gone fall back to each line's
	 * share by pieces left.
	 */
	private async earnsNow(
		order: Order,
		invoice: TaxInvoice,
		own: readonly CommissionEntry[],
		context: TransactionContext,
	): Promise<Map<string, number>> {
		const gone = piecesGone(await this.notes.listForInvoice(invoice.id, context));
		const first = own.find((e) => e.kind === 'earned' && e.saleFacts && e.ruleSetId && e.ruleSetVersion !== null);
		const version = first ? await this.versionOf(first, context) : null;
		if (first?.saleFacts && version) {
			const sale = commissionSaleOf({
				invoice,
				order,
				employeeId: first.employeeId,
				facts: first.saleFacts,
				gone,
			});
			return commissionByLine(evaluateCommission(version.body, sale));
		}
		const byLine = new Map<string, number>();
		for (const line of invoice.lines) {
			const earned = sum(
				own.filter((e) => e.kind === 'earned' && e.lineId === line.lineId).map((e) => e.earnedINR),
			);
			const left = Math.max(0, line.quantity - (gone.get(line.lineId) ?? 0));
			byLine.set(line.lineId, roundMoney((earned * left) / line.quantity));
		}
		return byLine;
	}

	/**
	 * What a salesman who takes a bill over earns on it: the bill as it stands (the pieces returned since left out), by
	 * today's exceptions and shop rule set and the version in force on the sale day, with the bill's own facts of that
	 * day (`kept`, from an entry of the sale) and the new salesman's.
	 */
	private async earnedOnTakingOver(
		input: {
			order: Order;
			invoice: TaxInvoice;
			salesman: Employee;
			locationId: string;
			kept: CommissionSaleFacts | null;
			returnWindowDays: number;
			at: string;
			by: string | null;
			keyOf: (lineId: string, stepId: string) => string;
		},
		context: TransactionContext,
	): Promise<CommissionEntry[]> {
		const { order, invoice, salesman, locationId, kept, at, by } = input;
		const saleDate = invoice.date;
		const facts: CommissionSaleFacts = {
			paidBy: kept?.paidBy ?? [],
			buyerHasGstin: kept?.buyerHasGstin ?? !!order.buyer?.gstin,
			returnWindowDays: kept?.returnWindowDays ?? input.returnWindowDays,
			salesmanSalesThisMonthINR: await this.repo.salesBetween(
				salesman.id,
				`${saleDate.slice(0, 7)}-01`,
				saleDate,
				context,
			),
			...salesmanFacts(salesman),
		};
		const sale = commissionSaleOf({
			invoice,
			order,
			employeeId: salesman.id,
			facts,
			gone: piecesGone(await this.notes.listForInvoice(invoice.id, context)),
		});
		const ruleSet = await this.inForce(await this.ruleSetToday(salesman, locationId, context), saleDate, context);
		return earnedEntries(
			sale,
			ruleSet ? evaluateCommission(ruleSet.body, sale) : null,
			{ employee: salesman, locationId, order, invoice, saleDate, ruleSet, facts, at, by },
			input.keyOf,
		);
	}

	/**
	 * Takes back (S7). An entry not yet paid is cut down, or cancelled at nothing: no money moves. An entry already paid
	 * gets a minus line, which payroll takes from the next commission, else from the payslip within the limit on
	 * deductions; when the person had already left on that day it is written off at once (S8) and the books keep the
	 * expense. Never more than the entry still earns.
	 */
	private async apply(
		items: readonly CommissionTakeBackItem[],
		cause: TakeBackCause,
		locationId: string,
		ledgers: CommissionLedgerIds | null,
		by: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		let backPaise = 0;
		const minus: CommissionEntry[] = [];
		for (const { entry, amountINR, paid } of items) {
			if (!paid) {
				const left = roundMoney(entry.amountINR - amountINR);
				await this.save(
					{
						...entry,
						amountINR: left,
						status: left <= 0 ? 'cancelled' : 'open',
						cuts: [
							...entry.cuts,
							{
								at,
								by,
								amountINR,
								creditNoteId: cause.creditNote?.id ?? null,
								creditNoteNumber: cause.creditNote?.number ?? null,
								reason: cause.reason,
							},
						],
					},
					context,
				);
				backPaise += paiseOf(amountINR);
				continue;
			}
			const leftOn = (await this.employees.get(entry.employeeId))?.leftOn ?? null;
			const writtenOff = !!leftOn && leftOn <= cause.date;
			minus.push({
				...entry,
				id: `ce_${randomUUID()}`,
				kind: 'takeBack',
				key: cause.keyOf(entry),
				// Something is only ever taken back from an entry that earned something, so this never divides by nothing.
				taxableINR: -roundMoney((entry.taxableINR * amountINR) / entry.earnedINR),
				amountINR: -amountINR,
				earnedINR: -amountINR,
				payDate: cause.date,
				paidMonth: null,
				paidRunId: null,
				cuts: [],
				takesBack: {
					entryId: entry.id,
					creditNoteId: cause.creditNote?.id ?? null,
					creditNoteNumber: cause.creditNote?.number ?? null,
					reason: cause.reason,
					paidMonth: entry.paidMonth,
				},
				recovered: [],
				status: writtenOff ? 'writtenOff' : 'open',
				createdAt: at,
				createdBy: by,
				version: 0,
			});
			if (!writtenOff) backPaise += paiseOf(amountINR);
		}
		await this.insert(minus, context);
		await this.book(
			'back',
			backPaise,
			{ date: cause.date, locationId, key: cause.bookKey, narration: cause.narration, source: cause.source },
			ledgers,
			by,
			context,
		);
	}

	/**
	 * A credit note issued on a counter bill (a return, an exchange, pieces cancelled), in the note's own transaction:
	 * the bill's present salesman keeps only what the bill earns with the pieces that are left, by the rules they are on
	 * the bill with. A note that takes no pieces back (a price adjustment) changes nothing, and a return never raises a
	 * line's commission.
	 */
	async takeBack(note: CreditNote, by: string | null, now: Date, context: TransactionContext): Promise<void> {
		if (!note.number || piecesGone([note]).size === 0) return;
		const order = await this.orders.findById(note.orderId);
		const salesman = order?.salesman;
		if (!order || !salesman) return;
		const own = entriesOfPresentSalesman(order, await this.repo.entriesForOrder(order.id, context));
		if (!own.length) return;
		const invoice = await this.invoices.get(note.invoiceId);
		if (!invoice) return;
		await this.hold(order, context);
		await this.apply(
			planCommissionTakeBack(own, await this.earnsNow(order, invoice, own, context)),
			{
				reason: 'return',
				creditNote: { id: note.id, number: note.number },
				date: note.date,
				keyOf: (entry) => `back:cn:${note.id}:${entry.id}`,
				bookKey: `commissionTakeBack:${note.id}`,
				narration: `Sales commission taken back · ${note.number} · ${salesman.name}`,
				source: { type: 'commissionTakeBack', id: note.id, number: note.number },
			},
			note.locationId,
			null,
			by,
			now.toISOString(),
			context,
		);
	}

	/**
	 * A credit note cancelled or undone by a debit note, in the same transaction: what that note took back is given
	 * back. A cut on an entry not yet paid is undone on the entry; a cut on an entry paid since, and whatever payroll
	 * already recovered of a minus line, comes back as a new entry due now; the part of a minus line not yet recovered
	 * is dropped. On a bill whose salesman was changed it goes to the present salesman (`restoreToPresent`).
	 */
	async restore(note: CreditNote, by: string | null, now: Date, context: TransactionContext): Promise<void> {
		const order = await this.orders.findById(note.orderId);
		if (order?.salesman?.commissionOn) await this.hold(order, context);
		if (order?.salesman && salesmanChangedAt(order) !== null)
			return this.restoreToPresent(note, order, order.salesman, by, now, context);
		const entries = await this.repo.entriesForOrder(note.orderId, context);
		const today = istDay(now);
		const at = now.toISOString();
		const fresh: CommissionEntry[] = [];
		let paise = 0;
		const again = (entry: CommissionEntry, amountINR: number): CommissionEntry => ({
			...entry,
			id: `ce_${randomUUID()}`,
			kind: 'earned',
			key: `earn:restore:${note.id}:${entry.id}`,
			// The line's taxable value stays on the entry it was sold on; this one only carries the money back.
			taxableINR: 0,
			amountINR,
			earnedINR: amountINR,
			payDate: today,
			paidMonth: null,
			paidRunId: null,
			cuts: [],
			takesBack: null,
			recovered: [],
			status: 'open',
			createdAt: at,
			createdBy: by,
			version: 0,
		});
		for (const entry of entries) {
			if (entry.kind === 'earned') {
				const cut = roundMoney(
					sum(entry.cuts.filter((c) => c.creditNoteId === note.id).map((c) => c.amountINR)),
				);
				if (cut <= 0) continue;
				if (entry.paidMonth === null)
					await this.save(
						{
							...entry,
							amountINR: roundMoney(entry.amountINR + cut),
							status: 'open',
							cuts: entry.cuts.filter((c) => c.creditNoteId !== note.id),
						},
						context,
					);
				else fresh.push(again(entry, cut));
				paise += paiseOf(cut);
				continue;
			}
			if (entry.takesBack?.creditNoteId !== note.id || entry.status === 'cancelled') continue;
			const recovered = roundMoney(sum(entry.recovered.map((r) => r.amountINR)));
			// The books hold the whole of an open minus line; of one written off, only what payroll recovered.
			paise += paiseOf(entry.status === 'writtenOff' ? recovered : -entry.amountINR);
			if (recovered > 0) {
				fresh.push(again(entry, recovered));
				await this.save({ ...entry, amountINR: -recovered }, context);
			} else await this.save({ ...entry, status: 'cancelled' }, context);
		}
		await this.insert(fresh, context);
		await this.book(
			'earn',
			paise,
			{
				date: today,
				locationId: note.locationId,
				key: `commissionRestore:${note.id}`,
				narration: `Sales commission given back · ${note.number ?? note.id} undone`,
				source: { type: 'commissionRestore', id: note.id, number: note.number },
			},
			null,
			by,
			context,
		);
	}

	/**
	 * The same on a bill whose salesman was changed (S13): what comes back belongs to the bill's present salesman, who
	 * earns what the bill earns now, with this note's pieces back. The salesman before them gets nothing: their
	 * commission was taken back when the bill changed hands. A bill made while Sales commission was off earns nobody
	 * anything, and a note that took no pieces back changes nothing.
	 */
	private async restoreToPresent(
		note: CreditNote,
		order: Order,
		salesman: OrderSalesman,
		by: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		const { number } = note;
		if (!number || !salesman.commissionOn) return;
		if (piecesGone([{ ...note, status: 'issued', debitNoteId: null }]).size === 0) return;
		const invoice = await this.invoices.get(note.invoiceId);
		if (!invoice) return;
		const at = now.toISOString();
		const date = istDay(now);
		const entries = await this.repo.entriesForOrder(order.id, context);
		const held = entriesOfPresentSalesman(order, entries);
		const keyOf = (lineId: string, stepId: string) => `earn:restore:${note.id}:${lineId}:${stepId}`;
		const level = levelCommission(
			held,
			await this.presentEarns({ note, order, salesman, invoice, entries, held, at, by, keyOf }, context),
			note.id,
		);
		for (const entry of level.save) await this.save(entry, context);
		await this.insert(level.fresh, context);
		const source = { type: 'commissionRestore' as const, id: note.id, number };
		await this.book(
			level.paise < 0 ? 'back' : 'earn',
			Math.abs(level.paise),
			{
				date,
				locationId: note.locationId,
				key: `commissionRestore:${note.id}`,
				narration: `Sales commission given back · ${number} undone · ${salesman.name}`,
				source,
			},
			null,
			by,
			context,
		);
		await this.apply(
			level.back,
			{
				reason: 'return',
				creditNote: { id: note.id, number },
				date,
				keyOf: (entry) => `back:restore:${note.id}:${entry.id}`,
				bookKey: `commissionRestoreBack:${note.id}`,
				narration: `Sales commission worked out again · ${number} undone · ${salesman.name}`,
				source,
			},
			note.locationId,
			null,
			by,
			at,
			context,
		);
	}

	/**
	 * What the bill earns its present salesman now, one entry for each line and step: on the version and the facts kept
	 * on their entries; or, when they have none (every piece had come back when the bill became theirs), as on taking
	 * the bill over.
	 */
	private async presentEarns(
		input: {
			note: CreditNote;
			order: Order;
			salesman: OrderSalesman;
			invoice: TaxInvoice;
			entries: readonly CommissionEntry[];
			held: readonly CommissionEntry[];
			at: string;
			by: string | null;
			keyOf: (lineId: string, stepId: string) => string;
		},
		context: TransactionContext,
	): Promise<CommissionEntry[]> {
		const { note, order, salesman, invoice, at, by, keyOf } = input;
		const locationId = note.locationId;
		const first = input.held.find((entry) => entry.kind === 'earned');
		const version = first ? await this.versionOf(first, context) : null;
		if (first?.saleFacts && (version || !first.ruleSetId)) {
			const facts = first.saleFacts;
			const sale = commissionSaleOf({
				invoice,
				order,
				employeeId: salesman.employeeId,
				facts,
				gone: piecesGone(await this.notes.listForInvoice(invoice.id, context)),
			});
			return earnedEntries(
				sale,
				version ? evaluateCommission(version.body, sale) : null,
				{
					employee: { id: salesman.employeeId, name: salesman.name, code: salesman.code },
					locationId,
					order,
					invoice,
					saleDate: invoice.date,
					ruleSet: version && { id: version.ruleSetId, name: first.ruleSetName, version: version.version },
					facts,
					at,
					by,
				},
				keyOf,
			);
		}
		const employee = await this.employees.get(salesman.employeeId);
		if (!employee) return [];
		return this.earnedOnTakingOver(
			{
				order,
				invoice,
				salesman: employee,
				locationId,
				kept: input.entries.find((entry) => entry.saleFacts)?.saleFacts ?? null,
				returnWindowDays: await this.returnWindow(),
				at,
				by,
				keyOf,
			},
			context,
		);
	}

	/**
	 * Changes a counter bill's salesman (S13: order.edit, with a reason kept in the order's history). In one
	 * transaction: everything the old salesman still earns on the bill is taken back (cut while unpaid, a minus line once
	 * paid); when the bill was made with commission on, the new salesman earns what the bill earns now (pieces returned
	 * since left out), by today's exceptions and shop rule set and the version in force on the sale day; the bill then
	 * names the new salesman. The order is saved over the revision read, so two changes at once make one.
	 */
	async changeSalesman(
		orderId: string,
		write: OrderSalesmanWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<Order> {
		const order = await this.orders.findById(orderId);
		if (order?.channel !== 'counter') throw new NotFoundException(accountsRefusal('counter_sale_not_found'));
		const locationId = order.shipsFromLocationId ?? '';
		const scope = await this.reach.scope(principal);
		if (!scope.all && !scope.ids.includes(locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const before = order.salesman ?? null;
		if (before?.employeeId === write.employeeId) throw refuse('order_salesman_same');
		const invoice = (await this.invoices.listForOrder(orderId)).find((i) => i.status === 'issued') ?? null;
		const saleDate = invoice?.date ?? istDay(order.createdAt ?? now);
		const salesman = await this.salesmanAt(write.employeeId, locationId, saleDate);
		const by = principal?.userId ?? null;
		const earns = !!before?.commissionOn && !!invoice;
		const ledgers = before?.commissionOn ? await commissionLedgers(this.ledger, by) : null;
		const windowDays = await this.returnWindow();
		const changeId = `sc_${randomUUID()}`;
		const at = now.toISOString();
		const source = { type: 'commissionSalesmanChange' as const, id: changeId, number: order.orderNumber };
		try {
			return await this.tx.withTransaction(async (context) => {
				const all = await this.repo.entriesForOrder(orderId, context);
				const old = before ? all.filter((entry) => entry.employeeId === before.employeeId) : [];
				await this.apply(
					planCommissionTakeBack(old, new Map()),
					{
						reason: 'salesmanChanged',
						creditNote: null,
						date: istDay(now),
						keyOf: (entry) => `back:change:${changeId}:${entry.id}`,
						bookKey: `commissionChangeBack:${changeId}`,
						narration: `Sales commission taken back · ${order.orderNumber} · salesman changed`,
						source,
					},
					locationId,
					ledgers,
					by,
					at,
					context,
				);
				if (earns) {
					const entries = await this.earnedOnTakingOver(
						{
							order,
							invoice,
							salesman,
							locationId,
							kept: old.find((entry) => entry.saleFacts)?.saleFacts ?? null,
							returnWindowDays: windowDays,
							at,
							by,
							keyOf: (lineId, stepId) => `earn:change:${changeId}:${lineId}:${stepId}`,
						},
						context,
					);
					await this.insert(entries, context);
					await this.book(
						'earn',
						sum(entries.map((entry) => paiseOf(entry.amountINR))),
						{
							date: istDay(now),
							locationId,
							key: `commissionChangeEarn:${changeId}`,
							narration: `Sales commission · ${order.orderNumber} · ${salesman.name} (salesman changed)`,
							source,
						},
						ledgers,
						by,
						context,
					);
				}
				// Copied values, kept as issued on purpose: the bill keeps its salesman's name and employee code of the day
				// it was set, and whether commission was on when the bill was made (a change of salesman never turns it on).
				const next: Order = {
					...order,
					salesman: {
						employeeId: salesman.id,
						name: salesman.name,
						code: salesman.code,
						commissionOn: before?.commissionOn ?? false,
					},
					history: [
						...order.history,
						historyEntry({ id: by, name: null }, at, 'salesman', {
							from: before?.name ?? null,
							to: salesman.name,
							comment: write.reason,
						}),
					],
					updatedAt: at,
				};
				const saved = await this.orders.update(next, order.revision, context, metaOf(next));
				await this.audit.append(
					{
						id: `audit_${randomUUID()}`,
						actorUserId: by,
						targetUserId: null,
						audience: 'admin',
						action: 'order.salesman.change',
						entityType: 'order',
						entityId: order.id,
						severity: 'info',
						retentionTier: 'financial_security',
						diffs: [{ field: 'salesman', before: before?.name ?? null, after: salesman.name }],
						metadata: {
							changeId,
							fromEmployeeId: before?.employeeId ?? null,
							toEmployeeId: salesman.id,
							reason: write.reason,
						},
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: at,
					},
					context,
				);
				return saved;
			});
		} catch (error) {
			if (error instanceof StaleRevisionError) throw new ConflictException(accountsRefusal('order_changed'));
			throw error;
		}
	}

	/**
	 * The rule set that would decide a salesman's commission at a shop today, whether or not the switches are on now: a
	 * bill made with commission on keeps earning when its salesman is corrected after Sales commission was turned off.
	 */
	private async ruleSetToday(
		salesman: Pick<Employee, 'id' | 'designation'>,
		locationId: string,
		context: TransactionContext,
	): Promise<string | null> {
		const settings = await this.repo.getSettings(context);
		const exceptions = await this.repo.listExceptions(context);
		const shop = settings?.shops.find((s) => s.locationId === locationId);
		if (!settings || !shop) return null;
		return commissionRuleFor({
			settings: {
				...settings,
				enabled: true,
				shops: settings.shops.map((s) => (s.locationId === locationId ? { ...s, enabled: true } : s)),
			},
			exceptions,
			employeeId: salesman.id,
			designation: salesman.designation,
			locationId,
		}).ruleSetId;
	}
}
