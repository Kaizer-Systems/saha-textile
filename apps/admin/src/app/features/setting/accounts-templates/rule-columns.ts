import { monthNameText } from '@core/date-rules/date-text';
import { rupees } from '@core/purchasing/purchasing-format';

import type { RuleTestDate, TaxRuleEntry, TaxRuleList, TdsTerms } from '@saha-textile/contracts';

/**
 * A tax rule set's table in the builder: which columns its list has, and each cell in words (SA-05). Every value is read
 * from the entry; nothing here knows a figure, a day or a section.
 */

/** A translated sentence, and one with a count in the language's right plural form. */
export interface RuleWords {
	say: (key: string, params?: Record<string, unknown>) => string;
	count: (key: string, count: number) => string;
}

export type RuleColumn =
	| 'name'
	| 'code'
	| 'rate'
	| 'roles'
	| 'limit'
	| 'return'
	| 'due'
	| 'value'
	| 'band'
	| 'documents'
	| 'line'
	| 'printed'
	| 'who'
	| 'kinds'
	| 'force'
	| 'tested'
	| 'states'
	| 'source';

const PLAIN: readonly RuleColumn[] = ['name', 'force', 'source'];
const COLUMNS: Readonly<Record<TaxRuleList, readonly RuleColumn[]>> = {
	reverseCharge: ['name', 'code', 'rate', 'roles', 'kinds', 'force', 'source'],
	tds: ['name', 'code', 'rate', 'limit', 'who', 'force', 'source'],
	limits: ['name', 'limit', 'kinds', 'force', 'source'],
	dueDates: ['name', 'return', 'due', 'kinds', 'force', 'source'],
	lawValues: ['name', 'value', 'force', 'tested', 'states', 'source'],
	hsnRates: ['name', 'code', 'rate', 'band', 'force', 'tested', 'source'],
	documentFields: ['name', 'documents', 'line', 'printed', 'force', 'source'],
};

/** The list's columns; a list this page does not know yet shows each entry's name, dates and source. */
export const columnsOf = (list: string): readonly RuleColumn[] =>
	(COLUMNS as Readonly<Record<string, readonly RuleColumn[]>>)[list] ?? PLAIN;

/** The column's width class: what the table sizes it by. */
export const COLUMN_CLASS: Readonly<Record<RuleColumn, string>> = {
	name: 'holds-text',
	code: 'holds-text',
	rate: 'holds-count',
	roles: 'holds-text',
	limit: 'holds-money',
	return: 'holds-text',
	due: 'holds-text',
	value: 'holds-text',
	band: 'holds-text',
	documents: 'holds-text',
	line: 'holds-text',
	printed: 'holds-text',
	who: 'holds-text',
	kinds: 'holds-text',
	force: 'holds-label',
	tested: 'holds-text',
	states: 'holds-text',
	source: 'holds-text',
};

/** What a limit counts, as the box offers it. */
export const LIMIT_PERS: readonly NonNullable<TaxRuleEntry['limitPer']>[] = ['payment', 'month', 'year'];

/** The days the law tests a rule on, as the box offers them. */
export const RULE_TEST_DAYS: readonly RuleTestDate[] = [
	'credit_or_payment',
	'time_of_supply',
	'invoice_date',
	'invoice_year',
	'cash_moved',
	'receipt',
	'year_end',
	'return_period',
	'period_of_delay',
	'document_date',
];

/** "19, 27 ,x" → the two-digit State codes in it, each once. */
export const stateCodes = (text: string): string[] => [
	...new Set(
		text
			.split(',')
			.map((part) => part.trim())
			.filter((part) => /^\d{2}$/.test(part)),
	),
];

/** "₹30,000 a payment", "₹25,00,000", or a dash when the limit isn't set. */
export function limitWords({ limitINR, limitPer }: Pick<TaxRuleEntry, 'limitINR' | 'limitPer'>, w: RuleWords): string {
	if (limitINR === null) return '—';
	return limitPer ? `${rupees(limitINR)} ${w.say(`rs_per_${limitPer}`)}` : rupees(limitINR);
}

/** A code as the law lists it: an HSN by its name, any other code as it is written. */
const codeWords = ({ code, challan }: TaxRuleEntry, w: RuleWords): string =>
	!challan && /^\d{4}(\d{2}){0,2}$/.test(code) ? w.say('rs_value_hsn', { code }) : code;

/**
 * A law value in its own unit: a due day, days, months and other counts, the month a year starts in, a window, a rate
 * with its limit, an amount, a code with its row of a return's table, or a dash for an entry that only says from when
 * something holds. A rate of nought is told from a code by the code: GST's own rates carry the rate as their code.
 */
export function valueWords(entry: TaxRuleEntry, w: RuleWords): string {
	const { due, days, count, month, window, tableRow, limitINR, ratePercent, code } = entry;
	if (due)
		return due.daysAfter != null
			? w.say('rs_due_rule_days', { days: due.daysAfter })
			: w.say('rs_due_rule', { day: due.day, months: due.monthsAfter, states: due.returnType });
	if (days != null) return w.count('rs_value_days', days);
	if (count) return w.count(`rs_value_${count.unit}`, count.value);
	if (month) return w.say('rs_value_year_from', { month: monthNameText(`2000-${String(month).padStart(2, '0')}`) });
	if (window) return w.say('rs_value_window', { day: window.fromDayOfLastMonth, days: window.daysAfterYearEnd });
	if (tableRow) return w.say('rs_value_row', { row: tableRow, code });
	const parts = [
		ratePercent > 0 || (code !== '' && Number(code) === 0) ? `${ratePercent}%` : '',
		limitINR === null ? '' : limitWords(entry, w),
	].filter(Boolean);
	return parts.join(' · ') || codeWords(entry, w) || '—';
}

/** The States a value is for, or every State. */
export const statesWords = ({ states, due }: TaxRuleEntry, w: RuleWords): string =>
	(states?.length ? states : due?.states)?.join(', ') || w.say('rs_every_state');

/** The price a rate holds for, or any price. */
export function bandWords({ hsnRate }: TaxRuleEntry, w: RuleWords): string {
	const [above, upTo] = [hsnRate?.aboveINR ?? null, hsnRate?.upToINR ?? null];
	if (above !== null && upTo !== null) return w.say('rs_band_between', { above: rupees(above), upTo: rupees(upTo) });
	if (above !== null) return w.say('rs_band_above', { amount: rupees(above) });
	return upTo === null ? w.say('rs_band_any') : w.say('rs_band_upto', { amount: rupees(upTo) });
}

/** What an entry written before the terms were kept means: deducted by every class, always. */
export const PLAIN_TERMS: TdsTerms = {
	effect: 'deduct',
	deductors: null,
	test: { test: 'always' },
	onExcess: false,
	noPanRatePercent: null,
	form: '26Q',
	tanNeeded: true,
	deductAt: 'payment_or_credit',
};

/** Who deducts and when: "Firms and LLPs, Companies: always". */
export function whoWords({ tds }: TaxRuleEntry, w: RuleWords): string {
	const { deductors, test } = tds ?? PLAIN_TERMS;
	const who = deductors ? deductors.map((each) => w.say(`rs_class_${each}`)).join(', ') : w.say('rs_all');
	return `${who}: ${w.say(`rs_who_${test.test}`)}`;
}

/** What stands under it, where the entry has it: once a year, only the part above the limit, the rate without a PAN. */
export function whoNotes({ tds }: TaxRuleEntry, w: RuleWords): string[] {
	const { deductAt, onExcess, noPanRatePercent } = tds ?? PLAIN_TERMS;
	return [
		...(deductAt === 'year_or_tenancy_end' ? [w.say('rs_who_once_a_year')] : []),
		...(onExcess ? [w.say('rs_who_on_excess')] : []),
		...(noPanRatePercent === null ? [] : [w.say('rs_who_no_pan', { rate: noPanRatePercent })]),
	];
}
