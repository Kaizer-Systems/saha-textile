import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	TdsChallan,
	TdsChallanWrite,
	TdsQuoteQuery,
	type DocumentUndo,
	type PaymentVoucher,
	type RuleEntryRef,
	type TaxRuleEntry,
	type TdsChoice,
	type TdsDeduction,
	type TdsInterestRates,
	type TdsOnPayment,
	type TdsPayableRow,
	type TdsQuarter,
	type TdsQuarterRow,
	type TdsQuote,
	type TdsReceivable,
	type TdsSectionFromUs,
	type TdsReceivableMark,
	type TdsStatementImport,
	type TdsStatementImportResult,
} from '@saha-textile/contracts';
import {
	LATE_PAYMENT_LEDGERS,
	roundMoney,
	TDS_CHALLAN_RULE_SET,
	TDS_DUE_RULE_SET,
	TDS_FORM_SET,
	kindEffects,
	precedingFinancialYear,
	tdsEntriesOf,
	tdsSectionsFromUs,
	turnoverOf,
	type ChoiceFacts,
	addDays,
	challanCinKey,
	challanTies,
	defaultStockLocation,
	incomeTaxYearOf,
	istDay,
	matchTdsStatement,
	monthEnd,
	monthsOfYear,
	onTdsLines,
	panOf,
	partnersPartPaise,
	salaryTdsCode,
	salaryTdsDeductions,
	sameTdsRow,
	tdsChallanPosting,
	tdsChoiceFor,
	tdsChoices,
	tdsCorrectionUntil,
	tdsDueOn,
	tdsFormOn,
	tdsLineName,
	tdsNeedsTan,
	tdsOwedPaise,
	tdsPayableRows,
	tdsQuote,
	tdsReturnPeriod,
	tdsReturnPeriodDays,
	tdsReturnPeriods,
	tdsRowOf,
	tdsRowSections,
	tdsRowsOf,
	type TdsRow,
	readTdsStatement,
	type CompanyRepository,
	beforeGst,
	earlierUntaxed,
	type ExpenseBillRepository,
	type LedgerRepository,
	type LocationRepository,
	type PaymentVoucherRepository,
	type PayrollRunRepository,
	type PurchaseEntryRepository,
	standingSetOffRows,
	type SupplierRepository,
	type TdsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { RuleUseRegistry } from '../accounts-templates/rule-use-registry';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { isBank } from '../cash/cash-books';
import { yearStartMonthOf } from '../common/company-year';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import { deductedFacts, taxPaidFacts } from '../date-rules/records-books';
import {
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TDS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from './accounts-refusal';
import { EditLogService } from './edit-log';
import { LedgerService } from './ledger.service';
import { tdsRuleUseSource } from './tds-rule-uses';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
/** The key of RS-TDS's no-PAN rate entry (206AA): a data key, the rate itself is the entry's. */
const NO_PAN_RATE = 'no_pan_rate'; // law-values:allow a rule set's entry key, not a rate
/** The keys of RS-TDS's two interest entries: data keys, the rates themselves are the entries'. */
const INTEREST_LATE_PAYMENT = 'interest_late_payment';
const INTEREST_LATE_DEDUCTION = 'interest_late_deduction';
/** The TDS sections rule set, and the rule set income tax's year is read from (`income_tax_year_start`). */
const TDS_SECTIONS_SET = 'RS-TDS';
const LAW_YEARS_SET = 'RS-YEARS';
/** Every day there is: the open ends of a read that is not about a period. */
const EVERY_DAY = ['1900-01-01', '9999-12-31'] as const;

/**
 * The first and last days of the TDS return period (a quarter under today's rules) a day falls in, read from the TDS
 * return rules (RS-TDS-DUE) in force for its month, so a statement's deductions are matched against all of their
 * periods'. Null when no rule covers the month: no quarter is assumed here.
 */
export function quarterBounds(day: string, rules: readonly TaxRuleEntry[]): [string, string] | null {
	return tdsReturnPeriodDays(rules, day);
}

/** TDS worked out for a payment, before it is kept. */
export interface TdsWorked {
	choice: TdsChoice;
	quote: Omit<TdsQuote, 'paidThisYearINR' | 'paidThisMonthINR'>;
	/** The RS-TDS entry the section was read from, which the deduction keeps as issued. */
	rule?: RuleEntryRef | null;
	supplierId: string;
	partyName: string;
	partyPan: string;
	baseINR: number;
	amountINR: number;
}

/** R2-14: the TDS a year's sharing took from a firm's partners, as its entry was posted. */
export interface PartnersTdsTaken {
	/** The books year, and the run of its closing entries that posted the sharing. */
	year: string;
	run: number;
	/** The day the interest and remuneration were credited: the year's last. */
	day: string;
	/** The RS-TDS entry it was worked out under; null where none is in force (nothing was taken then). */
	section: Pick<TaxRuleEntry, 'key' | 'code' | 'name' | 'ratePercent'> | null;
	partners: readonly { id: string; name: string; pan: string; baseINR: number; amountINR: number }[];
}

/**
 * A quote for a person who pays without seeing the books: why deducting is or is not required, and for which year,
 * without the company's turnover and the limits it was compared with.
 */
export function quoteWithoutTurnover(quote: TdsQuote): TdsQuote {
	return quote.duty ? { ...quote, duty: { ...quote.duty, turnover: null, limits: [] } } : quote;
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
		@Inject(SUPPLIER_REPOSITORY)
		private readonly suppliers: Pick<SupplierRepository, 'findById' | 'findByPan'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'forSupplier'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<
			AccountsTemplatesService,
			'ruleSetEntries' | 'kind' | 'tdsSectionsOn' | 'installedRuleSet'
		>,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'post' | 'chart' | 'ensureRoleLedger' | 'undoHold' | 'undoByKeys'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** REQUEST-37: salary TDS from the posted payroll runs joins TDS payable. */
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly payroll: Pick<PayrollRunRepository, 'list'>,
		/** V-06 (audit, 12 Dec 2026): the company's TAN, which a challan and the quote's warning read. */
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		/** Where a newer version of the TDS sections finds the deductions that read it; last so older callers work. */
		@Optional()
		@Inject(RuleUseRegistry)
		ruleUses: Pick<RuleUseRegistry, 'register'> | null = null,
		/**
		 * The papers payments were made against, for their value before GST. Not optional to the API: a missing provider
		 * stops the start; a service built by hand without one counts a payment whole.
		 */
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly bills: Pick<ExpenseBillRepository, 'get'> | null = null,
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly entriesBought: Pick<PurchaseEntryRepository, 'findById'> | null = null,
		/** The set-offs of the payees' two accounts: each paid their bills on its own day. */
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'setOffsOf'> | null = null,
		/** The date rules: a challan is paid from its month on, up to today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {
		// The TDS sections' documents are reported to the rule-use registry once, as this copy is built: what a newer
		// version of RS-TDS would change is then listed from the deductions themselves (the release step registers the
		// same source for itself). The registry is each copy's own list of readers and never changes afterwards.
		ruleUses?.register(tdsRuleUseSource(this.store, this.templates));
	}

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
		const noPan = tdsEntriesOf(
			await this.templates.ruleSetEntries(TDS_SECTIONS_SET),
			'higher_rate',
			day,
			scope,
		).find((entry) => entry.key === NO_PAN_RATE);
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
	 * Revision 10, H7: the sections a customer can have deducted under from what it paid us on a day, from the TDS
	 * sections rule set by that day: a receipt of March 2026 names the 1961 Act's, one of April section 393.
	 */
	async sectionsFromUs(day: string): Promise<TdsSectionFromUs[]> {
		return tdsSectionsFromUs(await this.templates.ruleSetEntries(TDS_SECTIONS_SET), day);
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
		const financialYear = keys.length ? precedingFinancialYear(day, yearStartMonthOf(profile)) : null;
		const record = profile && financialYear ? turnoverOf(profile, financialYear) : null;
		return {
			required: duty.liable,
			basis: duty.basis,
			financialYear,
			turnover: record ? { businessINR: record.businessINR, professionINR: record.professionINR } : null,
			limits,
		};
	}

	/**
	 * Income tax's year a day falls in (its first and last day), from the law years rule set installed (RS-YEARS
	 * `income_tax_year_start`, read by the day itself). Refused when no entry is in force: no month is assumed here.
	 */
	private async incomeTaxYear(day: string): Promise<{ label: string; from: string; to: string }> {
		const year = incomeTaxYearOf(await this.templates.ruleSetEntries(LAW_YEARS_SET), day);
		if (!year) throw refuse('income_tax_year_not_installed');
		return year;
	}

	/**
	 * The section each month's salary TDS goes under: the TDS sections rule set's `salary` entry in force for the
	 * month (RS-TDS). Refused when a month has none: the section is never named here.
	 */
	private async salaryCodeOf(): Promise<(month: string) => string> {
		const entries = await this.templates.ruleSetEntries(TDS_SECTIONS_SET);
		return (month) => {
			const code = salaryTdsCode(entries, month);
			if (code === null) throw refuse('tds_salary_section_not_installed');
			return code;
		};
	}

	/**
	 * Whether a challan that stands paid a month's salary TDS (payroll asks before it undoes a posted run). The
	 * section is the rule set's for the month; with none installed the question is refused, never answered "no".
	 */
	async salaryTdsPaid(month: string): Promise<boolean> {
		const challans = (await this.store.challans()).filter((c) => !c.undone && c.month === month);
		if (!challans.length) return false;
		const code = (await this.salaryCodeOf())(month);
		return challans.some((c) => c.code === code);
	}

	/**
	 * The supplier records a payee is paid under: a section's limits are the person's, so every record under their PAN
	 * counts, and one with no PAN counts alone.
	 */
	private async payeeIds(supplierId: string, pan: string): Promise<string[]> {
		const same = pan ? await this.suppliers.findByPan(pan) : [];
		return [...new Set([supplierId, ...same.map((party) => party.id)])];
	}

	/**
	 * The value before GST of what was paid on a paper (TDS included), by a payment voucher or by a set-off: its share of
	 * the paper's taxable value. A self-invoice, an advance: the whole.
	 */
	private async paidBeforeGst(paidINR: number, { kind, id }: { kind: string; id: string }): Promise<number> {
		if (kind === 'expenseBill') return beforeGst(paidINR, (await this.bills?.get(id)) ?? null);
		if (kind !== 'purchaseEntry') return paidINR;
		const entry = await this.entriesBought?.findById(id);
		return beforeGst(
			paidINR,
			entry ? { taxableINR: entry.totals.taxableINR, totalINR: entry.totals.totalINR } : null,
		);
	}

	/**
	 * What was paid to the payee so far this income-tax year, and this month, up to this day, before GST; and how much of
	 * the year carried TDS under the section (its deductions that stand).
	 */
	private async paidSoFar(
		payees: readonly string[],
		day: string,
		from: string,
		section: Pick<TdsChoice, 'name' | 'code'>,
	): Promise<{ year: number; month: number; taxed: number }> {
		const month = day.slice(0, 7);
		const so = { year: 0, month: 0, taxed: 0 };
		const count = (on: string, value: number) => {
			so.year = roundMoney(so.year + value);
			if (on.startsWith(month)) so.month = roundMoney(so.month + value);
		};
		for (const payee of payees)
			for (const voucher of await this.vouchers.forSupplier(payee)) {
				if (voucher.status !== 'paid' || voucher.date < from || voucher.date > day) continue;
				count(
					voucher.date,
					await this.paidBeforeGst(roundMoney(voucher.amountINR + voucher.tdsINR), voucher.against),
				);
			}
		// A bill settled by a set-off is paid on the set-off's day, as if money had moved: it counts to the section's limits.
		for (const { setOff } of standingSetOffRows((await this.accounts?.setOffsOf(payees)) ?? [])) {
			if (!setOff || setOff.on < from || setOff.on > day) continue;
			for (const bill of setOff.bills) count(setOff.on, await this.paidBeforeGst(bill.amountINR, bill));
		}
		for (const deduction of await this.store.deductions(from, day))
			if (
				!deduction.reversed &&
				payees.includes(deduction.supplierId) &&
				deduction.code === section.code &&
				deduction.name === section.name
			)
				so.taxed = roundMoney(so.taxed + deduction.baseINR);
		return so;
	}

	/**
	 * What TDS was worked on already, by the paper it was for: the deductions of the payments and set-offs that stand,
	 * never the amounts paid. A set-off deducts once for all the bills it settled, so each bill has its share, by what
	 * was settled of it before GST.
	 */
	async workedOn(supplierId: string): Promise<ReadonlyMap<string, number>> {
		const worked = new Map<string, number>();
		const add = (paperId: string, baseINR: number) =>
			worked.set(paperId, roundMoney((worked.get(paperId) ?? 0) + baseINR));
		for (const voucher of await this.vouchers.forSupplier(supplierId)) {
			const kept = voucher.status === 'paid' ? await this.ofVoucher(voucher) : null;
			if (kept) add(voucher.against.id, kept.baseINR);
		}
		for (const { documentId, setOff } of standingSetOffRows((await this.accounts?.setOffsOf([supplierId])) ?? [])) {
			const kept = setOff?.tdsINR ? await this.store.forSource('businessSetOff', documentId) : null;
			if (!setOff || !kept) continue;
			const settled: { id: string; value: number }[] = [];
			for (const bill of setOff.bills)
				settled.push({ id: bill.id, value: await this.paidBeforeGst(bill.amountINR, bill) });
			const all = settled.reduce((sum, { value }) => sum + value, 0);
			for (const { id, value } of settled) add(id, roundMoney((kept.baseINR * value) / all));
		}
		return worked;
	}

	/** B2: whether TDS applies to a payment, at what rate, and the TDS. */
	async work(
		tds: TdsOnPayment,
		supplierId: string,
		day: string,
	): Promise<TdsWorked & { paid: { year: number; month: number; taxed: number } }> {
		const sections = await this.sections(day);
		const choice = tdsChoiceFor(
			sections.map((section) => section.entry),
			tds.key,
			await this.facts(day, sections),
		);
		if (!choice) throw refuse('tds_section_unknown');
		const rule = sections.find((section) => section.entry.key === tds.key)?.ref ?? null;
		const supplier = await this.suppliers.findById(supplierId);
		if (!supplier) throw refuse('tds_supplier_unknown');
		// The sections in RS-TDS are for payees resident in India: a payment abroad falls under none of them.
		if (supplier.abroad) throw refuse('tds_supplier_abroad');
		const pan = panOf(supplier);
		// Owner lock: a payee without a PAN pays the rate the rules give (206AA); with no such rule installed, none is guessed.
		if (!pan && choice.noPanRatePercent == null) throw refuse('tds_no_pan_rate_not_installed');
		const year = await this.incomeTaxYear(day);
		const paid = await this.paidSoFar(await this.payeeIds(supplierId, pan), day, year.from, choice);
		// MC-01, 194-IB: deducted once, in the income-tax year's last month or with the tenancy's last payment.
		const yearEnd = year.to.slice(0, 7) === day.slice(0, 7);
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
			rule,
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
		const workedOnPaperINR = query.paperId ? (await this.workedOn(query.supplierId)).get(query.paperId) : 0;
		const earlier = earlierUntaxed(worked.choice, worked.quote, {
			baseINR: query.baseINR,
			paidThisYearINR: worked.paid.year,
			taxedThisYearINR: worked.paid.taxed,
		});
		return {
			...worked.quote,
			...(earlier ? { earlierUntaxed: earlier } : {}),
			...(workedOnPaperINR ? { workedOnPaperINR } : {}),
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
		const [deductions, runs] = await Promise.all([this.store.deductions(...EVERY_DAY), this.payroll.list()]);
		// Only the months are read here, so a month with no salary section installed still counts.
		const months: string[] = salaryTdsDeductions(runs, () => '').map((d) => d.date.slice(0, 7));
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
			...(worked.quote.taxedINR === worked.baseINR ? {} : { taxedINR: worked.quote.taxedINR }),
			ratePercent: worked.quote.ratePercent,
			amountINR: worked.amountINR,
			noPan: worked.quote.noPan,
			source,
			challanId: null,
			reversed: false,
			// Kept as issued on purpose: the rule set's version and entry the section was read from on the day; a
			// later version never changes it, and `tdsRuleUseSource` lists what one would change from here.
			...(worked.rule ? { rule: worked.rule } : {}),
			createdAt: new Date().toISOString(),
			createdBy: by,
		};
		await this.store.insertDeduction(deduction, context);
		// C-12: a challan of the month with money left (a deduction it paid was reversed) pays this one.
		await this.tieMonth(day.slice(0, 7), deduction.code, context);
		return deduction;
	}

	/**
	 * Audit C-12: works out again which challan pays each deduction of a month and section, line by line and payees apart
	 * (core `challanTies`), in the transaction of whatever changed them: a challan recorded or undone, a deduction kept or reversed. A deduction's
	 * `challanId` is a copy that follows its challans and the month's deductions here, in that same transaction. Answers
	 * with the month as it was read, claimed (`claimMonth`), so a caller can check what is owed on the same figures.
	 */
	private async tieMonth(month: string, code: string, context: TransactionContext) {
		const read = await this.store.claimMonth(month, code, context);
		const deductions = onTdsLines(await this.challanLines(), read.deductions);
		const byChallan = new Map<string, string[]>();
		for (const tie of challanTies(deductions, read.challans, month, code))
			byChallan.set(tie.challanId, [...(byChallan.get(tie.challanId) ?? []), tie.deductionId]);
		for (const [challanId, ids] of byChallan) await this.store.tieChallan(ids, challanId, context);
		return { deductions, challans: read.challans };
	}

	/**
	 * The lines of each TDS section a challan pays and the return quotes, and whose TDS goes on a challan apart
	 * (RS-TDS-CHALLANS, dated rule data): each deduction reads the entry in force on its own day.
	 */
	private challanLines(): Promise<TaxRuleEntry[]> {
		return this.templates.ruleSetEntries(TDS_CHALLAN_RULE_SET);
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
			// Never deducted: the bill was entered in the earlier books, and TDS falls due by then at the latest.
			openingBill: ['expenseBillPayment', voucher.id],
		};
		const [type, id] = sources[voucher.against.kind];
		return this.store.forSource(type, id);
	}

	/**
	 * A reversed or cancelled payment takes its deduction with it, in the same transaction, with when, by whom and why:
	 * a quarter already filed then lists it for the correction statement.
	 */
	async reverse(
		type: TdsDeduction['source']['type'],
		id: string,
		undone: NonNullable<TdsDeduction['undone']>,
		context: TransactionContext,
	): Promise<void> {
		const found = await this.store.forSource(type, id, context);
		if (!found || found.reversed) return;
		await this.store.markReversed(found.id, undone, context);
		// C-12: what its challan held for it now pays the month's next deduction of the section.
		await this.tieMonth(found.date.slice(0, 7), found.code, context);
	}

	/**
	 * R2-14: a firm's TDS on what its partners were credited, one deduction for each partner, kept in the step that
	 * posts the year's sharing: it then has its due day, its challan and its line in the quarter's return, as a
	 * supplier's has. Posted again, a deduction that reads as it did is left as it stands, with its challan (a quarter
	 * already filed needs no correction for it); any other of the year is marked undone and the new one kept.
	 *
	 * The name and PAN are kept as issued, as a supplier's are. A partner who left is known here by an earlier deed only,
	 * which holds no PAN: the line stands without one, for the person filing to fill in.
	 */
	async keepForPartners(
		taken: PartnersTdsTaken,
		undone: { reason: string; at: string; by: string | null },
		context: TransactionContext,
	): Promise<void> {
		const standing = (await this.store.deductions(taken.day, taken.day, context)).filter(
			(d) => d.source.type === 'partnerShare' && !d.reversed,
		);
		const { section } = taken;
		const rule = section
			? (await this.sections(taken.day)).find(
					({ entry }) => entry.key === section.key && entry.code === section.code,
				)?.ref
			: null;
		const wanted = section
			? taken.partners.map((partner) => ({
					supplierId: partner.id,
					partyName: partner.name,
					partyPan: partner.pan,
					key: section.key,
					code: section.code,
					name: section.name,
					baseINR: partner.baseINR,
					ratePercent: section.ratePercent,
					amountINR: partner.amountINR,
				}))
			: [];
		const said = (d: (typeof wanted)[number]) =>
			JSON.stringify([
				d.supplierId,
				d.partyName,
				d.partyPan,
				d.key,
				d.code,
				d.baseINR,
				d.ratePercent,
				d.amountINR,
			]);
		const before = new Set(standing.map(said));
		const now = new Set(wanted.map(said));
		const changed = new Set<string>();
		for (const old of standing.filter((d) => !now.has(said(d)))) {
			await this.store.markReversed(old.id, undone, context);
			changed.add(old.code);
		}
		for (const fresh of wanted.filter((d) => !before.has(said(d)))) {
			await this.store.insertDeduction(
				{
					...fresh,
					id: `tds_${randomUUID()}`,
					date: taken.day,
					noPan: false,
					source: {
						type: 'partnerShare',
						id: `${taken.year}:${taken.run}:${fresh.supplierId}`,
						number: taken.year,
					},
					challanId: null,
					reversed: false,
					// Kept as issued on purpose, as a payment's is.
					...(rule ? { rule } : {}),
					createdAt: undone.at,
					createdBy: undone.by,
				},
				context,
			);
			changed.add(fresh.code);
		}
		// C-12: what a challan held for one undone pays the month's next, in the same step.
		for (const code of changed) await this.tieMonth(taken.day.slice(0, 7), code, context);
	}

	/**
	 * B3: each month and section, line by line and company payees apart where the law asks for it, with its due date
	 * and challans; salary TDS as its own section, the one the TDS sections rule set names for each month (RS-TDS
	 * `salary`).
	 */
	async payable(): Promise<TdsPayableRow[]> {
		const [deductions, recorded, runs, salaryCode, lines, sections, rules] = await Promise.all([
			this.store.deductions(...EVERY_DAY),
			this.store.challans(),
			this.payroll.list(),
			this.salaryCodeOf(),
			this.challanLines(),
			this.templates.ruleSetEntries(TDS_SECTIONS_SET),
			this.templates.ruleSetEntries(TDS_DUE_RULE_SET),
		]);
		// NB-01: a challan that was undone pays nothing.
		const challans = recorded.filter((c) => !c.undone);
		const all = [...onTdsLines(lines, deductions), ...onTdsLines(lines, salaryTdsDeductions(runs, salaryCode))];
		return tdsPayableRows(
			all,
			challans,
			// Owner lock (12 Dec 2026): each row's due day is the TDS due-date rule in force for its month (every installed
			// entry read, each applying by its own dates to the period it is for), a section's own day first.
			(row) => {
				const day = tdsDueOn(rules, 'TDS-PAYMENT', row.month, tdsRowSections(row, sections, lines));
				if (!day) throw refuse('tds_due_dates_not_installed');
				return day;
			},
			(month, line) => tdsLineName(lines, month, line) as string,
		);
	}

	/**
	 * The answer to a challan sent again (a second click, a retry, a second copy of the API): the one that stands for
	 * its row of TDS payable and CIN when it says the same, and a refusal when it says something else (another amount,
	 * day, bank or interest): that one is undone first, never recorded over.
	 */
	private sameChallan(standing: TdsChallan, write: TdsChallanWrite): TdsChallan {
		const paise = (inr: number | undefined) => Math.round((inr ?? 0) * 100);
		const same =
			paise(standing.amountINR) === paise(write.amountINR) &&
			paise(standing.interestINR) === paise(write.interestINR) &&
			standing.paidOn === write.paidOn &&
			standing.paidFromLedgerId === write.paidFromLedgerId;
		if (!same) throw new ConflictException(accountsRefusal('tds_challan_already_recorded'));
		return standing;
	}

	/**
	 * The challan that stands (not undone) for a row of TDS payable and a CIN, by the key it is compared with. One
	 * recorded for the section as a whole, before lines were kept, stands for each of its lines.
	 */
	private async standingChallan(row: TdsRow, cin: string): Promise<TdsChallan | null> {
		const cinKey = challanCinKey(cin);
		return (
			(await this.store.challans()).find(
				(c) =>
					!c.undone &&
					c.month === row.month &&
					c.code === row.code &&
					challanCinKey(c.cin) === cinKey &&
					(!c.line || (c.line === row.line && (c.payee ?? null) === row.payee)),
			) ?? null
		);
	}

	/**
	 * B3: a challan paid: TDS payable against the bank, booked where the stock is kept by default. V-06: no challan
	 * without the company's TAN (a challan quotes it). Audit 2 DT-04: never dated after today. C-12: the month's
	 * deductions it pays are tied to it, for the 26Q.
	 *
	 * It pays one row of TDS payable: a line of the section and a class of payee (rent apart from a contractor, company
	 * payees apart from others), so the 26Q names it for the deductions it paid and for no other. A bank challan paying
	 * several lines is recorded once for each, with the same CIN. A call that names no line is taken when the month and
	 * section have one row only, and refused otherwise (`tds_challan_line_needed`).
	 *
	 * Once only: a challan stands once for its row and CIN (`once-per.ts`; the CIN compared as core `challanCinKey`
	 * reads it). The same challan sent again answers with the one recorded and posts nothing; two sent at the same
	 * moment end with one, because the second's insert is refused by the key and its entry leaves with its transaction.
	 * Never for more than its row still owes (`tds_challan_over_due`).
	 */
	async challan(
		write: TdsChallanWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<TdsChallan> {
		await checkDay(this.dates, 'tdsChallan.month', write.month, principal, { now });
		const stamp = await checkDay(this.dates, 'tdsChallan.paidOn', write.paidOn, principal, {
			record: taxPaidFacts(write.month),
			now,
		});
		const [deducted, recorded, runs, salaryCode, lines] = await Promise.all([
			this.store.deductions(`${write.month}-01`, `${write.month}-31`),
			this.store.challans(),
			this.payroll.list(),
			this.salaryCodeOf(),
			this.challanLines(),
		]);
		const month = onTdsLines(lines, deducted);
		// The month's salary TDS stands on its own section, beside the payments' deductions.
		const salary = onTdsLines(
			lines,
			salaryTdsDeductions(
				runs.filter((run) => run.month === write.month),
				salaryCode,
			),
		);
		const row = this.rowPaid(write, tdsRowsOf([...month, ...salary], write.month, write.code));
		const standing = await this.standingChallan(row, write.cin);
		if (standing) return this.sameChallan(standing, write);
		const challans = recorded.filter((c) => !c.undone);
		// What the row still owes: its deductions less the challans that stand.
		const owedPaise = tdsOwedPaise([...month, ...salary], challans, row);
		const overDue = (owed: number) =>
			new BadRequestException(accountsRefusal('tds_challan_over_due', { owedINR: Math.max(0, owed) / 100 }));
		if (Math.round(write.amountINR * 100) > owedPaise) throw overDue(owedPaise);
		// V-06: a challan quotes the company's TAN, unless every deduction it pays is under a section paid by PAN (194M,
		// 194-IB, 194-IA on Forms 26QD, 26QC, 26QB), which needs none; salary TDS always does.
		const paying = month.filter((d) => !d.reversed && sameTdsRow(tdsRowOf(d), row));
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
		const record = () =>
			this.tx.withTransaction(async (context) => {
				// R2-14: the partners' TDS stands on a ledger of its own, so how much of this pays it is read here.
				const seen = await this.store.claimMonth(write.month, write.code, context);
				const partnersPaise = partnersPartPaise(
					onTdsLines(lines, seen.deductions),
					seen.challans,
					row,
					Math.round(write.amountINR * 100),
				);
				const voucher = await this.ledger.post(
					{
						kind: 'payment',
						date: write.paidOn,
						narration: `TDS ${write.code}${row.line ? ` (${row.line})` : ''} for ${write.month} · challan ${write.cin}`,
						lines: tdsChallanPosting(
							write.amountINR,
							{ id: write.paidFromLedgerId },
							interest,
							partnersPaise,
						).map((line) => ({ ...line, locationId })),
						source: { type: 'tdsChallan', id, number: write.cin },
						idempotencyKey: `tdsChallan:${id}`,
						stamp,
						mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
						...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
					},
					context,
					by,
				);
				const made = TdsChallan.parse({
					...write,
					id,
					// The row it was recorded for, kept as recorded on purpose: a later change of the rule data never
					// moves a challan the bank has; one recorded wrongly is undone and recorded again.
					line: row.line,
					payee: row.payee,
					// The CIN as it is compared, written here once with the challan and never changed after (the
					// challan's CIN is not edited: a wrong one is undone and recorded again).
					cinKey: challanCinKey(write.cin),
					voucherId: voucher.id,
					createdAt: new Date().toISOString(),
					createdBy: by,
				});
				// The once-only key refuses a second challan for the row and CIN; the entry above leaves
				// with this transaction then.
				await this.store.insertChallan(made, context);
				// Checked again on what the transaction itself reads: another challan or a reversal may have come first.
				const now = await this.tieMonth(write.month, write.code, context);
				const left = tdsOwedPaise([...now.deductions, ...salary], now.challans, row);
				if (left < 0) throw overDue(left + Math.round(write.amountINR * 100));
				await this.log.append(
					by,
					'tds.challan.record',
					'tdsChallan',
					id,
					[{ field: 'amount', before: null, after: write.amountINR }],
					{},
					context,
				);
				return made;
			});
		try {
			return await record();
		} catch (error) {
			if (!(error instanceof Error) || error.message !== 'tds_challan_already_recorded') throw error;
			// Another click or copy recorded it at the same moment: theirs stands, and this call recorded nothing.
			const theirs = await this.standingChallan(row, write.cin);
			if (!theirs) throw new ConflictException(accountsRefusal('tds_challan_already_recorded'));
			return this.sameChallan(theirs, write);
		}
	}

	/**
	 * The row of TDS payable a challan pays: among those its month and section have, the only one it can be for by the
	 * line and payees it names. Refused when it names too little to tell two apart.
	 */
	private rowPaid(write: TdsChallanWrite, rows: readonly TdsRow[]): TdsRow {
		const meant = rows.filter(
			(row) =>
				(write.line === undefined || write.line === row.line) &&
				(write.payee === undefined || write.payee === row.payee),
		);
		if (meant.length > 1) throw refuse('tds_challan_line_needed');
		const { month, code, line = null, payee = null } = write;
		return meant[0] ?? { month, code, line, payee };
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
			const freed = await this.store.undoChallan(
				id,
				{ on, reason: write.reason, at: now.toISOString(), by, voucherId: reversal?.id ?? null },
				context,
			);
			// C-12: the deductions it paid are free; another challan of the month with money left pays them.
			if (freed) {
				await this.tieMonth(freed.month, freed.code, context);
				await this.log.append(
					by,
					'tds.challan.undo',
					'tdsChallan',
					id,
					[],
					{ reason: write.reason, on },
					context,
				);
			}
			return freed;
		});
		// Someone undid it at the same moment: theirs stands, and this call changed nothing.
		return undone ?? ((await this.store.challans()).find((c) => c.id === id) as TdsChallan);
	}

	/**
	 * B3: a quarter's deductions, for the CA's 26Q: `2026-Q3` is the third return period of the income-tax year starting
	 * in 2026 (RS-YEARS), its months read from the TDS return rules (RS-TDS-DUE) in force for each (owner lock: no
	 * quarters and no year in code).
	 */
	async quarter(quarter: string): Promise<TdsQuarterRow[]> {
		const { from, to } = await this.quarterNamed(quarter);
		const [rows, challans, lines] = await Promise.all([
			this.store.deductions(from, to),
			this.store.challans(),
			this.challanLines(),
		]);
		const byId = new Map(challans.map((c) => [c.id, c]));
		return onTdsLines(
			lines,
			rows.filter((d) => !d.reversed),
		).map(({ payee: _payee, ...d }) => {
			const challan = d.challanId ? byId.get(d.challanId) : undefined;
			return { ...d, challan: challan ? { cin: challan.cin, paidOn: challan.paidOn } : null };
		});
	}

	/** The first and last day of a return period named as the 26Q takes it (`2026-Q3`); refused when there is none. */
	async quarterNamed(quarter: string): Promise<{ from: string; to: string }> {
		const [start, index] = quarter.split('-Q').map(Number) as [number, number];
		// The income-tax year that starts in a calendar year holds that year's last day, whatever month it starts in.
		const year = await this.incomeTaxYear(`${start}-12-31`);
		const periods = tdsReturnPeriods(await this.templates.ruleSetEntries(TDS_DUE_RULE_SET), monthsOfYear(year));
		if (!periods) throw refuse('tds_due_dates_not_installed');
		const period = periods[index - 1];
		if (!period) throw refuse('tds_quarter_unknown');
		return { from: `${period.from}-01`, to: monthEnd(period.to) };
	}

	/**
	 * The return periods the TDS page offers: those of the income-tax year today falls in and of the year before it,
	 * newest first, each named as the 26Q working takes it (`2026-Q3`) with its first and last day. The year is the law
	 * years rule set's and the periods the TDS return rules', so the screen keeps no quarter of its own; what the period's
	 * return is called is the statements' names' (RS-TDS-FORMS). An older quarter
	 * whose return was marked filed is offered too, with the days it was filed for, while a correction of it is taken.
	 */
	async quarters(now = new Date()): Promise<TdsQuarter[]> {
		const today = istDay(now);
		const rules = await this.templates.ruleSetEntries(TDS_DUE_RULE_SET);
		const forms = await this.templates.ruleSetEntries(TDS_FORM_SET);
		const called = (day: string) => tdsFormOn(forms, '26Q', day)?.code ?? null;
		const thisYear = await this.incomeTaxYear(today);
		const out: TdsQuarter[] = [];
		for (const year of [thisYear, await this.incomeTaxYear(addDays(thisYear.from, -1))]) {
			const periods = tdsReturnPeriods(rules, monthsOfYear(year));
			if (!periods) throw refuse('tds_due_dates_not_installed');
			const named = periods.map((period, index) => {
				const [from, to] = tdsReturnPeriodDays(rules, `${period.to}-01`) as [string, string];
				return {
					quarter: `${year.from.slice(0, 4)}-Q${index + 1}`,
					from,
					to,
					current: from <= today && today <= to,
					form: called(to),
				};
			});
			out.push(...named.reverse());
		}
		const oldest = (out.at(-1) as TdsQuarter).from;
		const lawYears = await this.templates.ruleSetEntries(LAW_YEARS_SET);
		for (const { quarter, from, to } of await this.store.filings())
			if (to < oldest && (tdsCorrectionUntil(lawYears, rules, to) ?? '') >= today)
				out.push({ quarter, from, to, current: false, form: called(to) });
		return out;
	}

	/**
	 * The interest rates on TDS deducted or paid late in force on a day, from the TDS sections rule set (RS-TDS's
	 * `interest` entries): what the challan pop-up shows beside the interest typed. Null where no entry is in force.
	 */
	async interestRates(day: string): Promise<TdsInterestRates> {
		const entries = (await this.templates.ruleSetEntries(TDS_SECTIONS_SET, day)).filter(
			(entry) => entry.tds?.effect === 'interest',
		);
		const rate = (key: string) => entries.find((entry) => entry.key === key)?.ratePercent ?? null;
		return {
			day,
			latePaymentPercent: rate(INTEREST_LATE_PAYMENT),
			lateDeductionPercent: rate(INTEREST_LATE_DEDUCTION),
		};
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
		const rows = read.rows.length + read.unread.length;
		const days = read.rows.map((row) => row.date).sort();
		// The return periods (quarters under today's rules) the file's days fall in, from the TDS return rules.
		const rules = await this.templates.ruleSetEntries(TDS_DUE_RULE_SET);
		const first = days.length ? quarterBounds(days[0] as string, rules) : null;
		const last = days.length ? quarterBounds(days[days.length - 1] as string, rules) : null;
		if (days.length && (!first || !last)) throw refuse('tds_due_dates_not_installed');
		const receivables = first && last ? await this.store.receivables(first[0], last[1]) : [];
		const { ticked, missed } = matchTdsStatement(
			receivables,
			read.rows,
			(day) => tdsReturnPeriod(rules, day.slice(0, 7))?.to ?? null,
		);
		const today = istDay(now);
		const said = { format: read.format, rows, ticked: ticked.length };
		// Every tick of the file and its one line, or none of them: a file half ticked would show no import at all.
		await this.tx.withTransaction(async (context) => {
			for (const tick of ticked) await this.store.markIn26as(tick.receivableId, true, today, context);
			await this.log.append(by, 'tds.receivable.import', 'tdsReceivable', write.fileName, [], said, context);
		});
		const byId = new Map(receivables.map((r) => [r.id, r]));
		return {
			format: read.format,
			rows,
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
			missed: [
				...missed.map(({ row, reason }) => ({
					deductor: row.deductor,
					tan: row.tan,
					section: row.section,
					date: row.date,
					taxINR: row.taxINR,
					status: row.status,
					reason,
				})),
				...read.unread.map((line) => ({ ...line, reason: 'unreadable' as const })),
			],
		};
	}

	/** Ticks (or unticks) a deduction as seen in our 26AS, on a day from the deduction's own up to today. */
	async markIn26as(
		id: string,
		{ in26as, on }: TdsReceivableMark,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	) {
		const row = await this.store.receivable(id);
		if (!row) throw new NotFoundException(accountsRefusal('tds_receivable_unknown'));
		const stamp =
			in26as && on
				? await checkDay(this.dates, 'tdsReceivable.in26asOn', on, principal, {
						record: deductedFacts(row),
						saved: row.in26asOn,
						path: 'on',
						now,
					})
				: null;
		return this.tx.withTransaction(async (context) => {
			const marked = await this.store.markIn26as(id, in26as, on, context);
			await this.log.append(
				principal?.userId ?? null,
				'tds.receivable.in26as',
				'tdsReceivable',
				id,
				[],
				stamped({ in26as }, stamp),
				context,
			);
			return marked;
		});
	}
}
