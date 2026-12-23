import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	TdsChallan,
	TdsChallanWrite,
	TdsQuoteQuery,
	type DocumentUndo,
	type PaymentVoucher,
	type TaxRuleEntry,
	type TdsChoice,
	type TdsDeduction,
	type TdsOnPayment,
	type TdsPayableRow,
	type TdsQuote,
	type TdsReceivable,
	type TdsStatementImport,
	type TdsStatementImportResult,
} from '@saha-textile/contracts';
import {
	LATE_PAYMENT_LEDGERS,
	roundMoney,
	TDS_DUE_RULE_SET,
	kindEffects,
	precedingFinancialYear,
	tdsEntriesOf,
	turnoverOf,
	type ChoiceFacts,
	deductionsToTie,
	defaultStockLocation,
	financialYearMonths,
	financialYearOf,
	financialYearStart,
	istDay,
	matchTdsStatement,
	panOf,
	salaryTdsDeductions,
	tdsChallanPosting,
	tdsChoiceFor,
	tdsChoices,
	tdsDueOn,
	tdsNeedsTan,
	tdsPayableRows,
	tdsQuote,
	tdsReturnPeriods,
	readTdsStatement,
	type CompanyRepository,
	type LocationRepository,
	type PaymentVoucherRepository,
	type PayrollRunRepository,
	type SupplierRepository,
	type TdsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { isBank } from '../cash/cash-books';
import {
	COMPANY_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TDS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from './accounts-refusal';
import { EditLogService } from './edit-log';
import { LedgerService } from './ledger.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
/** The key of RS-TDS's no-PAN rate entry (206AA): a data key, the rate itself is the entry's. */
const NO_PAN_RATE = 'no_pan_rate'; // law-values:allow a rule set's entry key, not a rate

/**
 * The first and last days of the quarter a day falls in; the financial year's quarters (April to June…) are the
 * calendar's, so a statement's deductions are matched against all of their quarters'.
 */
export function quarterBounds(day: string): [string, string] {
	const year = Number(day.slice(0, 4));
	const first = Number(day.slice(5, 7)) - ((Number(day.slice(5, 7)) - 1) % 3);
	const last = first + 2;
	const pad = (n: number) => String(n).padStart(2, '0');
	return [`${year}-${pad(first)}-01`, `${year}-${pad(last)}-${new Date(Date.UTC(year, last, 0)).getUTCDate()}`];
}

/** TDS worked out for a payment, before it is kept. */
export interface TdsWorked {
	choice: TdsChoice;
	quote: Omit<TdsQuote, 'paidThisYearINR' | 'paidThisMonthINR'>;
	supplierId: string;
	partyName: string;
	partyPan: string;
	baseINR: number;
	amountINR: number;
}

/**
 * Brief 26 B2, B3: TDS on payments to suppliers. The sections, rates and limits come from the TDS sections rule set
 * (RS-TDS) installed for the company, as on the payment's day; the year's and month's payments to the payee come
 * from their payment vouchers. A deduction is kept with its payment and leaves when the payment is reversed; TDS
 * payable lists each month and section with its due date and challans, and a quarter's deductions make the 26Q.
 */
@Injectable()
export class TdsService {
	constructor(
		@Inject(TDS_REPOSITORY) private readonly store: TdsRepository,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'forSupplier'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries' | 'kind' | 'tdsSectionsOn'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'post' | 'chart' | 'ensureRoleLedger' | 'undoHold' | 'undoByKeys'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** REQUEST-37: salary TDS from the posted payroll runs joins TDS payable. */
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly payroll: Pick<PayrollRunRepository, 'list'>,
		/** V-06 (audit, 12 Dec 2026): the company's TAN, which a challan and the quote's warning read. */
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
	) {}

	/** V-06: whether the company has a TAN to deduct, pay and certify under. */
	private async hasTan(): Promise<boolean> {
		return !!(await this.company.getProfile())?.tan;
	}

	/**
	 * MC-01 (audit, 12 Dec 2026): the sections a payment on a day can deduct under for the company (its kind and deductor
	 * class), each with whether it has to deduct this year and why (the rule entry's deductor test).
	 */
	private async sections(day: string) {
		return this.templates.tdsSectionsOn(day);
	}

	private async entries(day: string) {
		return (await this.sections(day)).map((section) => section.entry);
	}

	/** What a day's choices read besides their entries: the no-PAN rate in force (206AA) and each section's duty. */
	private async facts(day: string, sections: Awaited<ReturnType<TdsService['sections']>>): Promise<ChoiceFacts> {
		const kind = await this.templates.kind();
		const scope = { kind, deductor: kindEffects(kind).tdsDeductorClass };
		const noPan = tdsEntriesOf(await this.templates.ruleSetEntries('RS-TDS'), 'higher_rate', day, scope).find(
			(entry) => entry.key === NO_PAN_RATE,
		);
		const duty = new Map(sections.map((section) => [section.entry.key, section.duty]));
		return { noPanRatePercent: noPan?.ratePercent ?? null, dutyOf: (key) => duty.get(key) };
	}

	/** The sections a payment on this day can deduct under, each with the company's duty this year (MC-01). */
	async choices(day: string): Promise<TdsChoice[]> {
		const sections = await this.sections(day);
		return tdsChoices(
			sections.map((section) => section.entry),
			await this.facts(day, sections),
		);
	}

	/**
	 * MC-01: whether deducting under an entry is required this year, with what the words need when it is not: the
	 * preceding year, the turnover confirmed for it, and the limits it was under.
	 */
	private async dutyWords(
		entry: TaxRuleEntry,
		duty: { liable: boolean; basis: string },
		day: string,
	): Promise<NonNullable<TdsQuote['duty']>> {
		const profile = await this.company.getProfile();
		const test = entry.tds?.test;
		const keys = test?.test === 'prev_year_turnover_above' ? test.limits : [];
		const limits = keys.length
			? (await this.templates.ruleSetEntries('RS-LIMITS', day))
					.filter((limit) => keys.includes(limit.key) && limit.limitINR !== null)
					.map((limit) => ({ code: limit.code, limitINR: limit.limitINR as number }))
			: [];
		const financialYear =
			profile && keys.length ? precedingFinancialYear(day, profile.financialYearStartMonth) : null;
		const record = profile && financialYear ? turnoverOf(profile, financialYear) : null;
		return {
			required: duty.liable,
			basis: duty.basis,
			financialYear,
			turnover: record ? { businessINR: record.businessINR, professionINR: record.professionINR } : null,
			limits,
		};
	}

	/** What was paid to the supplier so far this financial year, and this month, before this day (TDS included). */
	private async paidSoFar(supplierId: string, day: string): Promise<{ year: number; month: number }> {
		const from = financialYearStart(day);
		const paid = (await this.vouchers.forSupplier(supplierId)).filter(
			(v) => v.status === 'paid' && v.date >= from && v.date <= day,
		);
		const sum = (rows: typeof paid) => roundMoney(rows.reduce((s, v) => s + v.amountINR + v.tdsINR, 0));
		return { year: sum(paid), month: sum(paid.filter((v) => v.date.startsWith(day.slice(0, 7)))) };
	}

	/** B2: whether TDS applies to a payment, at what rate, and the TDS. */
	async work(
		tds: TdsOnPayment,
		supplierId: string,
		day: string,
	): Promise<TdsWorked & { paid: { year: number; month: number } }> {
		const sections = await this.sections(day);
		const choice = tdsChoiceFor(
			sections.map((section) => section.entry),
			tds.key,
			await this.facts(day, sections),
		);
		if (!choice) throw refuse('tds_section_unknown');
		const supplier = await this.suppliers.findById(supplierId);
		if (!supplier) throw refuse('tds_supplier_unknown');
		const pan = panOf(supplier);
		// Owner lock: a payee without a PAN pays the rate the rules give (206AA); with no such rule installed, none is guessed.
		if (!pan && choice.noPanRatePercent == null) throw refuse('tds_no_pan_rate_not_installed');
		const paid = await this.paidSoFar(supplierId, day);
		// MC-01, 194-IB: deducted once, in the income-tax year's last month or with the tenancy's last payment.
		const yearEnd = financialYearMonths(financialYearOf(day.slice(0, 7))).at(-1) === day.slice(0, 7);
		const quote = tdsQuote(choice, {
			baseINR: tds.baseINR,
			noPan: !pan,
			paidThisYearINR: paid.year,
			paidThisMonthINR: paid.month,
			finalPayment: yearEnd || !!tds.tenancyEnds,
		});
		return {
			choice,
			quote,
			supplierId,
			partyName: supplier.legalName,
			partyPan: pan,
			baseINR: tds.baseINR,
			amountINR: quote.amountINR,
			paid,
		};
	}

	/** The RS-TDS entry a deduction was made under, as it stood on the deduction's day. */
	private async entryOf(key: string, day: string) {
		return (await this.entries(day)).find((e) => e.key === key);
	}

	async quote(query: TdsQuoteQuery): Promise<TdsQuote> {
		const worked = await this.work(
			{ key: query.key, baseINR: query.baseINR, ...(query.tenancyEnds ? { tenancyEnds: true } : {}) },
			query.supplierId,
			query.day,
		);
		const section = (await this.sections(query.day)).find((s) => s.entry.key === query.key) as {
			entry: TaxRuleEntry;
			duty: { liable: boolean; basis: string };
		};
		const needsTan = tdsNeedsTan(section.entry);
		return {
			...worked.quote,
			// MC-01: a proprietor under last year's limits need not deduct; deducting stays allowed by choice.
			duty: await this.dutyWords(section.entry, section.duty, query.day),
			paidThisYearINR: worked.paid.year,
			paidThisMonthINR: worked.paid.month,
			// V-06: deducting is allowed without a TAN (rule 114A gives a month to apply); the pop-up can say so. A
			// section paid by PAN (194M, 194-IB, 194-IA) never needs one.
			tanMissing: needsTan && !(await this.hasTan()),
		};
	}

	/**
	 * V-06: the month of the first TDS deducted under a TAN (salary TDS, and every section whose rule needs one; never
	 * 194M, 194-IB or 194-IA), for the "apply for a TAN" due day; null when there is none.
	 */
	async tanDutySince(): Promise<string | null> {
		const [deductions, runs] = await Promise.all([
			this.store.deductions('2000-01-01', '9999-12-31'),
			this.payroll.list(),
		]);
		const months: string[] = salaryTdsDeductions(runs).map((d) => d.date.slice(0, 7));
		for (const d of deductions.filter((x) => !x.reversed))
			if (tdsNeedsTan(await this.entryOf(d.key, d.date))) months.push(d.date.slice(0, 7));
		return months.sort()[0] ?? null;
	}

	/** Keeps a payment's deduction, in the payment's own transaction; refused when no TDS is due on it. */
	async keep(
		worked: TdsWorked,
		day: string,
		source: TdsDeduction['source'],
		by: string | null,
		context: TransactionContext,
	): Promise<TdsDeduction> {
		if (!worked.quote.applies) throw refuse('tds_under_limit');
		const deduction: TdsDeduction = {
			id: `tds_${randomUUID()}`,
			date: day,
			supplierId: worked.supplierId,
			partyName: worked.partyName,
			partyPan: worked.partyPan,
			key: worked.choice.key,
			code: worked.choice.code,
			name: worked.choice.name,
			baseINR: worked.baseINR,
			ratePercent: worked.quote.ratePercent,
			amountINR: worked.amountINR,
			noPan: worked.quote.noPan,
			source,
			challanId: null,
			reversed: false,
			createdAt: new Date().toISOString(),
			createdBy: by,
		};
		await this.store.insertDeduction(deduction, context);
		return deduction;
	}

	/** A payment's TDS, worked out before it is saved and kept in the payment's own transaction. */
	async prepare(
		tds: TdsOnPayment,
		supplierId: string,
		day: string,
	): Promise<{
		amountINR: number;
		keep: (source: TdsDeduction['source'], by: string | null, context: TransactionContext) => Promise<TdsDeduction>;
	}> {
		const worked = await this.work(tds, supplierId, day);
		// MC-01, 194-IB: nothing is deducted before the year's last month or the tenancy's last payment.
		if (worked.quote.deferred) throw refuse('tds_deducted_at_year_end');
		if (!worked.quote.applies) throw refuse('tds_under_limit');
		return {
			amountINR: worked.amountINR,
			keep: (source, by, context) => this.keep(worked, day, source, by, context),
		};
	}

	/** Revision 6, C4: the deduction a payment voucher carries, for its print; none when nothing was deducted. */
	async ofVoucher(voucher: PaymentVoucher): Promise<TdsDeduction | null> {
		if (!voucher.tdsINR) return null;
		// A purchase entry's payment keeps its TDS under the supplier payment; the others under the voucher itself.
		const sources: Record<PaymentVoucher['against']['kind'], [TdsDeduction['source']['type'], string]> = {
			expenseBill: ['expenseBillPayment', voucher.id],
			selfInvoice: ['selfInvoicePayment', voucher.id],
			purchaseEntry: ['supplierPayment', voucher.supplierPaymentId as string],
			// Revision 10, H3: an advance carries no TDS until the CA answers D12.7; kept under the voucher like the rest.
			supplierAdvance: ['expenseBillPayment', voucher.id],
		};
		const [type, id] = sources[voucher.against.kind];
		return this.store.forSource(type, id);
	}

	/** A reversed or cancelled payment takes its deduction with it. */
	async reverse(type: TdsDeduction['source']['type'], id: string, context: TransactionContext): Promise<void> {
		const found = await this.store.forSource(type, id, context);
		if (found && !found.reversed) await this.store.markReversed(found.id, context);
	}

	/** B3: each month and section, due date and challans; salary TDS (392, or 192 before April 2026) as its own section. */
	async payable(): Promise<TdsPayableRow[]> {
		const [deductions, recorded, runs] = await Promise.all([
			this.store.deductions('2000-01-01', '9999-12-31'),
			this.store.challans(),
			this.payroll.list(),
		]);
		// NB-01: a challan that was undone pays nothing.
		const challans = recorded.filter((c) => !c.undone);
		const all = [...deductions, ...salaryTdsDeductions(runs)];
		// Owner lock (12 Dec 2026): each month's due day is the TDS due-date rule in force for that month (every
		// installed entry read, each applying by its own dates to the period it is for).
		const rules = await this.templates.ruleSetEntries(TDS_DUE_RULE_SET);
		const due = new Map<string, string>();
		for (const month of new Set([...all.map((d) => d.date.slice(0, 7)), ...challans.map((c) => c.month)])) {
			const day = tdsDueOn(rules, 'TDS-PAYMENT', month);
			if (!day) throw refuse('tds_due_dates_not_installed');
			due.set(month, day);
		}
		return tdsPayableRows(all, challans, (month) => due.get(month) as string);
	}

	/**
	 * B3: a challan paid: TDS payable against the bank, booked where the stock is kept by default. V-06: no challan
	 * without the company's TAN (a challan quotes it). Audit 2 DT-04: never dated after today. C-12: the month's
	 * deductions it pays are tied to it, for the 26Q.
	 */
	async challan(
		write: TdsChallanWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<TdsChallan> {
		if (write.paidOn > istDay(now)) throw refuse('paid_in_future');
		const [month, recorded] = await Promise.all([
			this.store.deductions(`${write.month}-01`, `${write.month}-31`),
			this.store.challans(),
		]);
		const challans = recorded.filter((c) => !c.undone);
		// V-06: a challan quotes the company's TAN, unless every deduction it pays is under a section paid by PAN (194M,
		// 194-IB, 194-IA on Forms 26QD, 26QC, 26QB), which needs none; salary TDS always does.
		const paying = month.filter((d) => d.code === write.code && !d.reversed);
		let byPan = paying.length > 0;
		for (const d of paying) byPan &&= !tdsNeedsTan(await this.entryOf(d.key, d.date));
		if (!byPan && !(await this.hasTan())) throw refuse('tds_tan_missing');
		if (!isBank(await this.ledger.chart(), write.paidFromLedgerId)) throw refuse('cash_move_needs_bank');
		const locationId = defaultStockLocation(await this.locations.list());
		if (!locationId) throw refuse('books_need_a_location');
		const by = principal?.userId ?? null;
		const id = `tdc_${randomUUID()}`;
		const interestPaise = Math.round((write.interestINR ?? 0) * 100);
		const late = LATE_PAYMENT_LEDGERS.interest;
		const interest = interestPaise
			? { id: await this.ledger.ensureRoleLedger(late.role, late.name, late.group, by), paise: interestPaise }
			: null;
		const challan = await this.tx.withTransaction(async (context) => {
			const voucher = await this.ledger.post(
				{
					kind: 'payment',
					date: write.paidOn,
					narration: `TDS ${write.code} for ${write.month} · challan ${write.cin}`,
					lines: tdsChallanPosting(write.amountINR, { id: write.paidFromLedgerId }, interest).map((line) => ({
						...line,
						locationId,
					})),
					source: { type: 'tdsChallan', id, number: write.cin },
					idempotencyKey: `tdsChallan:${id}`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				},
				context,
				by,
			);
			const made = TdsChallan.parse({
				...write,
				id,
				voucherId: voucher.id,
				createdAt: new Date().toISOString(),
				createdBy: by,
			});
			await this.store.insertChallan(made, context);
			const tie = deductionsToTie(month, [...challans, made], write.month, write.code);
			if (tie.length) await this.store.tieChallan(tie, id, context);
			return made;
		});
		await this.log.append(by, 'tds.challan.record', 'tdsChallan', id, [
			{ field: 'amount', before: null, after: write.amountINR },
		]);
		return challan;
	}

	/**
	 * NB-01 (owner, 23 Dec 2026): a challan recorded wrongly is undone here, never on its voucher's page. In one
	 * transaction its entry is turned round (`reverseByKey`, keyed, so a second run posts nothing), the challan is
	 * marked undone only while nobody has undone it, and the deductions it paid are free for the next challan.
	 * Refused when an accepted bank line is matched to its payment (`undo_bank_matched`), when dated after today, or
	 * before the challan's own day (the reversal's own check).
	 */
	async undoChallan(
		id: string,
		write: DocumentUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<TdsChallan> {
		const challan = (await this.store.challans()).find((c) => c.id === id);
		if (!challan) throw new NotFoundException(accountsRefusal('tds_challan_not_found'));
		if (challan.undone) return challan;
		const on = write.on ?? istDay(now);
		const key = `tdsChallan:${id}`;
		const hold = await this.ledger.undoHold([key], on, istDay(now));
		if (hold) throw refuse(hold);
		const by = principal?.userId ?? null;
		const undone = await this.tx.withTransaction(async (context) => {
			const reversal = await this.ledger.undoByKeys(
				[key],
				{ on, reason: write.reason },
				context,
				by,
				!!principal?.permissions.includes('accounts.lock'),
			);
			return this.store.undoChallan(
				id,
				{ on, reason: write.reason, at: now.toISOString(), by, voucherId: reversal?.id ?? null },
				context,
			);
		});
		// Someone undid it at the same moment: theirs stands, and this call changed nothing.
		if (!undone) return (await this.store.challans()).find((c) => c.id === id) as TdsChallan;
		await this.log.append(by, 'tds.challan.undo', 'tdsChallan', id, [], { reason: write.reason, on });
		return undone;
	}

	/**
	 * B3: a quarter's deductions, for the CA's 26Q: `2026-Q3` is the third return period of the financial year starting
	 * in 2026, its months read from the TDS return rules (RS-TDS-DUE) in force for each (owner lock: no quarters in code).
	 */
	async quarter(quarter: string): Promise<TdsDeduction[]> {
		const [start, index] = quarter.split('-Q').map(Number) as [number, number];
		const months = financialYearMonths(financialYearOf(`${start}-12`));
		const periods = tdsReturnPeriods(await this.templates.ruleSetEntries(TDS_DUE_RULE_SET), months);
		if (!periods) throw refuse('tds_due_dates_not_installed');
		const period = periods[index - 1];
		if (!period) throw refuse('tds_quarter_unknown');
		const rows = await this.store.deductions(`${period.from}-01`, `${period.to}-31`);
		return rows.filter((d) => !d.reversed);
	}

	/** Revision 10, H7: Accounts › TDS › Deducted from us: what customers deducted in the period, and the 26AS tick. */
	receivables(from: string, to: string) {
		return this.store.receivables(from, to);
	}

	/**
	 * H7: a 26AS or AIS file ticks "In 26AS" on the deductions it shows, each once; what it shows that ticks nothing is
	 * listed with why. One edit log entry for the import.
	 */
	async importStatement(
		write: TdsStatementImport,
		by: string | null,
		now = new Date(),
	): Promise<TdsStatementImportResult> {
		const read = readTdsStatement(write.content);
		if (typeof read === 'string') throw refuse(read);
		const days = read.rows.map((row) => row.date).sort();
		const receivables = days.length
			? await this.store.receivables(
					quarterBounds(days[0] as string)[0],
					quarterBounds(days[days.length - 1] as string)[1],
				)
			: [];
		const { ticked, missed } = matchTdsStatement(receivables, read.rows);
		const today = istDay(now);
		for (const tick of ticked) await this.store.markIn26as(tick.receivableId, true, today);
		await this.log.append(by, 'tds.receivable.import', 'tdsReceivable', write.fileName, [], {
			format: read.format,
			rows: read.rows.length,
			ticked: ticked.length,
		});
		const byId = new Map(receivables.map((r) => [r.id, r]));
		return {
			format: read.format,
			rows: read.rows.length,
			ticked: ticked.map(({ receivableId }) => {
				const r = byId.get(receivableId) as TdsReceivable;
				return {
					receivableId,
					partyName: r.partyName,
					section: r.section,
					date: r.date,
					amountINR: r.amountINR,
				};
			}),
			missed: missed.map(({ row, reason }) => ({
				deductor: row.deductor,
				tan: row.tan,
				section: row.section,
				date: row.date,
				taxINR: row.taxINR,
				status: row.status,
				reason,
			})),
		};
	}

	async markIn26as(id: string, in26as: boolean, on: string | null, by: string | null) {
		const marked = await this.store.markIn26as(id, in26as, on).catch((error: Error) => {
			throw new NotFoundException(accountsRefusal(error.message));
		});
		await this.log.append(by, 'tds.receivable.in26as', 'tdsReceivable', id, [], { in26as });
		return marked;
	}
}
