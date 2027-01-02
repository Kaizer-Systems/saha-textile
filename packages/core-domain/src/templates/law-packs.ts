import type {
	BusinessKind,
	DeductorClass,
	RuleTestDate,
	TaxRuleEntry,
	TaxRuleSetContent,
	TdsTerms,
} from '@saha-textile/contracts';

import { REGISTRATION_LIMITS_V3 } from '../company/registration-limits';
import { dayAfter } from '../days/days';
import { LIMITS_V2 } from './starter-packs';

/**
 * Law values as dated rule data (owner lock 12 Dec 2026: "no hard coding … a law change must be a data change"; F-01:
 * rules for the same thing co-exist with different boundary dates). Each entry carries the dates the law was in force
 * and its source, and every one waits for the CA's review. A key appears once per period: the same key may repeat with
 * dates that never overlap (F-01), so a past year still open keeps its own figures.
 */

const CA = 'to be confirmed by the CA.';
const ACT_1961_END = '2026-03-31';
const ACT_2025_FROM = '2026-04-01';
const ACT_2025 = `Income-tax Act 2025, s.393 table (the 1961 section's successor); ${CA}`;

/** An entry with every field at its empty value, so each list writes only what it holds. */
const entry = (over: Partial<TaxRuleEntry> & Pick<TaxRuleEntry, 'key' | 'name' | 'from' | 'source'>): TaxRuleEntry => ({
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	to: null,
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due: null,
	days: null,
	window: null,
	tds: null,
	field: null,
	hsnRate: null,
	...over,
});

/* ---------------------------------------------------------------------------------------------- */
/* RS-TDS v2 (MC-01): every section with its deductor classes and test, both Acts                    */
/* ---------------------------------------------------------------------------------------------- */

const FIRMS_AND_COMPANIES: DeductorClass[] = ['firm', 'company'];
const INDIVIDUALS: DeductorClass[] = ['individual_huf'];
const TURNOVER_TEST: TdsTerms['test'] = {
	test: 'prev_year_turnover_above',
	limits: ['tds_deductor_turnover_business', 'tds_deductor_turnover_profession'],
};

const terms = (over: Partial<TdsTerms> = {}): TdsTerms => ({
	effect: 'deduct',
	deductors: null,
	test: { test: 'always' },
	onExcess: false,
	noPanRatePercent: null,
	form: '26Q',
	tanNeeded: true,
	deductAt: 'payment_or_credit',
	...over,
});

/** One period of a section: its code, rate, limit and source. */
interface Period {
	from: string;
	to: string | null;
	code: string;
	ratePercent: number;
	limitINR: number;
	limitPer: TaxRuleEntry['limitPer'];
	source: string;
}

/** TDS is tested on the earlier of credit or payment; a collection (Form 27EQ) on receipt (second pass, F-01). */
const tdsEntry = (key: string, name: string, period: Period, tds: TdsTerms): TaxRuleEntry =>
	entry({ key, name, ...period, tds, testedOn: tds.form === '27EQ' ? 'receipt' : 'credit_or_payment' });

/**
 * A section firms, LLPs and companies deduct under always, and an individual or HUF only after the preceding year's
 * turnover crossed ₹1 crore (business) or ₹50 lakh (profession) — s.194A, 194C, 194H, 194-I, 194J (Finance Act 2020).
 */
const byTurnover = (key: string, name: string, periods: readonly Period[]): TaxRuleEntry[] =>
	periods.flatMap((period) => [
		tdsEntry(key, name, period, terms({ deductors: FIRMS_AND_COMPANIES })),
		tdsEntry(key, name, period, terms({ deductors: INDIVIDUALS, test: TURNOVER_TEST })),
	]);

const act1961 = (section: string, extra: string) => `Income-tax Act 1961 s.${section}${extra}; ${CA}`;
const TURNOVER_NOTE =
	'; an individual or HUF deducts only above the preceding year’s turnover limits (Finance Act 2020)';

/** A section's 1961 periods and its 2025 Act period from 1 April 2026 (same rate and limit as the last 1961 period). */
const periods = (
	section: string,
	from: string,
	steps: readonly { to: string | null; ratePercent: number; limitINR: number; limitPer: TaxRuleEntry['limitPer'] }[],
	extra = TURNOVER_NOTE,
): Period[] => {
	const out: Period[] = [];
	let start = from;
	for (const step of steps) {
		const to = step.to ?? ACT_1961_END;
		out.push({ ...step, from: start, to, code: section, source: act1961(section, extra) });
		start = dayAfter(to);
	}
	const last = steps.at(-1) as (typeof steps)[number];
	out.push({ ...last, from: ACT_2025_FROM, to: null, code: '393', source: ACT_2025 });
	return out;
};

const FROM = '2021-04-01';
const LIMITS_RAISED = '2025-03-31';
const RATES_CUT = '2024-09-30';

const contractor = (limitINR: number, limitPer: TaxRuleEntry['limitPer'], ratePercent: number) =>
	periods('194C', FROM, [{ to: null, ratePercent, limitINR, limitPer }]);
const fees = (ratePercent: number) =>
	periods('194J', FROM, [
		{ to: LIMITS_RAISED, ratePercent, limitINR: 30_000, limitPer: 'year' },
		{ to: null, ratePercent, limitINR: 50_000, limitPer: 'year' },
	]);
const rent = (ratePercent: number) =>
	periods('194-I', FROM, [
		{ to: LIMITS_RAISED, ratePercent, limitINR: 240_000, limitPer: 'year' },
		{ to: null, ratePercent, limitINR: 50_000, limitPer: 'month' },
	]);

const CONTRACT_AND_FEES = [
	'contractor_individual_payment',
	'contractor_individual_year',
	'contractor_other_payment',
	'contractor_other_year',
	'professional_fees',
	'technical_fees',
	'commission',
];

/** RS-TDS v2: v1's sections with deductor tests, the years since 2021-22, 194A, 194-I on plant, 194M, 194-IB and the ended rules. */
export const TDS_SECTIONS_V2: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'tds',
	entries: [
		// Two limits on one section are two entries (AT5-D2); each also twice, for firms and companies and for individuals.
		...byTurnover(
			'contractor_individual_payment',
			'Contractor, individual or HUF',
			contractor(30_000, 'payment', 1),
		),
		...byTurnover('contractor_individual_year', 'Contractor, individual or HUF', contractor(100_000, 'year', 1)),
		...byTurnover('contractor_other_payment', 'Contractor, others', contractor(30_000, 'payment', 2)),
		...byTurnover('contractor_other_year', 'Contractor, others', contractor(100_000, 'year', 2)),
		...byTurnover('professional_fees', 'Fees for professional services', fees(10)),
		...byTurnover('technical_fees', 'Fees for technical services', fees(2)),
		...byTurnover('rent_building', 'Rent of land, a building or furniture', rent(10)),
		...byTurnover('rent_plant', 'Rent of plant, machinery or equipment', rent(2)),
		...byTurnover(
			'commission',
			'Commission or brokerage',
			periods('194H', FROM, [
				{ to: RATES_CUT, ratePercent: 5, limitINR: 15_000, limitPer: 'year' },
				{ to: LIMITS_RAISED, ratePercent: 2, limitINR: 15_000, limitPer: 'year' },
				{ to: null, ratePercent: 2, limitINR: 20_000, limitPer: 'year' },
			]),
		),
		...byTurnover(
			'interest_other',
			'Interest other than on securities',
			periods('194A', FROM, [
				{ to: LIMITS_RAISED, ratePercent: 10, limitINR: 5_000, limitPer: 'year' },
				{ to: null, ratePercent: 10, limitINR: 10_000, limitPer: 'year' },
			]),
		),
		...periods(
			'194T',
			'2025-04-01',
			[{ to: null, ratePercent: 10, limitINR: 20_000, limitPer: 'year' }],
			' (from 1 April 2025)',
		).map((period) =>
			tdsEntry(
				'partner_payments',
				'Salary, interest and commission to partners',
				period,
				terms({ deductors: ['firm'] }),
			),
		),
		...periods(
			'194Q',
			'2021-07-01',
			[{ to: null, ratePercent: 0.1, limitINR: 5_000_000, limitPer: 'year' }],
			' (buyer above the preceding year’s turnover limit, from 1 July 2021)',
		).map((period) =>
			tdsEntry(
				'purchase_of_goods',
				'Purchase of goods (buyer above ₹10 crore turnover)',
				period,
				terms({
					test: { test: 'prev_year_turnover_above', limits: ['tds_194q_buyer_turnover'] },
					onExcess: true,
					noPanRatePercent: 5,
				}),
			),
		),
		...periods(
			'194M',
			FROM,
			[
				{ to: RATES_CUT, ratePercent: 5, limitINR: 5_000_000, limitPer: 'year' },
				{ to: null, ratePercent: 2, limitINR: 5_000_000, limitPer: 'year' },
			],
			' (an individual or HUF not liable under 194C, 194H or 194J; Form 26QD by PAN, no TAN)',
		).map((period) =>
			tdsEntry(
				'contract_fees_commission_by_individual',
				'Contract work, fees or commission paid by an individual not liable under 194C, 194H or 194J',
				period,
				terms({
					deductors: INDIVIDUALS,
					test: { test: 'not_liable_under', keys: CONTRACT_AND_FEES },
					form: '26QD',
					tanNeeded: false,
				}),
			),
		),
		...periods(
			'194-IB',
			FROM,
			[
				{ to: RATES_CUT, ratePercent: 5, limitINR: 50_000, limitPer: 'month' },
				{ to: null, ratePercent: 2, limitINR: 50_000, limitPer: 'month' },
			],
			' (an individual or HUF not liable under 194-I; deducted in the year’s last month or when the tenancy ends; Form 26QC by PAN, no TAN)',
		).map((period) =>
			tdsEntry(
				'rent_by_individual',
				'Rent paid by an individual not liable under 194-I',
				period,
				terms({
					deductors: INDIVIDUALS,
					test: { test: 'not_liable_under', keys: ['rent_building', 'rent_plant'] },
					form: '26QC',
					tanNeeded: false,
					deductAt: 'year_or_tenancy_end',
				}),
			),
		),
		...periods(
			'194-IA',
			FROM,
			[{ to: null, ratePercent: 1, limitINR: 5_000_000, limitPer: 'payment' }],
			' (buying immovable property other than farm land for ₹50 lakh or more; Form 26QB by PAN, no TAN)',
		).map((period) =>
			tdsEntry(
				'immovable_property_purchase',
				'Buying immovable property (other than farm land) for ₹50 lakh or more',
				// 194-IA counts ₹50 lakh "or more": the limit is the last rupee below it.
				{ ...period, limitINR: 4_999_999 },
				terms({ form: '26QB', tanNeeded: false }),
			),
		),
		tdsEntry(
			'no_pan_rate',
			'Payee without a PAN: at least this rate',
			{
				from: FROM,
				to: ACT_1961_END,
				code: '206AA',
				ratePercent: 20,
				limitINR: 0,
				limitPer: null,
				source: `Income-tax Act 1961 s.206AA; ${CA}`,
			},
			terms({ effect: 'higher_rate' }),
		),
		tdsEntry(
			'no_pan_rate',
			'Payee without a PAN: at least this rate',
			{
				from: ACT_2025_FROM,
				to: null,
				code: '206AA',
				ratePercent: 20,
				limitINR: 0,
				limitPer: null,
				source: `Income-tax Act 2025, the section succeeding 1961 s.206AA; section and rate ${CA}`,
			},
			terms({ effect: 'higher_rate' }),
		),
		tdsEntry(
			'non_filer_rate',
			'Payee who did not file returns: twice the rate or 5%, the higher',
			{
				from: '2021-07-01',
				to: '2025-03-31',
				code: '206AB',
				ratePercent: 5,
				limitINR: 0,
				limitPer: null,
				source: `Income-tax Act 1961 s.206AB, omitted by the Finance Act 2025 from 1 April 2025; ${CA}`,
			},
			terms({ effect: 'higher_rate' }),
		),
		tdsEntry(
			'non_filer_collection_rate',
			'Buyer who did not file returns (collection): twice the rate or 5%, the higher',
			{
				from: '2021-07-01',
				to: '2025-03-31',
				code: '206CCA',
				ratePercent: 5,
				limitINR: 0,
				limitPer: null,
				source: `Income-tax Act 1961 s.206CCA, omitted by the Finance Act 2025 from 1 April 2025; ${CA}`,
			},
			terms({ effect: 'higher_rate', form: '27EQ' }),
		),
		tdsEntry(
			'sale_of_goods_collection',
			'Tax collected on sale of goods above ₹50 lakh from one buyer (seller above ₹10 crore turnover)',
			{
				from: FROM,
				to: '2025-03-31',
				code: '206C(1H)',
				ratePercent: 0.1,
				limitINR: 5_000_000,
				limitPer: 'year',
				source: `Income-tax Act 1961 s.206C(1H), omitted by the Finance Act 2025 from 1 April 2025; ${CA}`,
			},
			terms({
				effect: 'collect',
				test: { test: 'prev_year_turnover_above', limits: ['tcs_206c1h_seller_turnover'] },
				onExcess: true,
				noPanRatePercent: 1,
				form: '27EQ',
			}),
		),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-TDS v3: the section salary TDS is deducted under, and the interest on TDS deducted or paid late */
/* ---------------------------------------------------------------------------------------------- */

/** The day the Income-tax Act 1961 came into force: salary TDS under it has no earlier day. */
const ACT_1961_FROM = '1962-04-01';
/** The day the two interest rates on late TDS have stood since (Finance Act 2010). */
const INTEREST_RATES_FROM = '2010-07-01';

/** The section payroll deducts tax from salary under, by the Act in force for the salary's month. */
const salarySection = (code: string, from: string, to: string | null, source: string): TaxRuleEntry =>
	entry({
		key: 'salary',
		name: 'Salary (the tax is worked out by payroll’s own rule versions; Form 24Q)',
		code,
		// No flat rate and no limit of its own: the tax is payroll's slabs. A TDS entry states its limit, here none.
		limitINR: 0,
		from,
		to,
		testedOn: 'document_date',
		tds: terms({ effect: 'salary', form: '24Q' }),
		source,
	});

/** Interest on TDS, for every month or part of a month of the delay; never offered as a section. */
const lateInterest = (
	key: string,
	name: string,
	ratePercent: number,
	code: string,
	from: string,
	to: string | null,
	source: string,
): TaxRuleEntry =>
	entry({
		key,
		name,
		code,
		ratePercent,
		// Interest has no limit: a TDS entry states its limit, here none.
		limitINR: 0,
		from,
		to,
		testedOn: 'period_of_delay',
		tds: terms({ effect: 'interest' }),
		source,
	});

const LATE_PAID = 'Interest on TDS paid late: a month or part of a month, from the day deducted to the day paid';
const LATE_DEDUCTED =
	'Interest on TDS deducted late: a month or part of a month, from the day it was deductible to the day deducted';
const INTEREST_1961 = `Income-tax Act 1961 s.201(1A) (rates from 1 July 2010, Finance Act 2010); ${CA}`;
const INTEREST_2025 = `Income-tax Act 2025, the section succeeding 1961 s.201(1A); section, rate and how a month is counted ${CA}`;

/**
 * RS-TDS v3: v2's entries, the section salary TDS goes under in each Act (TDS payable's salary row and its challan
 * are named by it), and the two interest rates on TDS deducted or paid late. A person types the interest a challan
 * paid; the rate is here for the words beside it and for the CA. Every value waits for the CA like the rest.
 */
export const TDS_SECTIONS_V3: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'tds',
	entries: [
		...TDS_SECTIONS_V2.entries,
		salarySection('192', ACT_1961_FROM, ACT_1961_END, `Income-tax Act 1961 s.192; ${CA}`),
		salarySection('392', ACT_2025_FROM, null, `Income-tax Act 2025 s.392 (salary); section number ${CA}`),
		lateInterest(
			'interest_late_payment',
			LATE_PAID,
			1.5,
			'201(1A)',
			INTEREST_RATES_FROM,
			ACT_1961_END,
			INTEREST_1961,
		),
		lateInterest('interest_late_payment', LATE_PAID, 1.5, '201(1A)', ACT_2025_FROM, null, INTEREST_2025),
		lateInterest(
			'interest_late_deduction',
			LATE_DEDUCTED,
			1,
			'201(1A)',
			INTEREST_RATES_FROM,
			ACT_1961_END,
			INTEREST_1961,
		),
		lateInterest('interest_late_deduction', LATE_DEDUCTED, 1, '201(1A)', ACT_2025_FROM, null, INTEREST_2025),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-TDS v4: where the Income-tax Act 2025 says each section from 1 April 2026                      */
/* ---------------------------------------------------------------------------------------------- */

/** A line of section 393 as the department's own page gives it. */
const line393 = (line: string) =>
	`Income-tax Act 2025 s.${line} (wm.incometaxindia.gov.in/w/section-393-6, read 25 Dec 2026); ${CA}`;
const table393 = (line: string) => line393(`393(1) Table Sl. No. ${line}`);

/** Where the Income-tax Act 2025 says each section of RS-TDS, by its key. */
const SOURCES_2025: Record<string, string> = {
	contractor_individual_payment: table393('6(i).D(a)'),
	contractor_individual_year: table393('6(i).D(a)'),
	contractor_other_payment: table393('6(i).D(b)'),
	contractor_other_year: table393('6(i).D(b)'),
	technical_fees: table393('6(iii).D(a)'),
	professional_fees: table393('6(iii).D(b)'),
	rent_plant: table393('2(ii).D(a)'),
	rent_building: table393('2(ii).D(b)'),
	commission: table393('1(ii)'),
	interest_other: `Income-tax Act 2025 s.393(1) Table Sl. No. 5(iii) and the First Schedule, Part II, for the rate (wm.incometaxindia.gov.in/w/section-393-6 and /w/first-schedule-104, read 25 Dec 2026); ${CA}`,
	purchase_of_goods: table393('8(ii)'),
	partner_payments: line393('393(3) Table Sl. No. 7'),
	contract_fees_commission_by_individual: table393('6(ii)'),
	rent_by_individual: table393('2(i)'),
	immovable_property_purchase: table393('3(i)'),
	no_pan_rate: `Income-tax Act 2025 s.397(2)(b) (wm.incometaxindia.gov.in/w/section-397-6, read 25 Dec 2026); ${CA}`,
};

/**
 * RS-TDS v4: v3's entries, each one that stands from 1 April 2026 with the line of the Income-tax Act 2025 it was read on,
 * and the no-PAN rate under that Act's own section, 397(2)(b). No rate, limit or test changes. Salary and the interest
 * on late TDS keep v3's words: their sections wait for the CA.
 */
export const TDS_SECTIONS_V4: TaxRuleSetContent = {
	...TDS_SECTIONS_V3,
	entries: TDS_SECTIONS_V3.entries.map((each) => {
		const source = each.from === ACT_2025_FROM ? SOURCES_2025[each.key] : undefined;
		if (!source) return each;
		return each.key === 'no_pan_rate' ? { ...each, source, code: '397(2)(b)' } : { ...each, source };
	}),
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-TDS v5: what an e-commerce operator deducts from the company                                   */
/* ---------------------------------------------------------------------------------------------- */

/** Sales through an e-commerce operator's platform: the operator deducts from what it pays the seller, never the seller. */
const operatorSales = (period: Pick<Period, 'code' | 'from' | 'to' | 'ratePercent' | 'source'>): TaxRuleEntry =>
	tdsEntry(
		'ecommerce_operator_sales',
		'Sales through an e-commerce operator',
		// The Act sets no limit for a company or a firm: a TDS entry states its limit, here none.
		{ ...period, limitINR: 0, limitPer: null },
		terms({ deductedFrom: 'us' }),
	);

/**
 * RS-TDS v5: v4's entries, and the section an e-commerce operator deducts under from what it pays the company for sales
 * through its platform, in both Acts. Only a customer's receipt or set-off offers it, to name what was held back: no rate
 * is worked out from it, and no payment of the company's own can deduct under it.
 */
export const TDS_SECTIONS_V5: TaxRuleSetContent = {
	...TDS_SECTIONS_V4,
	entries: [
		...TDS_SECTIONS_V4.entries,
		operatorSales({
			code: '194-O',
			from: FROM,
			to: RATES_CUT,
			ratePercent: 1,
			source: `Income-tax Act 1961 s.194-O(1), in force since 1 October 2020 (CBDT Circular 17/2020), at the "one per cent." it said until the Finance (No. 2) Act 2024 (Act 15 of 2024), s.61; ${CA}`,
		}),
		operatorSales({
			code: '194-O',
			from: '2024-10-01',
			to: ACT_1961_END,
			ratePercent: 0.1,
			source: `Income-tax Act 1961 s.194-O(1) as changed from 1 October 2024 by the Finance (No. 2) Act 2024 (Act 15 of 2024), s.61; ${CA}`,
		}),
		operatorSales({
			code: '393',
			from: ACT_2025_FROM,
			to: null,
			ratePercent: 0.1,
			source: `Income-tax Act 2025 s.393(1) Table Sl. No. 8(v) (wm.incometaxindia.gov.in/w/section-393-6, read 2 Jan 2027); s.393(4) Table Sl. No. 11 has an exception for a seller who is an individual or HUF; ${CA}`,
		}),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-LIMITS v3 (F-01): the 1961 Act's rows for FY 2025-26 and earlier, and the TDS turnover tests   */
/* ---------------------------------------------------------------------------------------------- */

/** The day the law tests each limit on (second pass, F-01): a year's test on its end, cash on the day it moved. */
const LIMIT_TESTED_ON: Record<string, RuleTestDate> = {
	tax_audit_turnover: 'year_end',
	tax_audit_turnover_low_cash: 'year_end',
	tax_audit_receipts_profession: 'year_end',
	tax_audit_receipts_profession_low_cash: 'year_end',
	cash_payment_one_person: 'cash_moved',
	cash_payment_transporter: 'cash_moved',
	cash_receipt_one_person: 'cash_moved',
	tds_deductor_turnover_business: 'credit_or_payment',
	tds_deductor_turnover_profession: 'credit_or_payment',
	tds_194q_buyer_turnover: 'credit_or_payment',
	tcs_206c1h_seller_turnover: 'receipt',
	professional_tax_year_cap: 'document_date',
};

const limit = (
	key: string,
	name: string,
	limitINR: number,
	limitPer: TaxRuleEntry['limitPer'],
	from: string,
	to: string | null,
	source: string,
	code = '',
	kinds: BusinessKind[] | null = null,
): TaxRuleEntry =>
	entry({
		key,
		name,
		code,
		limitINR,
		limitPer,
		from,
		to,
		source,
		kinds,
		testedOn: LIMIT_TESTED_ON[key] as RuleTestDate,
	});

const S44AB = `Income-tax Act 1961 s.44AB; ${CA}`;
const TDS_TURNOVER = `Income-tax Act 1961 s.194A, 194C, 194H, 194-I and 194J (Finance Act 2020); ${CA}`;
const TDS_TURNOVER_2025 = `Income-tax Act 2025, s.393 table (deductor's turnover condition); ${CA}`;

/** RS-LIMITS v3: v2's limits, the 1961 Act's rows before 1 April 2026, and the turnover limits TDS and TCS duties read. */
export const LIMITS_V3: TaxRuleSetContent = {
	...LIMITS_V2,
	entries: [
		...LIMITS_V2.entries,
		limit(
			'tax_audit_turnover',
			'Tax audit: turnover in the year',
			10_000_000,
			'year',
			'2012-04-01',
			ACT_1961_END,
			S44AB,
		),
		limit(
			'tax_audit_turnover_low_cash',
			'Tax audit: turnover when cash receipts and payments are each within 5%',
			50_000_000,
			'year',
			'2019-04-01',
			'2020-03-31',
			S44AB,
		),
		limit(
			'tax_audit_turnover_low_cash',
			'Tax audit: turnover when cash receipts and payments are each within 5%',
			100_000_000,
			'year',
			'2020-04-01',
			ACT_1961_END,
			S44AB,
		),
		limit(
			'tax_audit_receipts_profession',
			'Tax audit: gross receipts of a profession',
			5_000_000,
			'year',
			'2016-04-01',
			ACT_1961_END,
			S44AB,
		),
		limit(
			'tax_audit_receipts_profession',
			'Tax audit: gross receipts of a profession',
			5_000_000,
			'year',
			ACT_2025_FROM,
			null,
			`Income-tax Act 2025 s.63 (earlier 1961 s.44AB(b)); ${CA}`,
		),
		limit(
			'tax_audit_receipts_profession_low_cash',
			'Tax audit: gross receipts of a profession when cash receipts are within 5%',
			7_500_000,
			'year',
			'2023-04-01',
			ACT_1961_END,
			S44AB,
		),
		limit(
			'tax_audit_receipts_profession_low_cash',
			'Tax audit: gross receipts of a profession when cash receipts are within 5%',
			7_500_000,
			'year',
			ACT_2025_FROM,
			null,
			`Income-tax Act 2025 s.63 (earlier 1961 s.44AB(b) proviso); ${CA}`,
		),
		limit(
			'cash_payment_one_person',
			'Cash paid to one person in a day (above it, the expense is not allowed)',
			10_000,
			'payment',
			'2017-04-01',
			ACT_1961_END,
			`Income-tax Act 1961 s.40A(3); ${CA}`,
		),
		limit(
			'cash_payment_transporter',
			'Cash paid to a transporter of goods in a day (above it, the expense is not allowed)',
			35_000,
			'payment',
			'2017-04-01',
			ACT_1961_END,
			`Income-tax Act 1961 s.40A(3) proviso and rule 6DD; ${CA}`,
		),
		limit(
			'cash_receipt_one_person',
			'Cash received from one person in a day, for one sale or one occasion (two lakh or more is not allowed)',
			200_000,
			'payment',
			'2017-04-01',
			ACT_1961_END,
			`Income-tax Act 1961 s.269ST (Finance Act 2017, from 1 April 2017); ${CA}`,
		),
		limit(
			'tds_deductor_turnover_business',
			'TDS by an individual or HUF: business turnover in the preceding year above',
			10_000_000,
			'year',
			'2020-04-01',
			ACT_1961_END,
			TDS_TURNOVER,
			'business',
		),
		limit(
			'tds_deductor_turnover_business',
			'TDS by an individual or HUF: business turnover in the preceding year above',
			10_000_000,
			'year',
			ACT_2025_FROM,
			null,
			TDS_TURNOVER_2025,
			'business',
		),
		limit(
			'tds_deductor_turnover_profession',
			'TDS by an individual or HUF: gross receipts of a profession in the preceding year above',
			5_000_000,
			'year',
			'2020-04-01',
			ACT_1961_END,
			TDS_TURNOVER,
			'profession',
		),
		limit(
			'tds_deductor_turnover_profession',
			'TDS by an individual or HUF: gross receipts of a profession in the preceding year above',
			5_000_000,
			'year',
			ACT_2025_FROM,
			null,
			TDS_TURNOVER_2025,
			'profession',
		),
		limit(
			'tds_194q_buyer_turnover',
			'TDS on purchase of goods: buyer’s business turnover in the preceding year above',
			100_000_000,
			'year',
			'2021-07-01',
			ACT_1961_END,
			`Income-tax Act 1961 s.194Q(3)(a); ${CA}`,
			'business',
		),
		limit(
			'tds_194q_buyer_turnover',
			'TDS on purchase of goods: buyer’s business turnover in the preceding year above',
			100_000_000,
			'year',
			ACT_2025_FROM,
			null,
			TDS_TURNOVER_2025,
			'business',
		),
		limit(
			'professional_tax_year_cap',
			'Professional tax: the most a State may levy on one person in a year',
			2_500,
			'year',
			'1988-12-20',
			null,
			`Constitution of India Art. 276(2) (Sixtieth Amendment 1988); a State's slabs are payroll rule data; ${CA}`,
		),
		limit(
			'tcs_206c1h_seller_turnover',
			'TCS on sale of goods: seller’s business turnover in the preceding year above',
			100_000_000,
			'year',
			'2020-10-01',
			'2025-03-31',
			`Income-tax Act 1961 s.206C(1H), omitted from 1 April 2025; ${CA}`,
			'business',
		),
		// Owner lock, second pass: the GST registration limits `turnoverChecks` read (e-invoice in 30 days, QRMP, composition).
		...REGISTRATION_LIMITS_V3,
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-GST v1: GST law values (s.16(4), s.34(2), rule 37, non-GST goods, rates, B2CL, IFF, PMT-06, s.50) */
/* ---------------------------------------------------------------------------------------------- */

/** A limit counted from the end of the document's financial year: `day` of the month `monthsAfter` after its last month. */
const afterYearEnd = (returnType: 'GSTR-1' | 'GSTR-3B', day: number, monthsAfter: number) => ({
	returnType,
	scheme: null,
	day,
	monthsAfter,
	states: [],
	period: null,
});

const PETROLEUM = `Constitution Art. 279A(5); CGST Act 2017 s.9(2) (until the GST Council recommends a date); ${CA}`;
const LIQUOR = `CGST Act 2017 s.9(1) (alcoholic liquor for human consumption); ${CA}`;
const nonGst = (heading: string, name: string, source: string) =>
	entry({
		key: 'non_gst_goods',
		name: `Outside GST: ${name}`,
		code: heading,
		from: '2017-07-01',
		source,
		testedOn: 'invoice_date',
	});

const RATES_2017 = `Notifications 1/2017 and 2/2017-Central Tax (Rate); ${CA}`;
const RATES_2025 = `Notification 9/2025-Central Tax (Rate), from 22 September 2025; ${CA}`;
const rate = (percent: number, from: string, to: string | null, source: string) =>
	entry({
		key: 'gst_rate',
		name: `GST ${percent}%`,
		code: String(percent),
		ratePercent: percent,
		from,
		to,
		source,
		testedOn: 'time_of_supply',
	});

export const GST_LAW: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		entry({
			key: 'itc_claim_deadline',
			testedOn: 'invoice_date',
			name: 'Input credit on a bill: claimed by the due date of September’s GSTR-3B after its year (or the annual return, if filed earlier)',
			from: '2017-07-01',
			to: '2021-03-31',
			due: afterYearEnd('GSTR-3B', 20, 7),
			source: `CGST Act 2017 s.16(4) as enacted; ${CA}`,
		}),
		entry({
			key: 'itc_claim_deadline',
			testedOn: 'invoice_date',
			name: 'Input credit on a bill: claimed by 30 November after its year (or the annual return, if filed earlier)',
			from: '2021-04-01',
			due: afterYearEnd('GSTR-3B', 30, 8),
			source: `CGST Act 2017 s.16(4) as amended by the Finance Act 2022 s.100, for bills from 2021-22; ${CA}`,
		}),
		entry({
			key: 'credit_note_deadline',
			testedOn: 'invoice_year',
			name: 'Credit note on an invoice: issued by September after its year (or the annual return, if filed earlier)',
			from: '2017-07-01',
			to: '2021-03-31',
			due: afterYearEnd('GSTR-1', 30, 6),
			source: `CGST Act 2017 s.34(2) as enacted; ${CA}`,
		}),
		entry({
			key: 'credit_note_deadline',
			testedOn: 'invoice_year',
			name: 'Credit note on an invoice: declared by 30 November after its year (or the annual return, if filed earlier)',
			from: '2021-04-01',
			due: afterYearEnd('GSTR-1', 30, 8),
			source: `CGST Act 2017 s.34(2) as amended by the Finance Act 2022 s.103, for invoices from 2021-22; ${CA}`,
		}),
		entry({
			key: 'itc_unpaid_days',
			testedOn: 'invoice_date',
			name: 'A bill not paid within these days of its date: the unpaid part’s credit is taken back',
			from: '2017-07-01',
			days: 180,
			source: `CGST Act 2017 s.16(2) second proviso; CGST Rules 2017 rule 37; ${CA}`,
		}),
		nonGst('2709', 'petroleum crude', PETROLEUM),
		nonGst('2710', 'petrol, high speed diesel and aviation turbine fuel (untaxed lines only)', PETROLEUM),
		nonGst('2711', 'natural gas (untaxed lines only)', PETROLEUM),
		...['2203', '2204', '2205', '2206', '2207', '2208'].map((heading) =>
			nonGst(heading, 'alcoholic liquor for human consumption (untaxed lines only)', LIQUOR),
		),
		rate(0, '2017-07-01', null, RATES_2017),
		rate(
			0.1,
			'2017-10-23',
			null,
			`Notification 40/2017 and 41/2017-Central Tax (Rate) (supplies to merchant exporters); ${CA}`,
		),
		rate(0.25, '2017-07-01', null, `${RATES_2017} (rough and cut precious stones)`),
		// 47th GST Council: cut and polished diamonds moved from 0.25% to 1.5% (CA round 4 Q1.3).
		rate(
			1.5,
			'2022-07-18',
			null,
			`Notification 06/2022-Central Tax (Rate), from 18 July 2022 (cut and polished diamonds; 0.25% before); ${CA}`,
		),
		rate(3, '2017-07-01', null, `${RATES_2017} (gold, silver and jewellery)`),
		rate(5, '2017-07-01', null, RATES_2017),
		rate(12, '2017-07-01', '2025-09-21', `${RATES_2017}; ended by Notification 9/2025 from 22 September 2025`),
		rate(6, '2022-04-01', null, `Notification 1/2022-Central Tax (Rate) (bricks, without input credit); ${CA}`),
		rate(18, '2017-07-01', null, RATES_2017),
		rate(
			28,
			'2017-07-01',
			null,
			`${RATES_2017}; kept from 22 September 2025 only for a few goods (tobacco, pan masala) until notified (Notification 9/2025); whether it ends ${CA}`,
		),
		rate(40, '2025-09-22', null, RATES_2025),
		entry({
			key: 'b2cl_invoice_limit',
			testedOn: 'invoice_date',
			name: 'GSTR-1 B2CL: an invoice to an unregistered buyer in another State above this is reported one by one',
			limitINR: 250_000,
			from: '2017-07-01',
			to: '2024-07-31',
			source: `CGST Rules 2017 rule 59(4)(a)(ii) as it stood; ${CA}`,
		}),
		entry({
			key: 'b2cl_invoice_limit',
			testedOn: 'invoice_date',
			name: 'GSTR-1 B2CL: an invoice to an unregistered buyer in another State above this is reported one by one',
			limitINR: 100_000,
			from: '2024-08-01',
			source: `CGST Rules 2017 rule 59(4)(a)(ii) as amended by Notification 12/2024-Central Tax, from 1 August 2024; ${CA}`,
		}),
		entry({
			key: 'iff_month_limit',
			testedOn: 'return_period',
			name: 'IFF: B2B invoices of a month up to this value',
			limitINR: 5_000_000,
			limitPer: 'month',
			from: '2021-01-01',
			source: `CGST Rules 2017 rule 59(2) proviso; ${CA}`,
		}),
		entry({
			key: 'pmt06_fixed_sum_percent',
			testedOn: 'return_period',
			name: 'PMT-06 fixed sum: this share of the last quarter’s cash tax (35%)',
			ratePercent: 35,
			from: '2021-01-01',
			source: `CGST Rules 2017 rule 61A; Notification 85/2020-Central Tax; ${CA}`,
		}),
		entry({
			key: 'interest_late_payment',
			testedOn: 'period_of_delay',
			name: 'Interest on tax paid late, a year',
			ratePercent: 18,
			from: '2017-07-01',
			source: `CGST Act 2017 s.50(1); Notification 13/2017-Central Tax; ${CA}`,
		}),
		entry({
			key: 'b2c_buyer_address_limit',
			testedOn: 'invoice_date',
			name: 'Invoice to an unregistered buyer of this value or more: the buyer’s name, address and State are printed',
			limitINR: 50_000,
			limitPer: 'payment',
			from: '2017-07-01',
			source: `CGST Rules 2017 rule 46(e) proviso; ${CA}`,
		}),
		entry({
			key: 'ewaybill_value_limit',
			testedOn: 'document_date',
			name: 'E-way bill: goods moved of this value or more (a State’s own limit for movement within it is ewaybill_value_limit_state)',
			limitINR: 50_000,
			limitPer: 'payment',
			from: '2018-04-01',
			source: `CGST Rules 2017 rule 138(1); State-wise limits for movement within a State are entries of ewaybill_value_limit_state with their States; ${CA}`,
		}),
		entry({
			key: 'self_invoice_days',
			testedOn: 'document_date',
			name: 'Self-invoice for a supply from an unregistered supplier: issued within these days of receiving it',
			days: 30,
			from: '2024-11-01',
			source: `CGST Rules 2017 rule 47A (Notification 20/2024-Central Tax, from 1 November 2024); ${CA}`,
		}),
		entry({
			key: 'einvoice_report_days',
			testedOn: 'invoice_date',
			name: 'E-invoice reported to the IRP within these days of its date (where the 30-day turnover limit is met)',
			days: 30,
			from: '2023-05-01',
			source: `GSTN advisories of 13 April 2023 and 5 November 2024 (with einvoice_30_days_turnover in RS-LIMITS); ${CA}`,
		}),
		entry({
			key: 'records_keep_months',
			testedOn: 'year_end',
			name: 'Books and records kept for these months from the due date of the year’s annual return',
			count: { value: 72, unit: 'months' },
			from: '2017-07-01',
			source: `CGST Act 2017 s.36; ${CA}`,
		}),
		entry({
			key: 'export_goods_months',
			testedOn: 'invoice_date',
			name: 'Goods invoiced for export under a LUT leave India within these months of the invoice (or tax is paid)',
			count: { value: 3, unit: 'months' },
			from: '2017-07-01',
			source: `CGST Rules 2017 rule 96A(1)(a) (extendable by the Commissioner); ${CA}`,
		}),
		entry({
			key: 'export_services_payment_months',
			testedOn: 'invoice_date',
			name: 'Payment for services exported under a LUT received within these months of the invoice',
			count: { value: 12, unit: 'months' },
			from: '2017-07-01',
			source: `CGST Rules 2017 rule 96A(1)(b); ${CA}`,
		}),
		entry({
			key: 'ewaybill_validity_km',
			testedOn: 'document_date',
			name: 'E-way bill valid one day for each so many kilometres (ordinary cargo)',
			count: { value: 100, unit: 'km_per_day' },
			from: '2018-04-01',
			to: '2020-12-31',
			source: `CGST Rules 2017 rule 138(10) as it stood; ${CA}`,
		}),
		entry({
			key: 'ewaybill_validity_km',
			testedOn: 'document_date',
			name: 'E-way bill valid one day for each so many kilometres (ordinary cargo)',
			count: { value: 200, unit: 'km_per_day' },
			from: '2021-01-01',
			source: `CGST Rules 2017 rule 138(10) as amended by Notification 94/2020-Central Tax; ${CA}`,
		}),
		entry({
			key: 'composition_opt_in',
			testedOn: 'year_end',
			name: 'Composition opted for (CMP-02) at least this many days before the financial year starts',
			count: { value: 1, unit: 'days_before_year_start' },
			from: '2017-07-01',
			source: `CGST Rules 2017 rule 3(3) (before the year begins); ${CA}`,
		}),
		entry({
			key: 'interest_wrong_itc',
			testedOn: 'period_of_delay',
			name: 'Interest on input credit wrongly taken and used, a year',
			ratePercent: 18,
			from: '2017-07-01',
			source: `CGST Act 2017 s.50(3) as substituted by the Finance Act 2022 with effect from 1 July 2017; ${CA}`,
		}),
		entry({
			key: 'composition_default_rate',
			testedOn: 'return_period',
			name: 'Composition tax for a trader (the rate used when a registration names none), CGST and SGST half each',
			ratePercent: 1,
			from: '2017-07-01',
			source: `CGST Rules 2017 rule 7 (traders), as amended by Notification 3/2018-Central Tax; a registration's own rate wins; ${CA}`,
		}),
	],
};

/**
 * RS-GST v2: how old a document an e-way bill is made for may be, from the day the portal checks it. The entry comes
 * last, so an entry a document kept by its place in version 1 stays the same one.
 */
export const GST_LAW_V2: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		...GST_LAW.entries,
		entry({
			key: 'ewaybill_generate_days',
			testedOn: 'document_date',
			name: 'E-way bill: made within these days of its document’s date',
			days: 180,
			from: '2025-01-01',
			source: `GSTN advisory of 17 December 2024, “Advisory on Updates to E-Way Bill and E-Invoice Systems”: “restricted to documents dated within 180 days from the date of generation”, from 1 January 2025 (https://www.gst.gov.in/newsandupdates/read/561); ${CA}`,
		}),
	],
};

/**
 * RS-GST v3: until when a sale left out of a filed return can still be put into a later one, for GSTR-1 (s.37(3)) and
 * for the return the tax is paid with (s.39(9)). The entries come last, so an entry a document kept by its place in an
 * earlier version stays the same one.
 */
export const GST_LAW_V3: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		...GST_LAW_V2.entries,
		entry({
			key: 'sales_correction_deadline',
			testedOn: 'invoice_year',
			name: 'A sale left out of a filed GSTR-1: reported by the September return after its year (or the annual return, if filed earlier)',
			from: '2017-07-01',
			to: '2021-03-31',
			due: afterYearEnd('GSTR-3B', 20, 7),
			source: `CGST Act 2017 s.37(3) proviso as enacted; ${CA}`,
		}),
		entry({
			key: 'sales_correction_deadline',
			testedOn: 'invoice_year',
			name: 'A sale left out of a filed GSTR-1: reported by 30 November after its year (or the annual return, if filed earlier)',
			from: '2021-04-01',
			due: afterYearEnd('GSTR-1', 30, 8),
			source: `CGST Act 2017 s.37(3) proviso as amended by the Finance Act 2022 s.103 (in force 1 October 2022, Notification 18/2022-Central Tax), for sales from 2021-22; ${CA}`,
		}),
		entry({
			key: 'return_correction_deadline',
			testedOn: 'invoice_year',
			name: 'Tax left out of a filed return: paid by the September return after its year (or the annual return, if filed earlier)',
			from: '2017-07-01',
			to: '2021-03-31',
			due: afterYearEnd('GSTR-3B', 20, 7),
			source: `CGST Act 2017 s.39(9) proviso as enacted; ${CA}`,
		}),
		entry({
			key: 'return_correction_deadline',
			testedOn: 'invoice_year',
			name: 'Tax left out of a filed return: paid by 30 November after its year (or the annual return, if filed earlier)',
			from: '2021-04-01',
			due: afterYearEnd('GSTR-3B', 30, 8),
			source: `CGST Act 2017 s.39(9) proviso as amended by the Finance Act 2022 s.105 (in force 1 October 2022, Notification 18/2022-Central Tax), for returns from 2021-22; ${CA}`,
		}),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-HSN-RATES v1: the GST rate by HSN and price band (today's `gstRateFor`, exactly)              */
/* ---------------------------------------------------------------------------------------------- */

const BANDS_CHANGED = '2025-09-22';
const hsnRate = (
	chapter: string,
	ratePercent: number,
	from: string,
	to: string | null,
	band: { aboveINR: number | null; upToINR: number | null; words: string } | null,
	source: string,
) =>
	entry({
		key: 'gst_rate_by_hsn',
		testedOn: 'time_of_supply',
		name: `Chapter ${chapter}: GST ${ratePercent}%${band ? ` ${band.words}` : ''}`,
		code: chapter,
		ratePercent,
		from,
		to,
		source,
		hsnRate: band
			? { aboveINR: band.aboveINR, upToINR: band.upToINR, priceBasis: 'tax_included_unit_price' }
			: null,
	});

const FABRIC = `Notification 1/2017-Central Tax (Rate), chapters 50–60 (a saree is a woven fabric); ${CA}`;
const GARMENT_2017 = `Notification 1/2017-Central Tax (Rate), chapters 61–63: 5% up to ₹1,000 a piece, 12% above; ${CA}`;
const GARMENT_2025 = `Notification 9/2025-Central Tax (Rate), from 22 September 2025: 5% up to ₹2,500 a piece, 18% above; ${CA}`;

export const HSN_RATES: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'hsnRates',
	entries: [
		// Services by SAC: a payment gateway's or bank's fee (financial services), no 18% in code.
		entry({
			key: 'gst_rate_by_sac',
			testedOn: 'time_of_supply',
			name: 'SAC 997158: services auxiliary to financial services (payment gateway and card fees), GST 18%',
			code: '997158',
			ratePercent: 18,
			from: '2017-07-01',
			source: `Notification 11/2017-Central Tax (Rate), heading 9971; ${CA}`,
		}),
		// A bank's own charges (SMS alerts, account and transaction charges): financial services, heading 9971.
		entry({
			key: 'gst_rate_by_sac',
			testedOn: 'time_of_supply',
			name: 'SAC heading 9971: financial and related services (a bank’s charges), GST 18%',
			code: '9971',
			ratePercent: 18,
			from: '2017-07-01',
			source: `Notification 11/2017-Central Tax (Rate), heading 9971 (financial and related services); ${CA}`,
		}),
		...['50', '51', '52', '53', '54', '55', '56', '57', '58', '59', '60'].map((chapter) =>
			hsnRate(chapter, 5, '2017-07-01', null, null, FABRIC),
		),
		...['61', '62', '63'].flatMap((chapter) => [
			hsnRate(
				chapter,
				5,
				'2017-07-01',
				'2025-09-21',
				{ aboveINR: null, upToINR: 1_000, words: 'up to ₹1,000 a piece' },
				GARMENT_2017,
			),
			hsnRate(
				chapter,
				12,
				'2017-07-01',
				'2025-09-21',
				{ aboveINR: 1_000, upToINR: null, words: 'above ₹1,000 a piece' },
				GARMENT_2017,
			),
			hsnRate(
				chapter,
				5,
				BANDS_CHANGED,
				null,
				{ aboveINR: null, upToINR: 2_500, words: 'up to ₹2,500 a piece' },
				GARMENT_2025,
			),
			hsnRate(
				chapter,
				18,
				BANDS_CHANGED,
				null,
				{ aboveINR: 2_500, upToINR: null, words: 'above ₹2,500 a piece' },
				GARMENT_2025,
			),
		]),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-STOCK v1: the year-end count's defaults (company settings override them)                       */
/* ---------------------------------------------------------------------------------------------- */

const SA_501 =
	'ICAI SA 501 (attendance at the physical count at or near the year end; a count on another date with the movements worked back) and AS 2; the company’s own setting overrides it; to be confirmed by the CA.';

export const STOCK_COUNT_DEFAULTS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		entry({
			key: 'count_window',
			testedOn: 'year_end',
			name: 'Year-end stock count window: from the 1st of the year’s last month to 15 days after the year ends',
			from: '2000-04-01',
			window: { fromDayOfLastMonth: 1, daysAfterYearEnd: 15 },
			source: SA_501,
		}),
		entry({
			key: 'count_roll_days',
			testedOn: 'year_end',
			name: 'A full count on another day: at most these days from the year end, worked back or forward to it',
			from: '2000-04-01',
			days: 30,
			source: SA_501,
		}),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-CARO v1: CARO 2020's applicability limits and its inventory threshold                          */
/* ---------------------------------------------------------------------------------------------- */

const CARO = 'Companies (Auditor’s Report) Order 2020';
const SMALL = 'Companies Act 2013 s.2(85); Companies (Specification of Definitions Details) Rules 2014 rule 2(1)(t)';
const COMPANY: BusinessKind[] = ['private_limited'];
const caro = (over: Partial<TaxRuleEntry> & Pick<TaxRuleEntry, 'key' | 'name' | 'source'>) =>
	entry({ from: '2021-04-01', testedOn: 'year_end', ...over });

export const CARO_LIMITS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		caro({
			key: 'caro_not_applicable',
			name: 'CARO does not apply to a one person company',
			kinds: ['private_limited_opc'],
			source: `${CARO} para 1(2)(iv); ${CA}`,
		}),
		caro({
			key: 'caro_private_paid_up_reserves',
			name: 'CARO exemption for a private company: paid-up capital with reserves and surplus up to',
			kinds: COMPANY,
			limitINR: 10_000_000,
			source: `${CARO} para 1(2)(v); ${CA}`,
		}),
		caro({
			key: 'caro_private_borrowings',
			name: 'CARO exemption for a private company: borrowings from banks or financial institutions at any time up to',
			kinds: COMPANY,
			limitINR: 10_000_000,
			source: `${CARO} para 1(2)(v); ${CA}`,
		}),
		caro({
			key: 'caro_private_revenue',
			name: 'CARO exemption for a private company: total revenue in the year up to',
			kinds: COMPANY,
			limitINR: 100_000_000,
			limitPer: 'year',
			source: `${CARO} para 1(2)(v); ${CA}`,
		}),
		caro({
			key: 'small_company_paid_up',
			name: 'Small company (outside CARO): paid-up capital up to',
			kinds: COMPANY,
			limitINR: 20_000_000,
			to: '2022-09-14',
			source: `${SMALL} as amended from 1 April 2021; ${CA}`,
		}),
		caro({
			key: 'small_company_paid_up',
			name: 'Small company (outside CARO): paid-up capital up to',
			kinds: COMPANY,
			limitINR: 40_000_000,
			from: '2022-09-15',
			to: '2025-11-30',
			source: `${SMALL} as amended from 15 September 2022; ${CA}`,
		}),
		caro({
			key: 'small_company_paid_up',
			name: 'Small company (outside CARO): paid-up capital up to',
			kinds: COMPANY,
			limitINR: 100_000_000,
			from: '2025-12-01',
			source: `${SMALL} as amended from 1 December 2025; the change and its date ${CA}`,
		}),
		caro({
			key: 'small_company_turnover',
			name: 'Small company (outside CARO): turnover of the preceding year up to',
			kinds: COMPANY,
			limitINR: 200_000_000,
			limitPer: 'year',
			to: '2022-09-14',
			source: `${SMALL} as amended from 1 April 2021; ${CA}`,
		}),
		caro({
			key: 'small_company_turnover',
			name: 'Small company (outside CARO): turnover of the preceding year up to',
			kinds: COMPANY,
			limitINR: 400_000_000,
			limitPer: 'year',
			from: '2022-09-15',
			to: '2025-11-30',
			source: `${SMALL} as amended from 15 September 2022; ${CA}`,
		}),
		caro({
			key: 'small_company_turnover',
			name: 'Small company (outside CARO): turnover of the preceding year up to',
			kinds: COMPANY,
			limitINR: 1_000_000_000,
			limitPer: 'year',
			from: '2025-12-01',
			source: `${SMALL} as amended from 1 December 2025; the change and its date ${CA}`,
		}),
		caro({
			key: 'caro_inventory_discrepancy',
			name: 'Stock count differences of this share or more, in aggregate for a class of inventory, are reported',
			ratePercent: 10,
			source: `${CARO} para 3(ii)(a); ${CA}`,
		}),
		caro({
			key: 'caro_working_capital_limit',
			name: 'Working capital limits sanctioned above this on the security of current assets: quarterly returns reported',
			limitINR: 50_000_000,
			source: `${CARO} para 3(ii)(b); ${CA}`,
		}),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-DOC-FIELDS v1: the seller lines every GST document prints (CGST rule 46)                        */
/* ---------------------------------------------------------------------------------------------- */

const RULE_46 = 'CGST Rules 2017 rule 46';
const docField = (
	key: string,
	name: string,
	line: NonNullable<TaxRuleEntry['field']>['line'],
	print: NonNullable<TaxRuleEntry['field']>['print'],
	source: string,
) =>
	entry({
		key,
		name,
		from: '2017-07-01',
		field: { documents: 'gst', line, print },
		source,
		testedOn: 'document_date',
	});

export const DOCUMENT_FIELDS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'documentFields',
	entries: [
		docField('seller_legal_name', 'Seller’s name', 'legalName', 'locked', `${RULE_46}(a); ${CA}`),
		docField('seller_address', 'Seller’s address', 'address', 'locked', `${RULE_46}(a); ${CA}`),
		docField(
			'seller_state',
			'Seller’s State',
			'state',
			'locked',
			`${RULE_46}(a) (the address) and 46(n) (the name of the State); ${CA}`,
		),
		docField('seller_gstin', 'Seller’s GSTIN', 'gstin', 'locked', `${RULE_46}(a); ${CA}`),
		docField(
			'seller_pan',
			'Seller’s PAN',
			'pan',
			'ticked',
			`Not a ${RULE_46} line: the PAN is characters 3 to 12 of the GSTIN, printed only by choice; ${CA}`,
		),
	],
};

/**
 * v2 ("When a detail changes", approved 31 Dec 2026): a company that changed its name prints the former one beside it for
 * two years, on the letters, bills and notices that leave it. The GST papers (the tax invoice first) and Form 16 wait for
 * the CA's answer: with a yes they join `papers` in a version of their own.
 */
export const DOCUMENT_FIELDS_V2: TaxRuleSetContent = {
	...DOCUMENT_FIELDS,
	entries: [
		...DOCUMENT_FIELDS.entries,
		entry({
			key: 'former_name',
			name: 'The company’s former name beside the new one, for two years',
			kinds: ['private_limited', 'private_limited_opc'],
			from: '2014-04-01',
			field: {
				documents: 'named',
				papers: [
					'commercialNote',
					'returnNote',
					'packingSlip',
					'purchaseOrder',
					'purchaseReturnNote',
					'paymentVoucher',
					'revisionLetter',
					'payslip',
					'commissionStatement',
				],
				line: 'formerName',
				print: 'locked',
			},
			count: { value: 2, unit: 'years' },
			source: `Companies Act 2013 s.12(3), first proviso (business letters, billheads, letter papers, notices); ${CA}`,
			testedOn: 'document_date',
		}),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-YEARS v1: the month each law's year starts in (income tax, GST, a company's books)             */
/* ---------------------------------------------------------------------------------------------- */

/**
 * The years the laws count in, apart from the company's own books year (Settings › Company "Financial year starts",
 * which statements, year close and the books' number series follow): income tax's previous year / tax year, GST's
 * financial year, and a company's financial year, which the Companies Act fixes.
 */
/** Also the days laws came into force where a consumer needs the date itself (the Code on Wages). */
export const LAW_YEARS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		entry({
			key: 'income_tax_year_start',
			name: 'Income tax: the previous year starts in April',
			month: 4,
			from: '1989-04-01',
			to: ACT_1961_END,
			testedOn: 'document_date',
			source: `Income-tax Act 1961 s.3 (previous year, uniform from 1989-90); ${CA}`,
		}),
		entry({
			key: 'income_tax_year_start',
			name: 'Income tax: the tax year starts in April',
			month: 4,
			from: ACT_2025_FROM,
			testedOn: 'document_date',
			source: `Income-tax Act 2025 (tax year); ${CA}`,
		}),
		entry({
			key: 'gst_financial_year_start',
			name: 'GST: the financial year starts in April',
			month: 4,
			from: '2017-07-01',
			testedOn: 'document_date',
			source: `CGST Act 2017 (financial year, General Clauses Act 1897 s.3(21)); ${CA}`,
		}),
		entry({
			key: 'code_on_wages_in_force',
			name: 'The Code on Wages 2019 is in force (wages, deductions and dues follow it from this day)',
			from: '2025-11-21',
			testedOn: 'document_date',
			source: `Code on Wages 2019, brought into force by notification from 21 November 2025; ${CA}`,
		}),
		entry({
			key: 'company_books_year_start',
			name: 'A company’s financial year starts in April',
			kinds: ['private_limited_opc', 'private_limited'],
			month: 4,
			from: '2014-04-01',
			testedOn: 'document_date',
			source: `Companies Act 2013 s.2(41); ${CA}`,
		}),
	],
};

/**
 * RS-YEARS v2 (owner, 23 and 24 Dec 2026; audit C-10): how many days a request to reopen a closed year waits for its
 * second person before it lapses. The company's own rule, dated like the law's, so it is changed as data (a new entry
 * from a day) and a request keeps the days in force on the day it was asked.
 */
export const LAW_YEARS_V2: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		...LAW_YEARS.entries,
		entry({
			key: 'year_reopen_request_days',
			name: 'A request to reopen a closed year lapses when nobody answers it within these days',
			days: 7,
			from: '2026-12-24',
			testedOn: 'document_date',
			source: 'The company’s own rule (owner, 24 December 2026); no law fixes it.',
		}),
	],
};

/**
 * RS-YEARS v3 (developer, 26 December 2026, the approved "TDS return filed"): how long a correction of a TDS return is
 * taken, in years from the end of the income-tax year in which the return was due. Read by the quarter's last day: a
 * quarter of the 1961 Act has no entry until its limit is confirmed, so no last day is shown for one.
 */
export const LAW_YEARS_V3: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		...LAW_YEARS_V2.entries,
		entry({
			key: 'tds_correction_years',
			name: 'A correction of a TDS return is taken for two years after the tax year in which the return was due',
			count: { value: 2, unit: 'years' },
			from: ACT_2025_FROM,
			testedOn: 'document_date',
			source: `Income-tax Act 2025 s.397(3)(f) (wm.incometaxindia.gov.in/w/section-397-6, read 25 Dec 2026); ${CA}`,
		}),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-GSTR1-DOCS v1: the row of GSTR-1 table 13 each numbered paper is reported in                   */
/* ---------------------------------------------------------------------------------------------- */

const TABLE_13 = 'FORM GSTR-1, table 13 (documents issued during the tax period), CGST Rules 2017 rule 59';
const GST_START = '2017-07-01';

/** One paper's row of table 13: `code` is the paper's document type as the number series names it. */
const documentsIssuedRow = (code: string, tableRow: number, name: string, source: string): TaxRuleEntry =>
	entry({
		key: 'gstr1_documents_issued',
		code,
		tableRow,
		name,
		from: GST_START,
		testedOn: 'document_date',
		source: `${TABLE_13}; ${source}; ${CA}`,
	});

/**
 * Which numbered paper is listed in which "nature of document" row of GSTR-1 table 13 (numbering review, 23 Dec 2026,
 * N5; fix F3). The return reads the register of issued numbers and places each series by this table, on the paper's
 * own date, so the CA's answer on a row (a parcel's delivery challan, a receipt that is not an advance) or a change of
 * the form is a new entry here and no change of code. A paper with no entry is not a GST paper and is not listed. No
 * paper of ours is a revised invoice (row 3), a job-work challan (row 9), a challan for supply on approval (row 10) or
 * for liquid gas (row 11): the series that would issue one gets its entry when it is built.
 */
export const GSTR1_DOCUMENT_ROWS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		documentsIssuedRow(
			'taxInvoice',
			1,
			'Invoices for outward supply: tax invoices, bills of supply and invoices for stock sent to another GST registration of ours',
			'CGST Act s.31, rules 46 and 49',
		),
		documentsIssuedRow(
			'selfInvoice',
			2,
			'Invoices for inward supply from an unregistered person: self-invoices under reverse charge',
			'CGST Act s.31(3)(f)',
		),
		documentsIssuedRow('revisedInvoice', 3, 'Revised invoices', 'CGST Act s.31(3)(a), rule 53'),
		documentsIssuedRow(
			'debitNote',
			4,
			'Debit notes, supplementary invoices included',
			'CGST Act s.34(3), rule 53(1A)',
		),
		documentsIssuedRow('creditNote', 5, 'Credit notes', 'CGST Act s.34(1), rule 53(1A)'),
		documentsIssuedRow(
			'receipt',
			6,
			'Receipt vouchers: money received before the tax invoice',
			'CGST Act s.31(3)(d), rule 50',
		),
		documentsIssuedRow(
			'paymentVoucher',
			7,
			'Payment vouchers: payments under reverse charge',
			'CGST Act s.31(3)(g), rule 52',
		),
		documentsIssuedRow('refundVoucher', 8, 'Refund vouchers', 'CGST Act s.31(3)(e), rule 51'),
		documentsIssuedRow(
			'deliveryChallan',
			12,
			'Delivery challans in cases other than by way of supply: parcels of an invoice sent in lots, stock moved between our places, goods sent back to a supplier',
			'CGST Rules 2017 rule 55(1)(c) and 55(5)',
		),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-GST-RETURNS v1: rows of GSTR-3B 4(B), supplier notes on the portal, reverse charge's return     */
/* ---------------------------------------------------------------------------------------------- */

const TABLE_4B =
	'Circular 170/02/2022-GST and FORM GSTR-3B table 4 as substituted by Notification 14/2022-Central Tax, from 5 July 2022';
const FORM_3B_FROM = '2022-07-05';
const IMS_FROM = '2024-10-01';
const IMS_2025 = 'GSTN advisory on the Invoice Management System, from the October 2025 return period';

/** Which row of table 4(B) credit taken back for a reason (`code`) is reported in: 1 for good, 2 may come back. */
const reversalRow = (code: string, tableRow: 1 | 2, name: string, source: string, from = FORM_3B_FROM): TaxRuleEntry =>
	entry({
		key: 'itc_reversal_row',
		code,
		tableRow,
		name,
		from,
		testedOn: 'return_period',
		source: `${TABLE_4B}; ${source}; ${CA}`,
	});

/**
 * What the GST returns read that is neither a rate nor a time limit (audit C-16, C-15, C4-1.04, C4-1.11). Each return
 * reads the entries of its own period, so a change of the form or of the portal is a new entry here.
 *
 * - `itc_reversal_row`: the reasons credit is taken back for, and the row of GSTR-3B table 4(B) each goes to. Credit in
 *   row 2 may be claimed again (4(A)(5), shown in 4(D)(1)); credit in row 1 never.
 * - `ims_give_back`: from which period the portal lets a recipient say how much credit a supplier's credit note, or an
 *   amendment that lowers a claimed bill, really takes back.
 * - `ims_pending_periods`: for how many return periods such a document can be kept pending there.
 * - `ims_unclaimed_note`: what a credit note starts as when the credit on its bill was never claimed (`code`: accept,
 *   with nothing given back; reject; or pending).
 * - `rcm_tax_period`: which day puts a self-invoice's tax in a return: `self_invoice`, its own day; `earliest`, the
 *   earlier of its own day and the first payment's.
 */
export const GST_RETURN_RULES: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		reversalRow('s17_5', 1, 'Goods lost, stolen, destroyed or given away; blocked credit', 'CGST Act s.17(5)'),
		reversalRow(
			'rule_38_42_43',
			1,
			'Used for exempt supplies or for personal use',
			'CGST Rules rules 38, 42 and 43',
		),
		reversalRow('rule_37', 2, 'Supplier’s bill not paid in time', 'CGST Rules rule 37'),
		reversalRow(
			'rule_37a',
			2,
			'Supplier has not filed its GSTR-3B',
			'CGST Rules rule 37A (Notification 26/2022-Central Tax)',
			'2022-12-26',
		),
		reversalRow(
			's16_2',
			2,
			'Goods not received yet, or tax not paid by the supplier',
			'CGST Act s.16(2)(b) and (c)',
		),
		reversalRow(
			'mistake',
			2,
			'Credit taken by mistake in an earlier return',
			'Circular 170/02/2022-GST para 4.3(B)',
		),
		entry({
			key: 'ims_give_back',
			name: 'Portal: a recipient may state how much credit a supplier’s credit note takes back',
			from: '2025-10-01',
			testedOn: 'return_period',
			source: `${IMS_2025}; ${CA}`,
		}),
		entry({
			key: 'ims_pending_periods',
			name: 'Portal: a supplier’s credit note can be kept pending for this many return periods',
			count: { value: 1, unit: 'return_periods' },
			from: '2025-10-01',
			testedOn: 'return_period',
			source: `${IMS_2025}; ${CA}`,
		}),
		entry({
			key: 'ims_unclaimed_note',
			code: 'reject',
			name: 'A supplier’s credit note on a bill whose credit was never claimed starts as rejected',
			from: IMS_FROM,
			testedOn: 'return_period',
			source: `Our working until the CA answers (round 4, Z1.2); ${CA}`,
		}),
		entry({
			key: 'rcm_tax_period',
			code: 'self_invoice',
			name: 'Reverse charge: the tax goes in the return of the self-invoice’s month',
			from: GST_START,
			testedOn: 'document_date',
			source: `CGST Act s.13(3); our working until the CA answers (round 4, Z1.6); ${CA}`,
		}),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-LABOUR v1: labour law values with dates (payroll's own rule versions keep the slabs and rates)  */
/* ---------------------------------------------------------------------------------------------- */

const WAGES = 'Code on Wages 2019';
const labour = (over: Partial<TaxRuleEntry> & Pick<TaxRuleEntry, 'key' | 'name' | 'from' | 'source'>) =>
	entry({ testedOn: 'document_date', ...over });

export const LABOUR_LAW: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		labour({
			key: 'wage_payment_days',
			name: 'Monthly wages paid by this day of the next month',
			days: 7,
			from: '2025-11-21',
			source: `${WAGES} s.17(1)(iv); ${CA}`,
		}),
		labour({
			key: 'leaver_dues_working_days',
			name: 'Wages due to someone who left, was removed or dismissed: paid within these working days',
			count: { value: 2, unit: 'working_days' },
			from: '2025-11-21',
			source: `${WAGES} s.17(2); ${CA}`,
		}),
		labour({
			key: 'bonus_payment_months',
			name: 'Bonus paid within these months of the accounting year’s end',
			count: { value: 8, unit: 'months' },
			from: '1965-05-29',
			to: '2025-11-20',
			source: `Payment of Bonus Act 1965 s.19; ${CA}`,
		}),
		labour({
			key: 'bonus_payment_months',
			name: 'Bonus paid within these months of the accounting year’s end',
			count: { value: 8, unit: 'months' },
			from: '2025-11-21',
			source: `${WAGES}, the bonus chapter (successor to Bonus Act s.19); section ${CA}`,
		}),
		labour({
			key: 'youngest_working_age',
			name: 'Nobody younger than this may be employed (a child)',
			count: { value: 14, unit: 'years' },
			from: '2016-07-30',
			source: `Child and Adolescent Labour (Prohibition and Regulation) Act 1986 s.2(ii) and s.3, as amended in 2016; ${CA}`,
		}),
		labour({
			key: 'adolescent_age_upto',
			name: 'An adolescent (from the youngest working age to below this age) may not work in hazardous work',
			count: { value: 18, unit: 'years' },
			from: '2016-07-30',
			source: `Child and Adolescent Labour (Prohibition and Regulation) Act 1986 s.2(i) and s.3A; ${CA}`,
		}),
	],
};

/**
 * RS-LABOUR v2: the age at which somebody stops being a member of the pension scheme. The Employees' Pension Scheme 2026
 * names no age of its own: it ends "on attaining the age of superannuation" (para 7), and takes that word from the Code.
 * With it, the age up to which somebody who puts the pension off may go on paying into the scheme, and how the month of
 * either birthday is worked.
 */
export const LABOUR_LAW_V2: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		...LABOUR_LAW.entries,
		labour({
			key: 'pension_scheme_age_upto',
			name: 'Somebody is in the pension scheme (EPS) until they reach this age',
			count: { value: 58, unit: 'years' },
			from: '2025-11-21',
			source: `Code on Social Security 2020 s.2(82), proviso (in force from 21 Nov 2025, S.O. 5319(E)); Employees’ Pension Scheme 2026 (G.S.R. 527(E)) para 2(2) and para 7 (read 26 Dec 2026); ${CA}`,
		}),
		labour({
			key: 'pension_put_off_age_upto',
			name: 'Somebody who puts the pension off may go on paying into the scheme until this age',
			count: { value: 60, unit: 'years' },
			from: '2026-06-29',
			source: `Employees’ Pension Scheme 2026 (G.S.R. 527(E) of 29 Jun 2026) para 12(9) (read 26 Dec 2026); ${CA}`,
		}),
		labour({
			key: 'pension_age_month',
			// `by_days`, `whole_month` (the pension share is paid for all of it) or `none` (it isn't paid for any of it).
			code: 'by_days',
			name: 'The month somebody reaches one of these ages: the pension share is paid on the wages of the days before the birthday',
			from: '2025-11-21',
			source: `No official text found. Our reading: the age is reached on the day before the birthday (Prabhu Dayal Sesma, Supreme Court, 1986), the last day in the scheme (EPS 2026 para 7: “on attaining the age”); the month by its days, as the EPFO worked September 2026’s two ceilings; ${CA}`,
		}),
	],
};

/* ---------------------------------------------------------------------------------------------- */
/* RS-TDS-CHALLANS: the line of a TDS section a challan pays, and whose TDS goes on a challan apart  */
/* ---------------------------------------------------------------------------------------------- */

/** The rule set that names the line of a TDS section a challan pays and the return quotes. */
export const TDS_CHALLAN_RULE_SET = 'RS-TDS-CHALLANS';

/** The fourth letter of a company's PAN (the status of its holder). */
const COMPANY_PAN = 'C';
const FORM_140 = (line: string) =>
	`Form 140 Note 15, ${line} (traces.tdscpc.gov.in, form-no-140.pdf); separate challans for company payees: ITNS 281N FAQ Q10 (incometax.gov.in); read 25 Dec 2026; ${CA}`;
const FORM_141 = (line: string) =>
	`Form 141, s.393(1) Table Sl. No. ${line}: its own challan-cum-statement for each payee (traces.tdscpc.gov.in, form-no-141.pdf, read 25 Dec 2026); ${CA}`;

/** One line for the TDS sections of these keys (RS-TDS), from the tax year 2026-27. */
const challanLine = (
	keys: readonly string[],
	code: string,
	name: string,
	source: string,
	companyPan: string | null = COMPANY_PAN,
): TaxRuleEntry[] =>
	keys.map((key) =>
		entry({
			key,
			code,
			name,
			from: ACT_2025_FROM,
			testedOn: 'credit_or_payment',
			challan: { companyPan },
			source,
		}),
	);

/**
 * Which line of section 393 the TDS of each section of RS-TDS stands on, by the section code the challan (ITNS 281N)
 * and the quarter's return (Form 140) ask for: rent of a building is 1009 and rent of plant 1008, though both are
 * section 393. TDS on company payees goes on a challan apart from everyone else's (`companyPan`). Before this Act the
 * section itself was the code, so an earlier day has no entry and its TDS stands on its section. The lines paid with a
 * Form 141 have no section code of their own and are named by their line of the table.
 */
export const TDS_CHALLAN_LINES: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		...challanLine(
			['contractor_individual_payment', 'contractor_individual_year'],
			'1023',
			'Contractor, individual or HUF',
			FORM_140('s.393(1) Table Sl. No. 6(i).D(a)'),
			// An individual or a family is never a company: one challan.
			null,
		),
		...challanLine(
			['contractor_other_payment', 'contractor_other_year'],
			'1024',
			'Contractor, others',
			FORM_140('s.393(1) Table Sl. No. 6(i).D(b)'),
		),
		...challanLine(
			['technical_fees'],
			'1026',
			'Fees for technical services',
			FORM_140('s.393(1) Table Sl. No. 6(iii).D(a)'),
		),
		...challanLine(
			['professional_fees'],
			'1027',
			'Fees for professional services',
			FORM_140('s.393(1) Table Sl. No. 6(iii).D(b)'),
		),
		...challanLine(
			['rent_plant'],
			'1008',
			'Rent of plant, machinery or equipment',
			FORM_140('s.393(1) Table Sl. No. 2(ii).D(a)'),
		),
		...challanLine(
			['rent_building'],
			'1009',
			'Rent of land, a building or furniture',
			FORM_140('s.393(1) Table Sl. No. 2(ii).D(b)'),
		),
		...challanLine(['commission'], '1006', 'Commission or brokerage', FORM_140('s.393(1) Table Sl. No. 1(ii)')),
		...challanLine(
			['interest_other'],
			'1022',
			'Interest other than on securities',
			FORM_140('s.393(1) Table Sl. No. 5(iii)'),
		),
		...challanLine(['purchase_of_goods'], '1031', 'Purchase of goods', FORM_140('s.393(1) Table Sl. No. 8(ii)')),
		...challanLine(
			['partner_payments'],
			'1067',
			'Salary, interest and commission to partners',
			FORM_140('s.393(3) Table Sl. No. 7'),
		),
		...challanLine(
			['contract_fees_commission_by_individual'],
			'6(ii)',
			'Contract work, fees or commission paid by an individual (Form 141)',
			FORM_141('6(ii)'),
			null,
		),
		...challanLine(['rent_by_individual'], '2(i)', 'Rent paid by an individual (Form 141)', FORM_141('2(i)'), null),
		...challanLine(
			['immovable_property_purchase'],
			'3(i)',
			'Buying immovable property (Form 141)',
			FORM_141('3(i)'),
			null,
		),
	],
};
