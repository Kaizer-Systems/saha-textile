import { describe, expect, it } from 'vitest';

import { financialYearSpan } from '../src/ledger/year-close';
import {
	closingYearOfCount,
	cycleCoverage,
	endOfIstDay,
	firstOpenGstMonth,
	fullCount,
	fullCountBasis,
	lastDayOfMonth,
	physicalAtYearEnd,
	yearEndStockRows,
} from '../src/ledger/year-end-stock';
import { financialYearOfDay } from '../src/purchasing/fiscal-year';

/**
 * The stock a financial year closes on (audit 2 A-27, FY 2025-26 V-17; owner-approved 12 Dec 2026): a full count on the
 * year's last day, or on another day worked back or forward, cycle counts covering every item held, or the owner's
 * not-counted note.
 */

const count = (over: Partial<Parameters<typeof fullCountBasis>[0]> = {}) => ({
	scope: { kind: 'all' },
	status: 'posted',
	countedOn: '2027-03-31',
	totals: { skus: 1_985, counted: 1_985 },
	...over,
});

describe('a full count (V-17)', () => {
	it('is a count of everything with every line counted, the empty ones by the confirming step', () => {
		expect(fullCount(count())).toBe(true);
		expect(fullCount(count({ totals: { skus: 1_985, counted: 1_984 } }))).toBe(false);
		expect(fullCount(count({ totals: { skus: 0, counted: 0 } }))).toBe(false);
		for (const kind of ['skus', 'categories', 'last_differences'])
			expect(fullCount(count({ scope: { kind }, totals: { skus: 4, counted: 4 } }))).toBe(false);
	});

	it('settles the year on its last day, worked back after it or forward before it, whatever the distance', () => {
		expect(fullCountBasis(count(), '2027-03-31')).toBe('counted_on_year_end');
		expect(fullCountBasis(count({ countedOn: '2027-04-25' }), '2027-03-31')).toBe('worked_back');
		expect(fullCountBasis(count({ countedOn: '2027-03-05' }), '2027-03-31')).toBe('worked_forward');
		expect(fullCountBasis(count({ countedOn: '2027-09-30' }), '2027-03-31')).toBe('worked_back');
		expect(fullCountBasis(count({ status: 'review' }), '2027-03-31')).toBeNull();
		expect(fullCountBasis(count({ scope: { kind: 'skus' } }), '2027-03-31')).toBeNull();
	});

	it('works a counted figure back or forward to the year’s last day by what happened in between', () => {
		// Counted 40 on 25 April; 12 came in and 7 went out after 31 March: 35 were there on 31 March.
		expect(physicalAtYearEnd(40, 5, 'back')).toBe(35);
		// Counted 40 on 5 March; 3 sold before 31 March: 37 on 31 March.
		expect(physicalAtYearEnd(40, -3, 'forward')).toBe(37);
		expect(physicalAtYearEnd(40, 99, 'none')).toBe(40);
	});
});

describe('cycle counts (A-27)', () => {
	it('cover a warehouse when every item held at the year’s end, below nought too, was counted in the year', () => {
		const held = new Map([
			['v1', 5],
			['v2', 0],
			['v3', -1],
		]);
		expect(cycleCoverage(held, new Set(['v1', 'v3']))).toEqual({ covered: true, missing: 0 });
		expect(cycleCoverage(held, new Set(['v1']))).toEqual({ covered: false, missing: 1 });
	});
});

describe('each warehouse’s year-end stock (A-27)', () => {
	const base = {
		warehouses: ['loc_wh', 'loc_shop', 'loc_kiosk', 'loc_store'],
		yearEnd: '2027-03-31',
		cycleCovered: new Set(['loc_kiosk']),
		notCounted: new Set(['loc_store']),
	};

	it('takes the nearest full count of the warehouse, else one of every location, else cycle counts, else the note', () => {
		const rows = yearEndStockRows({
			...base,
			fullCounts: [
				{ id: 'sc_far', locationId: 'loc_wh', countedOn: '2027-05-20', how: 'worked_back' },
				{ id: 'sc_near', locationId: 'loc_wh', countedOn: '2027-04-10', how: 'worked_back' },
				{ id: 'sc_early', locationId: 'loc_wh', countedOn: '2027-03-21', how: 'worked_forward' },
			],
		});
		expect(rows).toEqual([
			// 10 days before and 10 days after: the earlier one.
			{ locationId: 'loc_wh', how: 'worked_forward', countId: 'sc_early', countedOn: '2027-03-21' },
			{ locationId: 'loc_shop', how: null, countId: null, countedOn: null },
			{ locationId: 'loc_kiosk', how: 'cycle_counts', countId: null, countedOn: null },
			{ locationId: 'loc_store', how: 'not_counted', countId: null, countedOn: null },
		]);
		const everywhere = yearEndStockRows({
			...base,
			notCounted: new Set(['*']),
			fullCounts: [{ id: 'sc_all', locationId: null, countedOn: '2027-03-31', how: 'counted_on_year_end' }],
		});
		expect(everywhere.map((r) => r.how)).toEqual([
			'counted_on_year_end',
			'counted_on_year_end',
			'counted_on_year_end',
			'counted_on_year_end',
		]);
		expect(
			yearEndStockRows({ ...base, cycleCovered: new Set(), notCounted: new Set(['*']), fullCounts: [] })[0]?.how,
		).toBe('not_counted');
	});
});

describe('where a count after a year end may book its differences (A-27)', () => {
	const april = (day: string) => financialYearOfDay(day, 4);

	it('names the closing year while the count lies within the distance after its end', () => {
		expect(closingYearOfCount('2027-04-20', 30, april)).toEqual({ label: '2026-27', yearEnd: '2027-03-31' });
		expect(closingYearOfCount('2027-05-01', 30, april)).toBeNull();
		expect(closingYearOfCount('2027-03-31', 30, april)).toBeNull();
		expect(closingYearOfCount('2027-04-01', 0, april)).toBeNull();
	});
});

describe('the GST month an input tax reversal goes into (A-27 second-pass review)', () => {
	it('is the first month from the year end to the count not filed, never a filed one', () => {
		expect(firstOpenGstMonth('2027-03', '2027-04', new Set())).toBe('2027-03');
		expect(firstOpenGstMonth('2027-03', '2027-04', new Set(['2027-03']))).toBe('2027-04');
		expect(firstOpenGstMonth('2027-11', '2028-01', new Set(['2027-11', '2027-12']))).toBe('2028-01');
		expect(firstOpenGstMonth('2027-03', '2027-04', new Set(['2027-03', '2027-04']))).toBeNull();
	});
});

describe('days and years read from the company’s settings', () => {
	it('ends an India day at its last instant, and a month on its last day', () => {
		expect(endOfIstDay('2027-03-31')).toBe('2027-03-31T18:29:59.999Z');
		expect([lastDayOfMonth('2027-02'), lastDayOfMonth('2028-02'), lastDayOfMonth('2027-12')]).toEqual([
			'2027-02-28',
			'2028-02-29',
			'2027-12-31',
		]);
	});

	it('spans a financial year from the company’s first month, April or another', () => {
		expect(financialYearSpan('2026-27', 4)).toMatchObject({ from: '2026-04-01', to: '2027-03-31' });
		expect(financialYearSpan('2026-27', 4).months).toHaveLength(12);
		expect(financialYearSpan('2026', 1)).toMatchObject({ from: '2026-01-01', to: '2026-12-31' });
		expect(financialYearSpan('2026-27', 7).months.slice(5, 7)).toEqual(['2026-12', '2027-01']);
	});
});
