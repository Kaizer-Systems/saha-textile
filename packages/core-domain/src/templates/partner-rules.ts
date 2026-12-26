import type { BusinessKind, RuleTestDate, TaxRuleEntry, TaxRuleSetContent } from '@saha-textile/contracts';

import type { PartnerPayRules } from '../company/company-rules';
import { entryTestedOn } from './rule-lookup';

/**
 * RS-PARTNERS: what a firm or an LLP may deduct for its partners (interest on their capital, and working partners'
 * remuneration by book profit), dated and sourced. The law tests a year on its last day, so a year still open under an
 * earlier rule keeps that rule's figures; a change in law is a new entry. Every value waits for the CA like the rest.
 */
export const PARTNER_PAY_SET = 'RS-PARTNERS';

const CA = 'to be confirmed by the CA.';
const FIRMS: BusinessKind[] = ['partnership', 'llp'];
const ACT_1961_END = '2026-03-31';
const ACT_2025_FROM = '2026-04-01';
/** Interest allowed at 12% (18% before it): Finance Act 2002, from 1 June 2002. */
const INTEREST_FROM = '2002-06-01';
/** One scale for businesses and professions: Finance (No. 2) Act 2009, from the year 2009-10. */
const SCALE_2009_FROM = '2009-04-01';
/** The scale raised: Finance (No. 2) Act 2024, from the year 2024-25. */
const SCALE_2024_FROM = '2024-04-01';

const pay = (
	key: string,
	name: string,
	figures: Partial<Pick<TaxRuleEntry, 'ratePercent' | 'limitINR'>>,
	from: string,
	to: string | null,
	source: string,
): TaxRuleEntry => ({
	key,
	name,
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: FIRMS,
	from,
	to,
	source: `${source}; ${CA}`,
	caReview: 'pending',
	limitINR: null,
	limitPer: 'year',
	due: null,
	testedOn: 'year_end' satisfies RuleTestDate,
	...figures,
});

/** The scale of one period: the least, the share of book profit's first part, and the share of the rest. */
const scale = (
	leastINR: number,
	firstPartINR: number,
	from: string,
	to: string | null,
	source: string,
): TaxRuleEntry[] => [
	pay(
		'partner_remuneration_least',
		'Partners’ remuneration: allowed at least this in a year, in a loss too',
		{ limitINR: leastINR },
		from,
		to,
		source,
	),
	pay(
		'partner_remuneration_first',
		'Partners’ remuneration: this share of book profit up to the amount',
		{ ratePercent: 90, limitINR: firstPartINR },
		from,
		to,
		source,
	),
	pay(
		'partner_remuneration_rest',
		'Partners’ remuneration: this share of book profit above that amount',
		{ ratePercent: 60 },
		from,
		to,
		source,
	),
];

const INTEREST_NAME = 'Interest on a partner’s capital: allowed up to this rate a year, simple';
const S40B = 'Income-tax Act 1961 s.40(b)';
const S35 = 'Income-tax Act 2025 s.35 (the 1961 section 40(b)’s successor)';

/** RS-PARTNERS v1: the interest rate and the remuneration scale, both Acts. */
export const PARTNER_PAY: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		pay('partner_interest_cap', INTEREST_NAME, { ratePercent: 12 }, INTEREST_FROM, ACT_1961_END, `${S40B}(iv)`),
		pay('partner_interest_cap', INTEREST_NAME, { ratePercent: 12 }, ACT_2025_FROM, null, S35),
		...scale(
			150_000,
			300_000,
			SCALE_2009_FROM,
			'2024-03-31',
			`${S40B}(v) as substituted by the Finance (No. 2) Act 2009`,
		),
		...scale(
			300_000,
			600_000,
			SCALE_2024_FROM,
			ACT_1961_END,
			`${S40B}(v) as amended by the Finance (No. 2) Act 2024`,
		),
		...scale(300_000, 600_000, ACT_2025_FROM, null, S35),
	],
};

/**
 * The partners' figures for the year that ends on a day, for a kind of company; null when any of them has no entry in
 * force (a kind they are not for, a year before them, a set not installed): nothing is assumed in its place.
 */
export function partnerPayOn(
	entries: readonly TaxRuleEntry[],
	yearEnd: string,
	kind: BusinessKind,
): PartnerPayRules | null {
	const read = (key: string) => entryTestedOn(entries, key, { date: 'year_end', day: yearEnd }, { kind });
	const interest = read('partner_interest_cap');
	const least = read('partner_remuneration_least');
	const first = read('partner_remuneration_first');
	const rest = read('partner_remuneration_rest');
	if (!interest || !least || least.limitINR === null || !first || first.limitINR === null || !rest) return null;
	return {
		interestCapPercent: interest.ratePercent,
		leastINR: least.limitINR,
		firstPartINR: first.limitINR,
		firstPercent: first.ratePercent,
		restPercent: rest.ratePercent,
	};
}
