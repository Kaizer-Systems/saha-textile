import { describe, expect, it } from 'vitest';
import type { SupplierMsme } from '@saha-textile/contracts';
import { PAY_BY_LAW_WARN_DAYS, SMALL_SUPPLIER_RULES, payByLaw, payByLawCover } from '../src/index';

/**
 * The time the law gives to pay a micro or small supplier (MSMED Act 2006, s.15), counted by hand: goods taken on
 * 1 November with nothing agreed in writing. Fifteen days run out on 16 November, the "appointed day" is the 17th, and
 * the buyer pays before it, so 16 November is the last day.
 */
const RULES = SMALL_SUPPLIER_RULES.entries;
const TAKEN = '2026-11-01';
const micro = (over: Partial<SupplierMsme> = {}): SupplierMsme => ({
	udyam: 'UDYAM-WB-10-0012345',
	size: 'micro',
	activity: 'manufacturer',
	agreedDays: null,
	...over,
});

describe('payByLaw', () => {
	it('gives fifteen days when nothing is agreed in writing', () => {
		expect(payByLaw(RULES, micro(), TAKEN, '2026-11-02')).toEqual({
			on: '2026-11-16',
			acceptedOn: TAKEN,
			days: 15,
			basis: 'none_agreed',
			state: 'open',
			daysLate: 0,
		});
	});

	it('gives the days agreed in writing, and never more than forty-five', () => {
		const agreed = (agreedDays: number) => payByLaw(RULES, micro({ agreedDays }), TAKEN, TAKEN);
		expect(agreed(30)).toMatchObject({ on: '2026-12-01', days: 30, basis: 'agreed' });
		expect(agreed(45)).toMatchObject({ on: '2026-12-16', days: 45, basis: 'agreed' });
		expect(agreed(60)).toMatchObject({ on: '2026-12-16', days: 45, basis: 'most_allowed' });
	});

	it('is flagged near the last day, on it, and late from the day after', () => {
		const on = (today: string) => payByLaw(RULES, micro(), TAKEN, today);
		expect(PAY_BY_LAW_WARN_DAYS).toBe(7);
		expect(on('2026-11-08')).toMatchObject({ state: 'open', daysLate: 0 });
		expect(on('2026-11-09')).toMatchObject({ state: 'near', daysLate: 0 });
		expect(on('2026-11-16')).toMatchObject({ state: 'near', daysLate: 0 });
		expect(on('2026-11-17')).toMatchObject({ state: 'late', daysLate: 1 });
		expect(on('2027-01-01')).toMatchObject({ state: 'late', daysLate: 46 });
	});

	it('gives no day for a supplier the time limit does not cover, or before the Act began', () => {
		const day = (msme: SupplierMsme | null | undefined, taken = TAKEN) => payByLaw(RULES, msme, taken, taken);
		expect(day(undefined)).toBeNull();
		expect(day(null)).toBeNull();
		expect(day(micro({ size: 'medium' }))).toBeNull();
		expect(day(micro({ activity: 'trader' }))).toBeNull();
		expect(day(micro({ size: 'small', activity: 'service' }))).toMatchObject({ on: '2026-11-16' });
		expect(day(micro(), '2006-10-01')).toBeNull();
		expect(day(micro(), '2006-10-02')).toMatchObject({ on: '2006-10-17' });
	});

	it('gives no day when the rules hold no days: it never makes one up', () => {
		const without = (key: string) => RULES.filter((entry) => entry.key !== key);
		expect(payByLaw(without('small_supplier_days_none_agreed'), micro(), TAKEN, TAKEN)).toBeNull();
		expect(payByLaw(without('small_supplier_days_most'), micro(), TAKEN, TAKEN)).toBeNull();
	});
});

describe('payByLawCover', () => {
	it('says why a supplier is outside the time limit', () => {
		const cover = (msme: SupplierMsme | null | undefined) => payByLawCover(RULES, msme, TAKEN);
		expect(cover(undefined)).toBe('not_asked');
		expect(cover(null)).toBe('not_registered');
		expect(cover(micro({ size: 'medium' }))).toBe('size');
		expect(cover(micro({ activity: 'trader' }))).toBe('activity');
		expect(cover(micro())).toBe('covered');
	});
});

describe('RS-MSME', () => {
	it('names the income-tax section in force on a books year’s last day', () => {
		const rules = RULES.filter((entry) => entry.key === 'small_supplier_deducted_when_paid');
		expect(rules.map((entry) => [entry.code, entry.from, entry.to])).toEqual([
			['43B(h)', '2023-04-01', '2026-03-31'],
			['37(2)(g)', '2026-04-01', null],
		]);
		expect(rules.every((entry) => entry.caReview === 'pending' && entry.testedOn === 'year_end')).toBe(true);
	});
});
