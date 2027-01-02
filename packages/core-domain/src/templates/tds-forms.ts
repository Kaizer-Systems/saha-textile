import type { TaxRuleEntry, TaxRuleSetContent, TdsTerms } from '@saha-textile/contracts';

import { entryInForce } from './rule-lookup';

/**
 * RS-TDS-FORMS: what each TDS or TCS statement is called (owner lock: a law's names are dated rule data). The Income-tax
 * Act 2025 gave every statement a new number: what was Form 26Q is Form 140 for sums paid or credited from 1 April
 * 2026, and the three forms an individual pays by PAN became one, Form 141. RS-TDS keeps the statement as its id
 * (`tds.form`), so a section's entry needs no new version when a name changes; the name is read here, by the day.
 */
export const TDS_FORM_SET = 'RS-TDS-FORMS';

const CA = 'to be confirmed by the CA.';
const GUIDE =
	'Form Mapping Guide, Income-tax Act 1961 to Income-tax Act 2025 (incometax.gov.in, Navigator 1, read 2 Jan 2027)';
/** The 1961 Act's names from the first day RS-TDS keeps its payment sections from, to the Act's last; then the 2025 Act's. */
const ACT_1961 = { from: '2021-04-01', to: '2026-03-31' };
const ACT_2025_FROM = '2026-04-01';

const keyOf = (statement: TdsTerms['form']) => `form_${statement.toLowerCase()}`;

/** One statement: its name under the 1961 Act, and the 2025 Act's with the rule and the form it was read on. */
const statement = (
	id: TdsTerms['form'],
	name: string,
	now: { code: string; rule: string },
	testedOn: TaxRuleEntry['testedOn'] = 'credit_or_payment',
): TaxRuleEntry[] => {
	const entry = {
		key: keyOf(id),
		name,
		ratePercent: 0,
		expenseRole: null,
		kinds: null,
		caReview: 'pending' as const,
		limitINR: null,
		limitPer: null,
		due: null,
		testedOn,
	};
	return [
		{ ...entry, code: id, ...ACT_1961, source: `Form ${id} under the Income-tax Rules 1962: ${GUIDE}; ${CA}` },
		{
			...entry,
			code: now.code,
			from: ACT_2025_FROM,
			to: null,
			source: `Form ${now.code}, Income-tax Rules 2026 ${now.rule} (traces.tdscpc.gov.in, form-no-${now.code}.pdf, read 2 Jan 2027); ${GUIDE}; ${CA}`,
		},
	];
};

const BY_PAN = { code: '141', rule: 'rules 218(3) and 219(5)' };

/** RS-TDS-FORMS v1: the statements the sections of RS-TDS go on. */
export const TDS_FORMS: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		...statement('24Q', 'Salary', { code: '138', rule: 'rule 219(1), Table Sl. No. 1' }),
		...statement('26Q', 'Payments other than salary', { code: '140', rule: 'rule 219(1), Table Sl. No. 3' }),
		...statement('26QB', 'Buying immovable property', BY_PAN),
		...statement('26QC', 'Rent paid by an individual', BY_PAN),
		...statement('26QD', 'Contract work, fees or commission paid by an individual', BY_PAN),
		...statement(
			'27EQ',
			'Tax collected at source',
			{ code: '143', rule: 'rule 219(1), Table Sl. No. 4' },
			'receipt',
		),
	],
};

/**
 * A statement's entry in force on a day: its name (`code`, "140") and what it covers (`name`). A return period is asked
 * by its last day, as the sums it holds were paid or credited in it. Null where the set names none.
 */
export function tdsFormOn(
	entries: readonly TaxRuleEntry[],
	form: TdsTerms['form'],
	day: string,
): Pick<TaxRuleEntry, 'code' | 'name'> | null {
	return entryInForce(entries, keyOf(form), day);
}
