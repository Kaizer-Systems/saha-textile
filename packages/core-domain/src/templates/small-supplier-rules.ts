import type { TaxRuleEntry, TaxRuleSetContent } from '@saha-textile/contracts';

/**
 * RS-MSME: the time the law gives a buyer to pay a micro or small supplier, dated and sourced.
 *
 * - `small_supplier_days_none_agreed`: `days` from the day the goods or the service were taken, when no day to pay on is
 *   agreed in writing. The Act has it paid before its "appointed day", the day after these days have run out, so the
 *   last of them is the last day to pay on.
 * - `small_supplier_days_most`: the most `days` an agreement in writing can give, from the same day.
 * - `small_supplier_size`: an enterprise the limit covers, by its size (`code`), one entry each.
 * - `small_supplier_activity_out`: an activity (`code`) it does not cover, whatever the size.
 * - `small_supplier_deducted_when_paid`: the income-tax section (`code`) by which an amount unpaid past its last day is
 *   deducted only in the year it is paid; read on the books year's last day.
 */
export const SMALL_SUPPLIER_SET = 'RS-MSME';

const CA = 'to be confirmed by the CA.';
/** The day the Act began (India Code; S.O. 1154(E) of 18 July 2006). */
const ACT_FROM = '2006-10-02';
const ACT = 'Micro, Small and Medium Enterprises Development Act 2006';

const rule = (
	over: Partial<TaxRuleEntry> & Pick<TaxRuleEntry, 'key' | 'name' | 'from' | 'source' | 'testedOn'>,
): TaxRuleEntry => ({
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	to: null,
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due: null,
	...over,
	source: `${over.source}; ${CA}`,
});

const size = (code: string, name: string): TaxRuleEntry =>
	rule({
		key: 'small_supplier_size',
		code,
		name,
		from: ACT_FROM,
		source: `${ACT} s.2(n), a supplier that has filed its memorandum (today, its Udyam registration)`,
		testedOn: 'document_date',
	});

/** RS-MSME v1. */
export const SMALL_SUPPLIER_RULES: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		rule({
			key: 'small_supplier_days_none_agreed',
			name: 'Days to pay a micro or small supplier when nothing is agreed in writing',
			days: 15,
			from: ACT_FROM,
			source: `${ACT} s.15 with s.2(b)`,
			testedOn: 'document_date',
		}),
		rule({
			key: 'small_supplier_days_most',
			name: 'The most days an agreement in writing can give to pay a micro or small supplier',
			days: 45,
			from: ACT_FROM,
			source: `${ACT} s.15, proviso`,
			testedOn: 'document_date',
		}),
		size('micro', 'A micro enterprise is to be paid within the time limit'),
		size('small', 'A small enterprise is to be paid within the time limit'),
		rule({
			key: 'small_supplier_activity_out',
			code: 'trader',
			name: 'A trader is not covered by the time limit, whatever its size',
			from: '2021-07-02',
			source: 'Ministry of MSME memorandum 5/2(2)/2021-E/P&G/Policy of 2 July 2021; its leaflet on delayed payments (NIC 45, 46 and 47 are not eligible)',
			testedOn: 'document_date',
		}),
		rule({
			key: 'small_supplier_deducted_when_paid',
			code: '43B(h)',
			name: 'Unpaid to a micro or small supplier past its last day: deducted only in the year it is paid',
			from: '2023-04-01',
			to: '2026-03-31',
			source: 'Income-tax Act 1961 s.43B(h), from assessment year 2024-25 (Income-tax portal, 13 September 2024)',
			testedOn: 'year_end',
		}),
		rule({
			key: 'small_supplier_deducted_when_paid',
			code: '37(2)(g)',
			name: 'Unpaid to a micro or small supplier past its last day: deducted only in the year it is paid',
			from: '2026-04-01',
			source: 'Income-tax Act 2025 s.37(1), (2)(g) and (3)',
			testedOn: 'year_end',
		}),
	],
};
