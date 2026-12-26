import type { TaxRuleEntry, TaxRuleSetContent } from '@saha-textile/contracts';

/**
 * RS-CASH-EXCEPTIONS: the payments in cash above the day's limit for one person that the income-tax law still allows as
 * an expense, as staff choose them when they pay a bill (audit A-70). Rule 6DD of the 1962 Rules to 31 March 2026 and
 * rule 26 of the 2026 Rules since; only the clauses a bill paid in cash can meet (salaries, book adjustments and money
 * changers are left out). Each waits for the CA, who also gives the words staff see (round 4, Y1.2).
 */
export const CASH_EXCEPTIONS_SET = 'RS-CASH-EXCEPTIONS';

const OLD_FROM = '2017-04-01';
const OLD_TO = '2026-03-31';
const NEW_FROM = '2026-04-01';
const CA = 'to be confirmed by the CA.';

const exception = (
	key: string,
	name: string,
	from: string,
	to: string | null,
	source: string,
	limitINR: number | null = null,
): TaxRuleEntry => ({
	key,
	code: '',
	name,
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	from,
	to,
	source: `${source}; ${CA}`,
	caReview: 'pending',
	limitINR,
	limitPer: limitINR === null ? null : 'payment',
	due: null,
	testedOn: 'cash_moved',
});

/** One exception under both sets of Rules: its clause of rule 6DD, and of rule 26. */
const both = (key: string, name: string, old: string, now: string): TaxRuleEntry[] => [
	exception(key, name, OLD_FROM, OLD_TO, `Income-tax Rules 1962 rule 6DD(${old})`),
	exception(key, name, NEW_FROM, null, `Income-tax Rules 2026 rule 26(1)(${now})`),
];

/** A goods transporter's own limit in a day, higher than anyone else's. */
const TRANSPORTER_LIMIT = 35_000;
const transporter = (from: string, to: string | null, source: string) =>
	exception(
		'goods_transporter',
		'Paid to a goods transporter (truck or van hire)',
		from,
		to,
		source,
		TRANSPORTER_LIMIT,
	);

/** RS-CASH-EXCEPTIONS v1, the likeliest for a textile shop first. */
export const CASH_EXCEPTIONS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		...both(
			'cottage_producer',
			'Goods bought from a cottage-industry maker who uses no power (a handloom weaver)',
			'f',
			'f',
		),
		...both(
			'no_bank_in_village',
			'Paid in a village or town that no bank serves, to someone who lives or works there',
			'g',
			'g',
		),
		transporter(OLD_FROM, OLD_TO, 'Income-tax Act 1961 s.40A(3), second proviso'),
		transporter(NEW_FROM, null, 'Income-tax Act 2025 s.36, the higher limit for goods carriages'),
		...both(
			'farm_produce',
			'Farm, forest, dairy, poultry or fish produce bought from the person who grew or raised it',
			'e',
			'e',
		),
		...both('government', 'Paid to the Government where its own rules ask for cash', 'b', 'b'),
		...both('bank_or_lic', 'Paid to a bank, a co-operative or credit society, or LIC', 'a', 'a'),
		...both('through_agent', 'Paid to an agent who has to pay in cash for us', 'k', 'j'),
	],
};
