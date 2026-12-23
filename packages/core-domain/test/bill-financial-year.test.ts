import { describe, expect, it } from 'vitest';

import { financialYearOfDay, sameBillByYear } from '../src/purchasing/index';

describe('financialYearOfDay: the year by the company’s start month (MC-03)', () => {
	it('runs from the 1st of the start month to the day before it a year on, named across both years', () => {
		expect(financialYearOfDay('2027-03-31', 4)).toEqual({ from: '2026-04-01', to: '2027-03-31', label: '2026-27' });
		expect(financialYearOfDay('2027-04-01', 4)).toEqual({ from: '2027-04-01', to: '2028-03-31', label: '2027-28' });
		expect(financialYearOfDay('2099-12-15', 7)).toEqual({ from: '2099-07-01', to: '2100-06-30', label: '2099-00' });
	});

	it('ends on 29 February in a leap year, and a January year is named by its one calendar year', () => {
		expect(financialYearOfDay('2028-02-15', 3)).toEqual({ from: '2027-03-01', to: '2028-02-29', label: '2027-28' });
		expect(financialYearOfDay('2026-12-31', 1)).toEqual({ from: '2026-01-01', to: '2026-12-31', label: '2026' });
	});
});

describe('sameBillByYear: the supplier’s same bill number, by financial year (CGST rule 46(b))', () => {
	const bill = (id: string, billDate: string) => ({ id, billDate });
	/** The GST year, April to March, as the law data gives it. */
	const april = (day: string) => financialYearOfDay(day, 4);

	it('finds the one in the bill’s own year, and the nearest from another year beside it', () => {
		const found = sameBillByYear(
			[bill('pe_2024', '2024-06-01'), bill('pe_2026', '2026-05-01'), bill('pe_now', '2027-09-30')],
			'2027-04-10',
			april,
		);
		expect(found.year).toEqual({ from: '2027-04-01', to: '2028-03-31', label: '2027-28' });
		expect(found.sameYear?.id).toBe('pe_now');
		expect(found.otherYear).toEqual({
			bill: bill('pe_2026', '2026-05-01'),
			year: { from: '2026-04-01', to: '2027-03-31', label: '2026-27' },
		});
	});

	it('lets a supplier start again at 1 in April: nothing this year, the March bill only noted', () => {
		const found = sameBillByYear([bill('pe_march', '2027-03-31')], '2027-04-01', april);
		expect(found.sameYear).toBeNull();
		expect(found.otherYear?.bill.id).toBe('pe_march');
	});

	it('takes the later bill when two other years are as near, and a later year counts as well as an earlier one', () => {
		// A year before and a year after, 365 days each way.
		const tie = sameBillByYear(
			[bill('pe_before', '2025-10-01'), bill('pe_after', '2027-10-01')],
			'2026-10-01',
			april,
		);
		expect(tie.sameYear).toBeNull();
		expect(tie.otherYear?.bill.id).toBe('pe_after');
		const later = sameBillByYear([bill('pe_next', '2028-05-01')], '2027-05-01', april);
		expect(later.otherYear?.year.label).toBe('2028-29');
	});

	it('says nothing when the supplier never used the number', () => {
		expect(sameBillByYear([], '2027-04-01', april)).toEqual({
			year: { from: '2027-04-01', to: '2028-03-31', label: '2027-28' },
			sameYear: null,
			otherYear: null,
		});
	});
});
