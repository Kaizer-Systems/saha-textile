import type { GstRegistrationTerms, TaxRuleEntry } from '@saha-textile/contracts';

/**
 * What last year's turnover sets for a GST registration (G1), as dated rule data (owner lock 12 Dec 2026: "no hard
 * coding"; second pass: `turnoverChecks`' thresholds and the special-category State list were constants). These entries
 * are part of the limits rule set (RS-LIMITS): v1 holds the e-invoice, GSTR-9 and GSTR-9C limits, v3 adds the rest. The
 * API reads the company's installed RS-LIMITS; the functions below fall back to these shipped entries when none are
 * passed (the admin form, until it reads them from the API). Kept here, beside the checks, so this folder stays whole on
 * its own (the admin imports it as `@saha-textile/core-domain/company`).
 */

const CA = 'to be confirmed by the CA.';

const limit = (
	key: string,
	name: string,
	limitINR: number,
	from: string,
	source: string,
	over: Partial<TaxRuleEntry> = {},
): TaxRuleEntry => ({
	key,
	name,
	code: '',
	ratePercent: 0,
	due: null,
	expenseRole: null,
	kinds: null,
	from,
	to: null,
	source,
	caReview: 'pending',
	limitINR,
	limitPer: 'year',
	...over,
});

/** RS-LIMITS v1's e-invoice limit (above it in any year since 2017-18: e-invoices). */
export const EINVOICE_TURNOVER = limit(
	'einvoice_turnover',
	'E-invoice: aggregate turnover in any year since 2017-18',
	50_000_000,
	'2023-08-01',
	'Notification 10/2023-Central Tax',
);
/** RS-LIMITS v1's GSTR-9 limit (above it: the annual return). */
export const GSTR9_TURNOVER = limit(
	'gstr9_turnover',
	'GSTR-9 annual return: aggregate turnover',
	20_000_000,
	'2024-04-01',
	'CGST Rules 2017 rule 80; to be confirmed by the CA.',
);
/** RS-LIMITS v1's GSTR-9C limit (above it: the reconciliation statement). */
export const GSTR9C_TURNOVER = limit(
	'gstr9c_turnover',
	'GSTR-9C reconciliation: aggregate turnover',
	50_000_000,
	'2024-04-01',
	'CGST Rules 2017 rule 80(3); to be confirmed by the CA.',
);

/** The special-category States whose composition limit is the lower one (GST State codes). */
const SPECIAL_CATEGORY_STATES = ['05', '11', '12', '13', '14', '15', '16', '17'];

/** E-invoicing's earlier limits, each ending the day before the next began (the last is RS-LIMITS v1's). */
const EINVOICE_STEPS: [number, string, string, string][] = [
	[5_000_000_000, '2020-10-01', '2020-12-31', 'Notification 61/2020-Central Tax'],
	[1_000_000_000, '2021-01-01', '2021-03-31', 'Notification 88/2020-Central Tax'],
	[500_000_000, '2021-04-01', '2022-03-31', 'Notification 05/2021-Central Tax'],
	[200_000_000, '2022-04-01', '2022-09-30', 'Notification 01/2022-Central Tax'],
	[100_000_000, '2022-10-01', '2023-07-31', 'Notification 17/2022-Central Tax'],
];

/** RS-LIMITS v3's registration limits: e-invoicing's earlier limits, e-invoices within 30 days, QRMP, composition. */
export const REGISTRATION_LIMITS_V3: TaxRuleEntry[] = [
	...EINVOICE_STEPS.map(([limitINR, from, to, source]) =>
		limit('einvoice_turnover', EINVOICE_TURNOVER.name, limitINR, from, `${source}; ${CA}`, {
			to,
			testedOn: 'year_end',
		}),
	),
	limit(
		'einvoice_30_days_turnover',
		'E-invoice reported within 30 days of its date: aggregate turnover of this or more',
		1_000_000_000,
		'2023-05-01',
		`Advisory of the GSTN, 13 April 2023 (₹100 crore and more); ${CA}`,
		{ to: '2025-03-31', testedOn: 'year_end' },
	),
	limit(
		'einvoice_30_days_turnover',
		'E-invoice reported within 30 days of its date: aggregate turnover of this or more',
		100_000_000,
		'2025-04-01',
		`Advisory of the GSTN, 5 November 2024 (₹10 crore and more, from 1 April 2025); ${CA}`,
		{ testedOn: 'year_end' },
	),
	limit(
		'qrmp_turnover',
		'Quarterly returns (QRMP): aggregate turnover up to',
		50_000_000,
		'2021-01-01',
		`CGST Rules 2017 rule 61A; Notification 84/2020-Central Tax; ${CA}`,
		{ testedOn: 'year_end' },
	),
	limit(
		'composition_turnover',
		'Composition: aggregate turnover up to',
		15_000_000,
		'2019-04-01',
		`CGST Act 2017 s.10(1); Notification 14/2019-Central Tax; ${CA}`,
		{ testedOn: 'year_end' },
	),
	limit(
		'composition_turnover_lower',
		'Composition in a special-category State: aggregate turnover up to',
		7_500_000,
		'2019-04-01',
		`CGST Act 2017 s.10(1) proviso; Notification 14/2019-Central Tax (Arunachal Pradesh, Manipur, Meghalaya, Mizoram, Nagaland, Sikkim, Tripura, Uttarakhand); ${CA}`,
		{ testedOn: 'year_end', states: SPECIAL_CATEGORY_STATES },
	),
];

/** Every registration limit the shipped data holds. */
export const REGISTRATION_LIMITS: readonly TaxRuleEntry[] = [
	EINVOICE_TURNOVER,
	GSTR9_TURNOVER,
	GSTR9C_TURNOVER,
	...REGISTRATION_LIMITS_V3,
];

/**
 * The registration limits a company's installed limits set gives, with the shipped entries of any key that version does
 * not have at all yet (an older version installed before the key was added), so a newer key is read from the shipped
 * data until a person installs the newer version.
 */
export function registrationLimitsFrom(installed: readonly TaxRuleEntry[]): TaxRuleEntry[] {
	const keys = new Set(installed.map((entry) => entry.key));
	return [...installed, ...REGISTRATION_LIMITS.filter((entry) => !keys.has(entry.key))];
}

/** The newest law: every entry with no end (what a check with no day reads). */
const NEWEST = '9999-12-31';

/** A limit in rupees in force on a day for a State (an entry naming States only for those), or null. */
function limitOf(entries: readonly TaxRuleEntry[], key: string, day: string, state: string | null): number | null {
	const entry = entries.find(
		(e) =>
			e.key === key &&
			e.from <= day &&
			(e.to === null || e.to >= day) &&
			(!e.states?.length || (state !== null && e.states.includes(state))),
	);
	return entry?.limitINR ?? null;
}

/**
 * What last year's turnover sets for a registration (G1); the owner or the CA confirms each April. Every figure comes from
 * `entries` (RS-LIMITS) in force on `day` (the terms' first day; with none, the newest law). A State with its own lower
 * composition limit uses it. A limit with no entry in force allows nothing it gates.
 */
export function turnoverChecks(
	turnoverINR: number,
	stateCode: string,
	day: string = NEWEST,
	entries: readonly TaxRuleEntry[] = REGISTRATION_LIMITS,
) {
	const above = (key: string) => {
		const value = limitOf(entries, key, day, null);
		return value !== null && turnoverINR > value;
	};
	const within = (value: number | null) => value !== null && turnoverINR <= value;
	const thirty = limitOf(entries, 'einvoice_30_days_turnover', day, null);
	return {
		eInvoice: above('einvoice_turnover'),
		eInvoiceThirtyDays: thirty !== null && turnoverINR >= thirty,
		annualReturn: above('gstr9_turnover'),
		reconciliationStatement: above('gstr9c_turnover'),
		// The law asks 6 digits above ₹5 crore and 4 below; the owner chose 6 on every invoice from day one (B2.1).
		hsnDigits: 6 as 4 | 6,
		qrmpAllowed: within(limitOf(entries, 'qrmp_turnover', day, null)),
		compositionAllowed: within(
			limitOf(entries, 'composition_turnover_lower', day, stateCode) ??
				limitOf(entries, 'composition_turnover', day, null),
		),
	};
}

export type TermsProblem =
	| 'qrmp_over_limit'
	| 'composition_over_limit'
	| 'composition_rate_needed'
	| 'isd_monthly_only'
	| 'dates_out_of_order';

/** What a registration's dated terms may not have, by the limits in force on the terms' first day. */
export function termsProblems(
	terms: GstRegistrationTerms,
	stateCode: string,
	entries: readonly TaxRuleEntry[] = REGISTRATION_LIMITS,
): TermsProblem[] {
	const problems: TermsProblem[] = [];
	const checks = turnoverChecks(terms.lastYearTurnoverINR, stateCode, terms.from, entries);
	if (terms.scheme === 'qrmp' && !checks.qrmpAllowed) problems.push('qrmp_over_limit');
	if (terms.kind === 'composition' && !checks.compositionAllowed) problems.push('composition_over_limit');
	if (terms.kind === 'composition' && terms.compositionRatePercent === null) problems.push('composition_rate_needed');
	if (terms.kind === 'isd' && terms.scheme !== 'monthly') problems.push('isd_monthly_only');
	return problems;
}
