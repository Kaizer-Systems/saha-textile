import type {
	BusinessKind,
	ChartTemplateGroup,
	ChartTemplateLedger,
	ReportLine,
	ReportSource,
	ReportTemplateContent,
	TaxRuleEntry,
	TaxRuleSetContent,
} from '@saha-textile/contracts';

import { EINVOICE_TURNOVER, GSTR9C_TURNOVER, GSTR9_TURNOVER } from '../company/registration-limits';
import { dayBefore } from '../days/days';
import { COMMISSION_LEDGERS, PAYROLL_EXPENSE_ROLES } from './first-use-roles';

/**
 * The starter packs authored for every kind of business (accounts templates plan T8, AT-D1): what each kind's chart adds
 * to the shared one, the TDS sections and limits rule sets (AT5b, AT5c), and the statements of the plan's matrix as
 * report templates. Everything here is marked for the CA's review (AT-D6) and reaches a company only as an update a
 * person installs (AT-D5). Section numbers, rates and limits follow the sources named on each entry and are to be
 * confirmed by the CA before go-live.
 */

const group = (key: string, name: string, nature: ChartTemplateGroup['nature'], parentKey: string | null = null) => ({
	key,
	name,
	parentKey,
	nature,
	tradingAccount: false,
	roles: [key],
});
const ledger = (key: string, name: string, groupKey: string, source = ''): ChartTemplateLedger => ({
	key,
	name,
	groupKey,
	handPosting: true,
	roles: [key],
	ruleSetCode: null,
	source,
});

const PARTNER_RULES =
	'Income-tax Act 2025 (from 1 Apr 2026; earlier s.40(b) of the 1961 Act): interest up to 12% simple and remuneration to working partners within the book-profit limit, when the deed allows; to be confirmed by the CA.';
const SCHEDULE_III = 'Companies Act 2013, Schedule III Division I; to be confirmed by the CA.';

const partnerItems = (rules = PARTNER_RULES) => ({
	groups: [group('appropriation', 'Profit and loss appropriation', 'expense')],
	ledgers: [
		ledger('drawings', "Partners' drawings", 'partners_current'),
		ledger('loans_from_partners', 'Loans from partners', 'unsecured_loans'),
		ledger('interest_on_partners_capital', "Interest on partners' capital", 'appropriation', rules),
		ledger('partners_remuneration', "Partners' remuneration", 'appropriation', rules),
	],
});
/** Version 4 of a firm's and an LLP's chart (brief 25 YC3): the ledgers Year close's sharing posts to. */
export const FIRM_SHARE_LEDGERS: ChartTemplateLedger[] = [
	ledger('partners_profit_share', 'Share of profit to partners', 'appropriation', PARTNER_RULES),
	ledger(
		'tds_payable_partners',
		'TDS payable on partners (194T)',
		'duties_and_taxes',
		'Income-tax Act 1961 s.194T (from 1 Apr 2025; 2025 Act s.393); to be confirmed by the CA.',
	),
];
export const FIRM_SHARE_SOURCE = `Adds the share of profit and TDS on partners, as Year close posts them. ${PARTNER_RULES}`;

const companyItems = () => ({
	groups: [group('deferred_tax', 'Deferred tax liabilities (net)', 'liability')],
	ledgers: [
		ledger('securities_premium', 'Securities premium', 'reserves_and_surplus', SCHEDULE_III),
		ledger('general_reserve', 'General reserve', 'reserves_and_surplus', SCHEDULE_III),
		ledger('dividend_payable', 'Dividend payable', 'current_liabilities', SCHEDULE_III),
		ledger('provision_for_income_tax', 'Provision for income tax', 'provisions', SCHEDULE_III),
		ledger(
			'deferred_tax_liability',
			'Deferred tax liability',
			'deferred_tax',
			'AS 22, Taxes on income; to be confirmed by the CA.',
		),
		ledger('income_tax_expense', 'Tax expense', 'indirect_expenses', SCHEDULE_III),
		ledger('directors_sitting_fees', "Directors' sitting fees", 'indirect_expenses', SCHEDULE_III),
		ledger('loans_from_directors', 'Loans from directors', 'unsecured_loans', SCHEDULE_III),
		ledger(
			'csr_expense',
			'Corporate social responsibility',
			'indirect_expenses',
			'Companies Act 2013 s.135 (when it applies); to be confirmed by the CA.',
		),
	],
});

/** What each kind's chart gains in its next version, on top of the shared chart (the plan's matrix). */
export const KIND_PACKS: Record<BusinessKind, { groups: ChartTemplateGroup[]; ledgers: ChartTemplateLedger[] }> = {
	proprietorship: {
		groups: [],
		ledgers: [
			ledger(
				'interest_on_capital',
				'Interest on capital',
				'indirect_expenses',
				'Optional; for a proprietor it is not a deductible expense; to be confirmed by the CA.',
			),
			ledger('loans_from_family', "Loans from the proprietor's family", 'unsecured_loans'),
		],
	},
	partnership: partnerItems(),
	llp: {
		groups: [...partnerItems().groups, group('reserves_and_surplus', 'Reserves and surplus', 'equity')],
		ledgers: partnerItems(
			'LLP Act 2008 and the LLP agreement; ICAI Guidance Note on LLP financial statements; to be confirmed by the CA.',
		).ledgers,
	},
	private_limited_opc: companyItems(),
	private_limited: companyItems(),
};

/** A ledger interest or a fee is booked to, which can need TDS: it names the TDS rule set beside its source. */
const withTds = (key: string, name: string, source: string): ChartTemplateLedger => ({
	...ledger(key, name, 'indirect_expenses', source),
	ruleSetCode: 'RS-TDS',
});
const LENDER_TDS = 'TDS on interest applies when the business has to deduct it';

/**
 * CH-COMMON v14 (audit F-11): the expense heads almost every shop books to and the starting chart lacked, so a bill for
 * electricity or the auditor no longer goes to a head that is not its own.
 */
export const COMMON_EXPENSE_LEDGERS: ChartTemplateLedger[] = [
	ledger('electricity', 'Electricity', 'indirect_expenses'),
	ledger('telephone_internet', 'Telephone and internet', 'indirect_expenses'),
	ledger('repairs_maintenance', 'Repairs and maintenance', 'indirect_expenses'),
	withTds('audit_fees', 'Audit fees', 'Fees for professional services (RS-TDS); to be confirmed by the CA.'),
	withTds(
		'interest_on_loans',
		'Interest on loans',
		`${LENDER_TDS} (a bank is paid in full); to be confirmed by the CA.`,
	),
];

/**
 * Audit F-11: interest on money the owners' own people lend, kept apart from interest on capital and from a bank's
 * loan, beside the kind's own loan ledger. One per kind, as each kind's pack names its lenders.
 */
export const OWNERS_LOAN_INTEREST: Record<BusinessKind, ChartTemplateLedger> = {
	proprietorship: withTds(
		'interest_on_family_loans',
		"Interest on loans from the proprietor's family",
		`An expense of the business, unlike interest on the proprietor's own capital; ${LENDER_TDS}; to be confirmed by the CA.`,
	),
	partnership: withTds(
		'interest_on_partners_loans',
		'Interest on loans from partners',
		`Counted with interest on capital for the limit on interest to a partner (RS-PARTNERS); ${LENDER_TDS}; to be confirmed by the CA.`,
	),
	llp: withTds(
		'interest_on_partners_loans',
		'Interest on loans from partners',
		`Counted with interest on contribution for the limit on interest to a partner (RS-PARTNERS); ${LENDER_TDS}; to be confirmed by the CA.`,
	),
	private_limited_opc: withTds(
		'interest_on_directors_loans',
		'Interest on loans from directors',
		`${SCHEDULE_III} ${LENDER_TDS}.`,
	),
	private_limited: withTds(
		'interest_on_directors_loans',
		'Interest on loans from directors',
		`${SCHEDULE_III} ${LENDER_TDS}.`,
	),
};

/* ---------------------------------------------------------------------------------------------- */
/* TDS sections (AT5b) and limits (AT5c)                                                           */
/* ---------------------------------------------------------------------------------------------- */

const ACT_1961 = 'Income-tax Act 1961';
const ACT_2025 = 'Income-tax Act 2025, s.393 table; item to be confirmed by the CA';
const OLD_UNTIL = '2026-03-31';
const NEW_FROM = '2026-04-01';

const tds = (
	key: string,
	name: string,
	code: string,
	ratePercent: number,
	limitINR: number,
	limitPer: TaxRuleEntry['limitPer'],
	from: string,
	to: string | null,
	source: string,
	kinds: BusinessKind[] | null = null,
): TaxRuleEntry => ({
	key,
	name,
	code,
	ratePercent,
	due: null,
	expenseRole: null,
	kinds,
	from,
	to,
	source,
	caReview: 'pending',
	limitINR,
	limitPer,
});

/** Each section twice: the 1961 number for the year before 1 April 2026, the 2025 Act's from then (AT5-D3). */
const bothActs = (
	key: string,
	name: string,
	oldCode: string,
	ratePercent: number,
	limitINR: number,
	limitPer: TaxRuleEntry['limitPer'],
	kinds: BusinessKind[] | null = null,
): TaxRuleEntry[] => [
	tds(`${key}_1961`, name, oldCode, ratePercent, limitINR, limitPer, '2025-04-01', OLD_UNTIL, ACT_1961, kinds),
	tds(key, name, '393', ratePercent, limitINR, limitPer, NEW_FROM, null, ACT_2025, kinds),
];

/** RS-TDS v1: the TDS sections a textile retailer meets most, with the limits from 1 April 2025. */
export const TDS_SECTIONS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'tds',
	entries: [
		// Two limits on one section are two entries (AT5-D2).
		...bothActs('contractor_individual_payment', 'Contractor, individual or HUF', '194C', 1, 30_000, 'payment'),
		...bothActs('contractor_individual_year', 'Contractor, individual or HUF', '194C', 1, 100_000, 'year'),
		...bothActs('contractor_other_payment', 'Contractor, others', '194C', 2, 30_000, 'payment'),
		...bothActs('contractor_other_year', 'Contractor, others', '194C', 2, 100_000, 'year'),
		...bothActs('professional_fees', 'Fees for professional services', '194J', 10, 50_000, 'year'),
		...bothActs('technical_fees', 'Fees for technical services', '194J', 2, 50_000, 'year'),
		...bothActs('rent_building', 'Rent of land or a building', '194-I', 10, 50_000, 'month'),
		...bothActs('commission', 'Commission or brokerage', '194H', 2, 20_000, 'year'),
		...bothActs('partner_payments', 'Salary, interest and commission to partners', '194T', 10, 20_000, 'year', [
			'partnership',
			'llp',
		]),
		...bothActs(
			'purchase_of_goods',
			'Purchase of goods (buyer above ₹10 crore turnover)',
			'194Q',
			0.1,
			5_000_000,
			'year',
		),
	],
};

const limit = (
	key: string,
	name: string,
	limitINR: number,
	limitPer: TaxRuleEntry['limitPer'],
	from: string,
	source: string,
	kinds: BusinessKind[] | null = null,
): TaxRuleEntry => tds(key, name, '', 0, limitINR, limitPer, from, null, source, kinds);

/** RS-LIMITS v1: the turnover and amount limits the books and returns check against. */
export const LIMITS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'limits',
	entries: [
		limit(
			'tax_audit_turnover',
			'Tax audit: turnover in the year',
			10_000_000,
			'year',
			NEW_FROM,
			'Income-tax Act 2025 s.63 (earlier 1961 s.44AB); to be confirmed by the CA.',
		),
		limit(
			'tax_audit_turnover_low_cash',
			'Tax audit: turnover when cash receipts and payments are each within 5%',
			100_000_000,
			'year',
			NEW_FROM,
			'Income-tax Act 2025 s.63 (earlier 1961 s.44AB); to be confirmed by the CA.',
		),
		limit(
			'cash_payment_one_person',
			'Cash paid to one person in a day (above it, the expense is not allowed)',
			10_000,
			'payment',
			NEW_FROM,
			'Income-tax Act 2025 (earlier 1961 s.40A(3)); to be confirmed by the CA.',
		),
		limit(
			'llp_audit_turnover',
			'LLP audit: turnover',
			4_000_000,
			'year',
			'2009-04-01',
			'LLP Rules 2009 rule 24(8)',
			['llp'],
		),
		limit(
			'llp_audit_contribution',
			'LLP audit: contribution',
			2_500_000,
			null,
			'2009-04-01',
			'LLP Rules 2009 rule 24(8)',
			['llp'],
		),
		// The registration limits live beside their checks (company/registration-limits.ts), with the same figures.
		EINVOICE_TURNOVER,
		GSTR9_TURNOVER,
		GSTR9C_TURNOVER,
	],
};

/**
 * RS-LIMITS v2 (accounts brief O4, P): cash to a transporter in a day (s.40A(3)'s higher limit) and cash received from
 * one person (s.269ST: two lakh or more in a day, for one transaction or one occasion, is not allowed).
 */
export const LIMITS_V2: TaxRuleSetContent = {
	...LIMITS,
	entries: [
		...LIMITS.entries,
		limit(
			'cash_payment_transporter',
			'Cash paid to a transporter of goods in a day (above it, the expense is not allowed)',
			35_000,
			'payment',
			NEW_FROM,
			'Income-tax Act 2025 (earlier 1961 s.40A(3A) and rule 6DD); to be confirmed by the CA.',
		),
		limit(
			'cash_receipt_one_person',
			'Cash received from one person in a day, for one sale or one occasion (two lakh or more is not allowed)',
			200_000,
			'payment',
			NEW_FROM,
			'Income-tax Act 2025 (earlier 1961 s.269ST); to be confirmed by the CA.',
		),
	],
};

/** One GST due-date rule of RS-DUE. */
const dueRule = (
	key: string,
	name: string,
	due: NonNullable<TaxRuleEntry['due']>,
	source: string,
	from = '2017-07-01',
): TaxRuleEntry => ({
	key,
	name,
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	from,
	to: null,
	source,
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due,
});

/**
 * RS-TDS-DUE v1 (owner lock 12 Dec 2026: no law value in code): when a month's TDS is paid by challan, when a quarter's
 * TDS return (24Q, 26Q) is filed, and by when a TAN is applied for after the first deduction. Each rule is entered once
 * for the 1961 Act's rules (to 31 March 2026) and once for the Income-tax Act 2025's (from 1 April 2026), each with its
 * source, so a change in either is a new entry.
 */
const tdsDue = (
	key: string,
	name: string,
	due: Omit<NonNullable<TaxRuleEntry['due']>, 'scheme' | 'states' | 'period'>,
	source: string,
	from: string,
	to: string | null,
): TaxRuleEntry => ({
	...dueRule(key, name, { scheme: null, states: [], period: null, ...due }, source, from),
	to,
});
const ACT_1961_TO = '2026-03-31';
const RULES_2026 = 'Income-tax Act 2025 and the Income-tax Rules 2026, as before; to be confirmed by the CA.';
const tdsDueRules = (suffix: string, from: string, to: string | null, source: (rule: string) => string) => [
	tdsDue(
		`tds_payment_${suffix}`,
		"A month's TDS, paid by challan by the 7th of the next month",
		{ returnType: 'TDS-PAYMENT', day: 7, monthsAfter: 1 },
		source('rule 30(2)(b)'),
		from,
		to,
	),
	tdsDue(
		`tds_payment_march_${suffix}`,
		"March's TDS, paid by challan by 30 April",
		{ returnType: 'TDS-PAYMENT', day: 30, monthsAfter: 1, months: [3] },
		source('rule 30(2)(a)'),
		from,
		to,
	),
	tdsDue(
		`tds_return_${suffix}`,
		"A quarter's TDS return (24Q, 26Q), by the last day of the month after the quarter",
		{ returnType: 'TDS-RETURN', day: 31, monthsAfter: 1, months: [6, 9, 12] },
		source('rule 31A(2)'),
		from,
		to,
	),
	tdsDue(
		`tds_return_q4_${suffix}`,
		"The January–March quarter's TDS return, by 31 May",
		{ returnType: 'TDS-RETURN', day: 31, monthsAfter: 2, months: [3] },
		source('rule 31A(2)'),
		from,
		to,
	),
	tdsDue(
		`tan_apply_${suffix}`,
		'Apply for a TAN within one month from the end of the month tax was first deducted',
		{ returnType: 'TAN-APPLY', day: 31, monthsAfter: 1, fromPeriodEnd: true },
		source('rule 114A(1), s.203A'),
		from,
		to,
	),
];
export const TDS_DUE_DATES: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'dueDates',
	entries: [
		...tdsDueRules(
			'1961',
			'2010-04-01',
			ACT_1961_TO,
			(rule) => `Income-tax Rules 1962 ${rule}; to be confirmed by the CA.`,
		),
		...tdsDueRules('2025', NEW_FROM, null, () => RULES_2026),
	],
};

/** A rule of the Income-tax Rules 2026 as the department's own page gives it. */
const rule2026 = (rule: string, page: string) =>
	`Income-tax Rules 2026 rule ${rule} (wm.incometaxindia.gov.in/w/${page}, read 25 Dec 2026); to be confirmed by the CA.`;
/** The quarterly return's days under the 2026 Rules, as the department's two sites give them. */
const RETURN_2026 =
	'Income-tax Act 2025, Form 140 (incometax.gov.in, Form 140 user manual) and TRACES general TDS FAQ Q13 (31 July, 31 October, 31 January, 31 May), read 25 Dec 2026; to be confirmed by the CA.';
/** Thirty days from the end of the month, for the sections (keys of RS-TDS) that are paid with a form of their own. */
const thirtyDays = (key: string, name: string, sections: string[], source: string, from: string, to: string | null) =>
	tdsDue(
		key,
		name,
		{ returnType: 'TDS-PAYMENT', day: 30, monthsAfter: 1, daysAfter: 30, sections },
		source,
		from,
		to,
	);
const traces = (section: string, page: string) =>
	`Section ${section}: thirty days from the end of the month of deduction (traces61contents.tdscpc.gov.in/en/${page}, read 25 Dec 2026); to be confirmed by the CA.`;
/** The first day RS-TDS keeps the sections an individual pays without a TAN from. */
const OWN_FORM_FROM = '2021-04-01';

/**
 * RS-TDS-DUE v2: TDS on property, and on rent, contract work, fees and commission paid by someone with no other TDS duty,
 * is paid within thirty days from the end of the month it was deducted in, March's too, on a form of its own (26QB,
 * 26QC, 26QD; Form 141 from 1 April 2026), not by the 7th. From 1 April 2026 a TAN is applied for before the deduction,
 * or within thirty days from the end of its month: for December, 30 January. The rest is as in v1, the entries from
 * 1 April 2026 with the rule and page they were read on.
 */
export const TDS_DUE_DATES_V2: TaxRuleSetContent = {
	...TDS_DUE_DATES,
	entries: [
		...tdsDueRules(
			'1961',
			'2010-04-01',
			ACT_1961_TO,
			(rule) => `Income-tax Rules 1962 ${rule}; to be confirmed by the CA.`,
		),
		thirtyDays(
			'tds_payment_property_1961',
			'TDS on buying immovable property (Form 26QB), within thirty days from the end of the month',
			['immovable_property_purchase'],
			traces('194-IA, rule 30(2A)', 'faq-taxpayer-property-general.html, Q5'),
			OWN_FORM_FROM,
			ACT_1961_TO,
		),
		thirtyDays(
			'tds_payment_rent_by_individual_1961',
			'TDS on rent paid by an individual (Form 26QC), within thirty days from the end of the month',
			['rent_by_individual'],
			traces('194-IB', 'faq-taxpayer-Form%2026QC.html, Q5'),
			OWN_FORM_FROM,
			ACT_1961_TO,
		),
		thirtyDays(
			'tds_payment_contract_by_individual_1961',
			'TDS on contract work, fees or commission paid by an individual (Form 26QD), within thirty days from the end of the month',
			['contract_fees_commission_by_individual'],
			traces('194M', 'faq-taxpayer-26QD-general.html, Q6'),
			OWN_FORM_FROM,
			ACT_1961_TO,
		),
		tdsDue(
			'tds_payment_2025',
			"A month's TDS, paid by challan by the 7th of the next month",
			{ returnType: 'TDS-PAYMENT', day: 7, monthsAfter: 1 },
			rule2026('218(2)', 'rule-218-1'),
			NEW_FROM,
			null,
		),
		tdsDue(
			'tds_payment_march_2025',
			"March's TDS, paid by challan by 30 April",
			{ returnType: 'TDS-PAYMENT', day: 30, monthsAfter: 1, months: [3] },
			rule2026('218(2)', 'rule-218-1'),
			NEW_FROM,
			null,
		),
		thirtyDays(
			'tds_payment_form_141_2025',
			'TDS on property, and on rent, contract work, fees or commission paid by an individual (Form 141), within thirty days from the end of the month, March too',
			['immovable_property_purchase', 'rent_by_individual', 'contract_fees_commission_by_individual'],
			rule2026(
				'218(3), for s.393(1) Table Sl. No. 2(i), 3(i) and 6(ii), whatever sub-rule (2) says',
				'rule-218-1',
			),
			NEW_FROM,
			null,
		),
		tdsDue(
			'tds_return_2025',
			"A quarter's TDS return (24Q, 26Q), by the last day of the month after the quarter",
			{ returnType: 'TDS-RETURN', day: 31, monthsAfter: 1, months: [6, 9, 12] },
			RETURN_2026,
			NEW_FROM,
			null,
		),
		tdsDue(
			'tds_return_q4_2025',
			"The January–March quarter's TDS return, by 31 May",
			{ returnType: 'TDS-RETURN', day: 31, monthsAfter: 2, months: [3] },
			RETURN_2026,
			NEW_FROM,
			null,
		),
		tdsDue(
			'tan_apply_2025',
			'Apply for a TAN before the first deduction, or within thirty days from the end of its month',
			{ returnType: 'TAN-APPLY', day: 30, monthsAfter: 1, daysAfter: 30 },
			rule2026('216(4)', 'rule-216-1'),
			NEW_FROM,
			null,
		),
	],
};

/** QRMP States whose GSTR-3B falls due on the 22nd (the rest on the 24th), by GST State code. */
export const QRMP_22ND_STATES = ['22', '23', '24', '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37'];

/**
 * RS-DUE v1: when GST returns fall due. Changed by CBIC notification (and extended for single months), so kept as data:
 * a month's extension is added as an entry with its `period`.
 */
export const DUE_DATES: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'dueDates',
	entries: [
		dueRule(
			'gstr1_monthly',
			'GSTR-1, monthly filers',
			{ returnType: 'GSTR-1', scheme: 'monthly', day: 11, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 59(1); to be confirmed by the CA.',
		),
		dueRule(
			'gstr1_qrmp',
			'GSTR-1, quarterly (QRMP), for the quarter',
			{ returnType: 'GSTR-1', scheme: 'qrmp', day: 13, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 59(1) second proviso; to be confirmed by the CA.',
			'2021-01-01',
		),
		dueRule(
			'gstr3b_monthly',
			'GSTR-3B, monthly filers',
			{ returnType: 'GSTR-3B', scheme: 'monthly', day: 20, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 61(5); to be confirmed by the CA.',
		),
		dueRule(
			'gstr3b_qrmp_22',
			'GSTR-3B, quarterly (QRMP), States due on the 22nd',
			{ returnType: 'GSTR-3B', scheme: 'qrmp', day: 22, monthsAfter: 1, states: QRMP_22ND_STATES, period: null },
			'CGST Rules 2017 rule 61(5) proviso; Notification 01/2020-Central Tax; to be confirmed by the CA.',
			'2021-01-01',
		),
		dueRule(
			'gstr3b_qrmp_24',
			'GSTR-3B, quarterly (QRMP), every other State (24th)',
			{ returnType: 'GSTR-3B', scheme: 'qrmp', day: 24, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 61(5) proviso; Notification 01/2020-Central Tax; to be confirmed by the CA.',
			'2021-01-01',
		),
		dueRule(
			'gstr9_annual',
			'GSTR-9, annual return (from the year’s last month, March)',
			{ returnType: 'GSTR-9', scheme: null, day: 31, monthsAfter: 9, states: [], period: null },
			'CGST Act 2017 s.44 and CGST Rules 2017 rule 80; to be confirmed by the CA.',
		),
	],
};

/**
 * RS-DUE v2 (25 Nov 2026, owner: build composition, QRMP and ISD): v1's rules and the other taxpayers' returns.
 */
export const DUE_DATES_V2: TaxRuleSetContent = {
	...DUE_DATES,
	entries: [
		...DUE_DATES.entries,
		dueRule(
			'iff_qrmp',
			'IFF, quarterly filers, first two months of a quarter (optional)',
			{ returnType: 'IFF', scheme: 'qrmp', day: 13, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 59(2); to be confirmed by the CA.',
			'2021-01-01',
		),
		dueRule(
			'pmt06_qrmp',
			'PMT-06, quarterly filers, first two months of a quarter',
			{ returnType: 'PMT-06', scheme: 'qrmp', day: 25, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 61A; to be confirmed by the CA.',
			'2021-01-01',
		),
		dueRule(
			'cmp08_quarter',
			'CMP-08, composition, for the quarter',
			{ returnType: 'CMP-08', scheme: null, day: 18, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 62(1)(i); to be confirmed by the CA.',
			'2019-04-01',
		),
		dueRule(
			'gstr4_annual',
			'GSTR-4, composition, for the year (from March)',
			{ returnType: 'GSTR-4', scheme: null, day: 30, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 62(1)(ii), from 2021-22; to be confirmed by the CA.',
			'2022-04-01',
		),
		dueRule(
			'gstr6_monthly',
			'GSTR-6, input service distributor',
			{ returnType: 'GSTR-6', scheme: null, day: 13, monthsAfter: 1, states: [], period: null },
			'CGST Rules 2017 rule 65; to be confirmed by the CA.',
		),
	],
};

/** The first day of 2024-25, the first financial year whose GSTR-4 has until 30 June. */
const GSTR4_BY_JUNE_FROM = '2024-04-01';

/**
 * RS-DUE v3 (26 Dec 2026): v2's rules, with GSTR-4 due on 30 June after the year from 2024-25 on, and on 30 April for
 * the years before it (rule 62(1), its proviso put in by Notification 12/2024-Central Tax of 10 July 2024).
 */
export const DUE_DATES_V3: TaxRuleSetContent = {
	...DUE_DATES_V2,
	entries: DUE_DATES_V2.entries.flatMap((entry): TaxRuleEntry[] =>
		entry.key === 'gstr4_annual'
			? [
					{ ...entry, to: dayBefore(GSTR4_BY_JUNE_FROM) },
					dueRule(
						entry.key,
						entry.name,
						{ returnType: 'GSTR-4', scheme: null, day: 30, monthsAfter: 3, states: [], period: null },
						'CGST Rules 2017 rule 62(1) proviso, inserted by Notification 12/2024-Central Tax, for 2024-25 onwards; to be confirmed by the CA.',
						GSTR4_BY_JUNE_FROM,
					),
				]
			: [entry],
	),
};

/* ---------------------------------------------------------------------------------------------- */
/* Statements (AT6)                                                                                */
/* ---------------------------------------------------------------------------------------------- */

const groups = (...keys: string[]): ReportSource[] => keys.map((key) => ({ kind: 'group', key }));
const ledgers = (...keys: string[]): ReportSource[] => keys.map((key) => ({ kind: 'ledger', key }));
const line = (key: string, label: string, parentKey: string | null, sources: ReportSource[] = []): ReportLine => ({
	key,
	label,
	parentKey,
	sources,
});
const report = (lines: ReportLine[], level: ReportTemplateContent['level'] = null): ReportTemplateContent => ({
	kind: 'report',
	columns: 'thisAndLast',
	notes: true,
	level,
	lines,
});

/** The year's income and expense groups every chart has (the profit for the year, before appropriation). */
const PROFIT = groups('sales_accounts', 'direct_incomes', 'indirect_incomes', 'direct_expenses', 'indirect_expenses');

const assetLines = (): ReportLine[] => [
	line('assets', 'Assets', null),
	line('fixed_assets', 'Property, plant and equipment', 'assets', groups('fixed_assets')),
	line('investments', 'Investments', 'assets', groups('investments')),
	line('inventories', 'Inventories', 'assets', groups('stock_in_hand')),
	line('trade_receivables', 'Trade receivables', 'assets', groups('sundry_debtors')),
	line('cash_and_bank', 'Cash and bank balances', 'assets', groups('cash_in_hand', 'bank_accounts')),
	line('loans_and_advances', 'Loans and advances', 'assets', groups('loans_and_advances')),
	line('other_current_assets', 'Other current assets', 'assets', [
		...ledgers('gateway_clearing', 'upi_card_clearing', 'cod_receivable'),
		...groups('branch_divisions'),
	]),
];
const liabilityLines = (parent: string): ReportLine[] => [
	line('borrowings', 'Borrowings', parent, groups('secured_loans', 'unsecured_loans', 'bank_od')),
	line('trade_payables', 'Trade payables', parent, groups('sundry_creditors')),
	line('other_current_liabilities', 'Other current liabilities', parent, [
		...ledgers('customer_advances'),
		...groups('duties_and_taxes', 'suspense_account'),
	]),
	line('provisions', 'Provisions', parent, groups('provisions')),
];

/** Non-corporate profit and loss (ICAI guidance note), for a proprietorship and a firm. */
export const NCE_PROFIT_AND_LOSS = report(
	[
		line('income', 'Income', null),
		line('revenue', 'Revenue from operations', 'income', groups('sales_accounts', 'direct_incomes')),
		line('other_income', 'Other income', 'income', groups('indirect_incomes')),
		line('expenses', 'Expenses', null),
		line('direct', 'Cost of goods sold and direct expenses', 'expenses', groups('direct_expenses')),
		line('other_expenses', 'Other expenses', 'expenses', groups('indirect_expenses')),
		line('profit', 'Profit (loss) for the year', null, PROFIT),
	],
	'auto',
);

/** Non-corporate balance sheet for a proprietorship: the owner's funds with the year's profit. */
export const NCE_BALANCE_SHEET_PROPRIETORSHIP = report(
	[
		line('funds_and_liabilities', "Owner's funds and liabilities", null),
		line('owners_funds', "Owner's funds", 'funds_and_liabilities', groups('capital_account')),
		line('year_profit', 'Profit (loss) for the year', 'owners_funds', PROFIT),
		...liabilityLines('funds_and_liabilities'),
		...assetLines(),
	],
	'auto',
);

/** Non-corporate balance sheet for a firm: partners' capital and current accounts, the year's profit after appropriation. */
export const NCE_BALANCE_SHEET_FIRM = report(
	[
		line('funds_and_liabilities', "Partners' funds and liabilities", null),
		line('partners_capital', "Partners' capital accounts", 'funds_and_liabilities', groups('capital_account')),
		line('partners_current', "Partners' current accounts", 'funds_and_liabilities', groups('partners_current')),
		line('year_profit', 'Profit (loss) for the year, after appropriation', 'funds_and_liabilities', [
			...PROFIT,
			...groups('appropriation'),
		]),
		...liabilityLines('funds_and_liabilities'),
		...assetLines(),
	],
	'auto',
);

/** A firm's (and an LLP's) profit and loss appropriation account. */
export const APPROPRIATION = report([
	line('net_profit', 'Net profit for the year', null, PROFIT),
	line('interest', "Interest on partners' capital", null, ledgers('interest_on_partners_capital')),
	line('remuneration', "Partners' remuneration", null, ledgers('partners_remuneration')),
	line('to_partners', 'Share of profit to partners', null, [...PROFIT, ...groups('appropriation')]),
]);

const roles = (...keys: string[]): ReportSource[] => keys.map((key) => ({ kind: 'role', key }));

/**
 * Version 2 (brief 25 YC3): once Year close shares the profit through the appropriation ledgers, the share of profit is
 * its own line and the balance carried to the balance sheet is what is left unshared.
 */
export const APPROPRIATION_V2 = report([
	line('net_profit', 'Net profit for the year', null, PROFIT),
	line('interest', "Interest on partners' capital", null, roles('interest_on_partners_capital')),
	line('remuneration', "Partners' remuneration", null, roles('partners_remuneration')),
	line('to_partners', 'Share of profit to partners', null, roles('partners_profit_share')),
	line('balance', 'Balance carried to the balance sheet', null, [...PROFIT, ...groups('appropriation')]),
]);

/**
 * Version 2 of a balance sheet (owner, 29 Nov 2026): the same lines, with the wallet's ledger read under other
 * current liabilities, next to customer advances. Version 1 stays exactly as installed.
 */
export function withWalletLine(sheet: ReportTemplateContent): ReportTemplateContent {
	return {
		...sheet,
		lines: sheet.lines.map((l) =>
			l.key === 'other_current_liabilities'
				? { ...l, sources: [...l.sources, { kind: 'ledger' as const, key: 'customer_wallet' }] }
				: l,
		),
	};
}
const WALLET_LINE =
	'Adds the shop wallet balances under other current liabilities (owner, 29 Nov 2026); to be confirmed by the CA.';

/**
 * Version 3 of a balance sheet (30 Nov 2026): the customer's wallet read by its role, so a wallet ledger made at first use is
 * found too (version 2 read it by the starting chart's key only), and what payment gateways hold in disputes under
 * other current assets. Versions 1 and 2 stay exactly as installed.
 */
export function withWalletAndDisputes(sheet: ReportTemplateContent): ReportTemplateContent {
	return {
		...sheet,
		lines: sheet.lines.map((l) => {
			if (l.key === 'other_current_liabilities')
				return { ...l, sources: [...l.sources, { kind: 'role' as const, key: 'customer_wallet' }] };
			if (l.key === 'other_current_assets')
				return { ...l, sources: [...l.sources, { kind: 'role' as const, key: 'gateway_dispute_held' }] };
			return l;
		}),
	};
}
const DISPUTES_LINE =
	'Reads the shop wallet by its role, and adds what payment gateways hold in disputes under other current assets (30 Nov 2026); to be confirmed by the CA.';
const disputesVersion = (sheet: ReportTemplateContent) => ({
	content: withWalletAndDisputes(sheet),
	source: DISPUTES_LINE,
	validFrom: '2026-11-30',
});

/**
 * Version 4 of a balance sheet (brief 26 revision 8, owner 30 Nov 2026): each payment gateway's own clearing under
 * other current assets, beside the shared one that payments taken before still clear from. Versions 1 to 3 stay.
 */
export function withGatewayClearings(sheet: ReportTemplateContent): ReportTemplateContent {
	return {
		...sheet,
		lines: sheet.lines.map((l) =>
			l.key === 'other_current_assets'
				? {
						...l,
						sources: [
							...l.sources,
							...roles(
								'gateway_clearing_ccavenue',
								'gateway_clearing_razorpay',
								'gateway_clearing_paypal',
							),
						],
					}
				: l,
		),
	};
}
const GATEWAYS_LINE =
	"Adds each payment gateway's own clearing under other current assets (brief 26 revision 8, 30 Nov 2026); to be confirmed by the CA.";
const gatewaysVersion = (sheet: ReportTemplateContent) => ({
	content: withGatewayClearings(withWalletAndDisputes(sheet)),
	source: GATEWAYS_LINE,
	validFrom: '2026-12-01',
});

/**
 * Version 5 of a balance sheet (brief 26 revision 9, F7): the group Money on its way to the bank under other current
 * assets, listed ledger by ledger, and every payment method's clearing by its role (one made before the group arrived
 * sits in current assets). Versions 1 to 4 stay.
 */
export function withMethodClearings(sheet: ReportTemplateContent): ReportTemplateContent {
	return {
		...sheet,
		lines: sheet.lines.map((l) =>
			l.key === 'other_current_assets'
				? { ...l, sources: [...l.sources, ...groups('money_on_its_way'), ...roles('payment_method_clearing')] }
				: l,
		),
	};
}
const METHODS_LINE =
	"Adds Money on its way to the bank under other current assets, ledger by ledger: each payment method's own clearing (brief 26 revision 9, 30 Nov 2026); to be confirmed by the CA.";
const methodsVersion = (sheet: ReportTemplateContent) => ({
	content: withMethodClearings(withGatewayClearings(withWalletAndDisputes(sheet))),
	source: METHODS_LINE,
	validFrom: '2026-12-01',
});

/** An LLP's balance sheet (ICAI guidance note on LLPs): partners' funds as contribution, current accounts and reserves. */
export const LLP_BALANCE_SHEET = report([
	line('funds_and_liabilities', "Partners' funds and liabilities", null),
	line('contribution', "Partners' contribution", 'funds_and_liabilities', groups('capital_account')),
	line('partners_current', "Partners' current accounts", 'funds_and_liabilities', groups('partners_current')),
	line('reserves', 'Reserves and surplus', 'funds_and_liabilities', groups('reserves_and_surplus')),
	line('year_profit', 'Profit (loss) for the year, after appropriation', 'funds_and_liabilities', [
		...PROFIT,
		...groups('appropriation'),
	]),
	...liabilityLines('funds_and_liabilities'),
	...assetLines(),
]);

/** A company's balance sheet in the Schedule III Division I order (private limited and one person company). */
export const SCHEDULE_III_BALANCE_SHEET = report([
	line('equity_and_liabilities', 'Equity and liabilities', null),
	line('share_capital', 'Share capital', 'equity_and_liabilities', groups('capital_account')),
	line('reserves', 'Reserves and surplus', 'equity_and_liabilities', [...groups('reserves_and_surplus'), ...PROFIT]),
	line(
		'long_term_borrowings',
		'Long-term borrowings',
		'equity_and_liabilities',
		groups('secured_loans', 'unsecured_loans'),
	),
	line('deferred_tax', 'Deferred tax liabilities (net)', 'equity_and_liabilities', groups('deferred_tax')),
	line('short_term_borrowings', 'Short-term borrowings', 'equity_and_liabilities', groups('bank_od')),
	line('trade_payables', 'Trade payables', 'equity_and_liabilities', groups('sundry_creditors')),
	line('other_current_liabilities', 'Other current liabilities', 'equity_and_liabilities', [
		...ledgers('customer_advances', 'dividend_payable'),
		...groups('duties_and_taxes', 'suspense_account'),
	]),
	line('short_term_provisions', 'Short-term provisions', 'equity_and_liabilities', groups('provisions')),
	...assetLines(),
]);

/** A company's statement of profit and loss in the Schedule III order. */
export const SCHEDULE_III_PROFIT_AND_LOSS = report([
	line('revenue', 'Revenue from operations', null, groups('sales_accounts', 'direct_incomes')),
	line('other_income', 'Other income', null, groups('indirect_incomes')),
	line('expenses', 'Expenses', null),
	line('cost', 'Cost of goods sold and direct expenses', 'expenses', groups('direct_expenses')),
	line('employees', 'Employee benefits expense', 'expenses', ledgers('salaries')),
	line('depreciation', 'Depreciation and amortisation', 'expenses', ledgers('depreciation')),
	line(
		'other_expenses',
		'Other expenses',
		'expenses',
		ledgers(
			'gateway_charges',
			'bank_charges',
			'rent',
			'stock_loss',
			'cash_short_over',
			'rounding_off',
			'legal_fees',
			'security_services',
			'advertising',
			'directors_remuneration',
			'directors_sitting_fees',
			'csr_expense',
		),
	),
	line('tax', 'Tax expense', 'expenses', ledgers('income_tax_expense')),
	line('profit', 'Profit (loss) for the year', null, PROFIT),
]);

/**
 * Version 2 of the company statement of profit and loss (owner, 29 Nov 2026). Version 1 lists its expense lines by
 * named ledger and missed what payroll and other work make later, so those were in the profit but on no line above
 * it. Employee benefits now also read payroll's expense heads by their roles; other expenses also read staff
 * reimbursements, composition tax, the petty expense heads, theft and counterfeit losses, transit loss and bad debts.
 * Version 1 stays exactly as installed.
 */
export const SCHEDULE_III_PROFIT_AND_LOSS_V2: ReportTemplateContent = {
	...SCHEDULE_III_PROFIT_AND_LOSS,
	lines: SCHEDULE_III_PROFIT_AND_LOSS.lines.map((l) => {
		const pay = PAYROLL_EXPENSE_ROLES;
		if (l.key === 'employees')
			return {
				...l,
				sources: [
					...l.sources,
					...roles(pay.salaries, pay.employerPf, pay.employerEsi, pay.employerLwf, pay.gratuity, pay.bonus),
				],
			};
		if (l.key === 'other_expenses')
			return {
				...l,
				sources: [
					...l.sources,
					...roles(
						pay.reimbursements,
						'composition_tax',
						'petty_expenses',
						'loss_by_theft',
						'counterfeit_loss',
						'transit_loss',
						'bad_debts',
					),
				],
			};
		return l;
	}),
};

/**
 * E9 (19 Dec 2026): what a prior-period items line reads, wherever its ledger was made: the group by its role (books set
 * up before CH-COMMON v13 have none yet, and a first-use role adds nothing until something plays it), or each ledger by
 * its role.
 */
const PRIOR_PERIOD: ReportSource[] = roles(
	'prior_period_items',
	'tax_earlier_years',
	'gst_earlier_periods',
	'tds_earlier_periods',
);
const PRIOR_PERIOD_LINE =
	'Adds Prior-period items: corrections of earlier periods from the government corrections register, on their own line with a note naming the period each belongs to (brief "Refunds, fees and draft entries", E9, 19 Dec 2026); to be confirmed by the CA.';

/**
 * Version 2 of the non-corporate profit and loss (E9): Other expenses leave the prior-period items to their own line,
 * whose note names the period each amount belongs to. Version 1 stays exactly as installed.
 */
export const NCE_PROFIT_AND_LOSS_V2: ReportTemplateContent = {
	...NCE_PROFIT_AND_LOSS,
	lines: NCE_PROFIT_AND_LOSS.lines.flatMap((l) =>
		l.key === 'other_expenses'
			? [
					{ ...l, except: PRIOR_PERIOD },
					{
						...line('prior_period', 'Prior-period items', 'expenses', PRIOR_PERIOD),
						noteRows: 'periods' as const,
					},
				]
			: [l],
	),
};

/**
 * Version 3 of the company statement of profit and loss (E9): income tax for earlier years under tax expense, GST and
 * TDS for earlier periods on a Prior-period items line with its note of periods, and interest on taxes, late fees and
 * penalties among other expenses. Versions 1 and 2 stay exactly as installed.
 */
export const SCHEDULE_III_PROFIT_AND_LOSS_V3: ReportTemplateContent = {
	...SCHEDULE_III_PROFIT_AND_LOSS_V2,
	lines: SCHEDULE_III_PROFIT_AND_LOSS_V2.lines.flatMap((l) => {
		if (l.key === 'other_expenses')
			return [
				{ ...l, sources: [...l.sources, ...roles('interest_on_taxes', 'late_fees', 'penalties')] },
				{
					...line(
						'prior_period',
						'Prior-period items',
						'expenses',
						roles('gst_earlier_periods', 'tds_earlier_periods'),
					),
					noteRows: 'periods' as const,
				},
			];
		if (l.key === 'tax') return [{ ...l, sources: [...l.sources, ...roles('tax_earlier_years')] }];
		return [l];
	}),
};

/**
 * Version 6 of a balance sheet (E10, 19 Dec 2026): the note of contingent liabilities under the layout's own title,
 * every demand under appeal less what was paid, as at the statement's day. Versions 1 to 5 stay.
 */
const contingentVersion = (sheet: ReportTemplateContent, title: string) => ({
	content: { ...withMethodClearings(withGatewayClearings(withWalletAndDisputes(sheet))), contingentNote: title },
	source: 'Adds the note of contingent liabilities: demands under appeal, less what was paid under protest (brief "Refunds, fees and draft entries", E10, 19 Dec 2026); to be confirmed by the CA.',
	validFrom: '2026-12-19',
});
const CONTINGENT = 'Contingent liabilities';
const CONTINGENT_SCH3 = 'Contingent liabilities and commitments (to the extent not provided for)';

/**
 * Version 7 of a balance sheet (audit A-25, 23 Dec 2026): the statement balances whatever ledgers the books hold.
 * Until now a line listed the ledgers and groups it reads, so every ledger made later straight under a heading (the
 * wallet, the clearings, Gift cards outstanding, one an accountant adds) needed a new version by hand, and until then
 * was on no line. Each heading's "Other" line now also takes, as a catch-all (`rest`), every ledger under its heading
 * that no other line reads: other current liabilities under Current liabilities, the borrowings line under Loans,
 * other current assets under Current assets. The line's note names each such ledger. Versions 1 to 6 stay.
 */
const rest = (...keys: string[]): ReportSource[] => keys.map((key) => ({ kind: 'rest', key }));
const CATCH_ALL: Readonly<Record<string, string>> = {
	other_current_liabilities: 'current_liabilities',
	borrowings: 'loans_liability',
	long_term_borrowings: 'loans_liability',
	other_current_assets: 'current_assets',
};
export function withCatchAlls(sheet: ReportTemplateContent): ReportTemplateContent {
	return {
		...sheet,
		lines: sheet.lines.map((l) => {
			const heading = CATCH_ALL[l.key];
			return heading ? { ...l, sources: [...l.sources, ...rest(heading)] } : l;
		}),
	};
}
const CATCH_ALL_LINE =
	'Each heading\'s "Other" line also takes every ledger under the heading that no other line reads (Gift cards outstanding and any ledger made later), named one by one in its note, so the balance sheet balances whatever ledgers the books hold (audit A-25, 23 Dec 2026); to be confirmed by the CA.';
const catchAllVersion = (sheet: ReportTemplateContent, title: string) => ({
	content: withCatchAlls(contingentVersion(sheet, title).content),
	source: CATCH_ALL_LINE,
	validFrom: '2026-12-23',
});

/**
 * Version 4 of the company statement of profit and loss (audit A-25): Other expenses also take, as a catch-all, every
 * ledger under Indirect expenses that no other line reads (input tax not claimable, sales commission, any expense
 * ledger made later), named in the line's note; the lines above it keep what they read. Versions 1 to 3 stay.
 */
export const SCHEDULE_III_PROFIT_AND_LOSS_V4: ReportTemplateContent = {
	...SCHEDULE_III_PROFIT_AND_LOSS_V3,
	lines: SCHEDULE_III_PROFIT_AND_LOSS_V3.lines.map((l) =>
		l.key === 'other_expenses' ? { ...l, sources: [...l.sources, ...rest('indirect_expenses')] } : l,
	),
};

/**
 * Version 5 of the company statement of profit and loss (Salesman and commission, decision S9, 24 Dec 2026): Employee
 * benefits expense also reads the Sales commission ledger by its role. Commission is paid to the shop's own staff
 * through payroll, so it is an employee benefit; until this version it was read only by Other expenses' catch-all, which
 * takes what no other line reads and so leaves it to this line from here on. The role is made at first use: before any
 * commission is booked it adds nothing. Versions 1 to 4 stay.
 */
export const SCHEDULE_III_PROFIT_AND_LOSS_V5: ReportTemplateContent = {
	...SCHEDULE_III_PROFIT_AND_LOSS_V4,
	lines: SCHEDULE_III_PROFIT_AND_LOSS_V4.lines.map((l) =>
		l.key === 'employees' ? { ...l, sources: [...l.sources, ...roles(COMMISSION_LEDGERS.expense.role)] } : l,
	),
};

/** The report templates the starter library ships, with the kinds each is for and its source. */
export const STARTER_REPORTS: {
	code: string;
	name: string;
	kinds: BusinessKind[];
	source: string;
	content: ReportTemplateContent;
	/** Versions after the first, each from its date (every starter report has one since E9, 19 Dec 2026). */
	later: { content: ReportTemplateContent; source: string; validFrom: string }[];
}[] = [
	{
		code: 'RP-NCE-PL',
		name: 'Profit and loss account (non-corporate)',
		kinds: ['proprietorship', 'partnership'],
		source: 'ICAI Guidance Note on Financial Statements of Non-Corporate Entities; to be confirmed by the CA.',
		content: NCE_PROFIT_AND_LOSS,
		later: [{ content: NCE_PROFIT_AND_LOSS_V2, source: PRIOR_PERIOD_LINE, validFrom: '2026-12-19' }],
	},
	{
		code: 'RP-NCE-BS-PROP',
		name: 'Balance sheet (non-corporate, proprietorship)',
		kinds: ['proprietorship'],
		source: 'ICAI Guidance Note on Financial Statements of Non-Corporate Entities; to be confirmed by the CA.',
		content: NCE_BALANCE_SHEET_PROPRIETORSHIP,
		later: [
			{ content: withWalletLine(NCE_BALANCE_SHEET_PROPRIETORSHIP), source: WALLET_LINE, validFrom: '2026-11-29' },
			disputesVersion(NCE_BALANCE_SHEET_PROPRIETORSHIP),
			gatewaysVersion(NCE_BALANCE_SHEET_PROPRIETORSHIP),
			methodsVersion(NCE_BALANCE_SHEET_PROPRIETORSHIP),
			contingentVersion(NCE_BALANCE_SHEET_PROPRIETORSHIP, CONTINGENT),
			catchAllVersion(NCE_BALANCE_SHEET_PROPRIETORSHIP, CONTINGENT),
		],
	},
	{
		code: 'RP-NCE-BS-FIRM',
		name: 'Balance sheet (non-corporate, partnership firm)',
		kinds: ['partnership'],
		source: 'ICAI Guidance Note on Financial Statements of Non-Corporate Entities; to be confirmed by the CA.',
		content: NCE_BALANCE_SHEET_FIRM,
		later: [
			{ content: withWalletLine(NCE_BALANCE_SHEET_FIRM), source: WALLET_LINE, validFrom: '2026-11-29' },
			disputesVersion(NCE_BALANCE_SHEET_FIRM),
			gatewaysVersion(NCE_BALANCE_SHEET_FIRM),
			methodsVersion(NCE_BALANCE_SHEET_FIRM),
			contingentVersion(NCE_BALANCE_SHEET_FIRM, CONTINGENT),
			catchAllVersion(NCE_BALANCE_SHEET_FIRM, CONTINGENT),
		],
	},
	{
		code: 'RP-APPROP',
		name: 'Profit and loss appropriation account',
		kinds: ['partnership', 'llp'],
		source: `${PARTNER_RULES}`,
		content: APPROPRIATION,
		later: [
			{
				content: APPROPRIATION_V2,
				source: `Adds the share of profit and the balance carried, as Year close posts them. ${PARTNER_RULES}`,
				validFrom: '2026-11-25',
			},
		],
	},
	{
		code: 'RP-LLP-BS',
		name: 'Balance sheet (LLP)',
		kinds: ['llp'],
		source: 'ICAI Guidance Note on Financial Statements of LLPs; LLP Form 8; to be confirmed by the CA.',
		content: LLP_BALANCE_SHEET,
		later: [
			{ content: withWalletLine(LLP_BALANCE_SHEET), source: WALLET_LINE, validFrom: '2026-11-29' },
			disputesVersion(LLP_BALANCE_SHEET),
			gatewaysVersion(LLP_BALANCE_SHEET),
			methodsVersion(LLP_BALANCE_SHEET),
			contingentVersion(LLP_BALANCE_SHEET, CONTINGENT),
			catchAllVersion(LLP_BALANCE_SHEET, CONTINGENT),
		],
	},
	{
		code: 'RP-LLP-PL',
		name: 'Statement of profit and loss (LLP)',
		kinds: ['llp'],
		source: 'ICAI Guidance Note on Financial Statements of LLPs; to be confirmed by the CA.',
		content: { ...NCE_PROFIT_AND_LOSS, level: null },
		later: [
			{ content: { ...NCE_PROFIT_AND_LOSS_V2, level: null }, source: PRIOR_PERIOD_LINE, validFrom: '2026-12-19' },
		],
	},
	{
		code: 'RP-SCH3-BS',
		name: 'Balance sheet (Schedule III)',
		kinds: ['private_limited', 'private_limited_opc'],
		source: SCHEDULE_III,
		content: SCHEDULE_III_BALANCE_SHEET,
		later: [
			{ content: withWalletLine(SCHEDULE_III_BALANCE_SHEET), source: WALLET_LINE, validFrom: '2026-11-29' },
			disputesVersion(SCHEDULE_III_BALANCE_SHEET),
			gatewaysVersion(SCHEDULE_III_BALANCE_SHEET),
			methodsVersion(SCHEDULE_III_BALANCE_SHEET),
			contingentVersion(SCHEDULE_III_BALANCE_SHEET, CONTINGENT_SCH3),
			catchAllVersion(SCHEDULE_III_BALANCE_SHEET, CONTINGENT_SCH3),
		],
	},
	{
		code: 'RP-SCH3-PL',
		name: 'Statement of profit and loss (Schedule III)',
		kinds: ['private_limited', 'private_limited_opc'],
		source: SCHEDULE_III,
		content: SCHEDULE_III_PROFIT_AND_LOSS,
		later: [
			{
				content: SCHEDULE_III_PROFIT_AND_LOSS_V2,
				source: `Lists payroll's expense heads under employee benefits, and the expense ledgers made later under other expenses (owner, 29 Nov 2026). ${SCHEDULE_III}`,
				validFrom: '2026-11-30',
			},
			{
				content: SCHEDULE_III_PROFIT_AND_LOSS_V3,
				source: `Adds income tax for earlier years under tax expense, a Prior-period items line for GST and TDS of earlier periods, and interest on taxes, late fees and penalties under other expenses (E9, 19 Dec 2026). ${SCHEDULE_III}`,
				validFrom: '2026-12-19',
			},
			{
				content: SCHEDULE_III_PROFIT_AND_LOSS_V4,
				source: `Other expenses also take every ledger under Indirect expenses that no other line reads, named one by one in the note, so an expense ledger made later is never in the profit and on no line above it (audit A-25, 23 Dec 2026). ${SCHEDULE_III}`,
				validFrom: '2026-12-23',
			},
			{
				content: SCHEDULE_III_PROFIT_AND_LOSS_V5,
				source: `Employee benefits expense also reads the Sales commission ledger (commission paid to the company's own staff through payroll), which Other expenses then leaves to it (Salesman and commission, 24 Dec 2026); to be confirmed by the CA. ${SCHEDULE_III}`,
				validFrom: '2026-12-24',
			},
		],
	},
];
