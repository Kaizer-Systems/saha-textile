import type { BookPart, PeriodLock } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { closedFromMonth, closedUpTo, closeUpToPlan } from '../src/ledger/index';

const TODAY = '2026-12-26';
const lock = (month: string, part: BookPart, over: Partial<PeriodLock> = {}): PeriodLock => ({
	month,
	part,
	state: 'locked',
	reason: 'GST filed',
	by: 'adm_1',
	at: '2026-12-01T05:00:00.000Z',
	reopenedOn: null,
	...over,
});
const both = (...months: string[]) => months.flatMap((month) => [lock(month, 'purchases'), lock(month, 'stock')]);

describe('books closed up to, read from the month locks', () => {
	it('counts from the month the books start in, else from the oldest entry or lock of its parts', () => {
		const locks = [...both('2026-09'), lock('2026-02', 'bank')];
		expect(closedFromMonth({ booksStartOn: '2026-04-01', oldestEntryOn: '2026-05-03', locks })).toBe('2026-04');
		expect(closedFromMonth({ booksStartOn: null, oldestEntryOn: '2026-05-03', locks })).toBe('2026-05');
		expect(closedFromMonth({ booksStartOn: null, oldestEntryOn: '2026-10-03', locks })).toBe('2026-09');
		expect(
			closedFromMonth({ booksStartOn: null, oldestEntryOn: null, locks: [lock('2026-02', 'bank')] }),
		).toBeNull();
	});

	it('is the last day both parts are locked up to with no month open between', () => {
		expect(closedUpTo(both('2026-04', '2026-05', '2026-06'), '2026-04', TODAY)).toBe('2026-06-30');
		// June is open, so what is locked after it closes nothing "up to" a day.
		expect(closedUpTo(both('2026-04', '2026-05', '2026-07'), '2026-04', TODAY)).toBe('2026-05-31');
		expect(closedUpTo([...both('2026-04'), lock('2026-05', 'purchases')], '2026-04', TODAY)).toBe('2026-04-30');
		expect(closedUpTo(both('2026-05'), '2026-04', TODAY)).toBeNull();
		expect(closedUpTo([], null, TODAY)).toBeNull();
		// Closed for staff is not locked.
		const staff = both('2026-04').map((row) => ({ ...row, state: 'closed_for_staff' as const }));
		expect(closedUpTo(staff, '2026-04', TODAY)).toBeNull();
	});

	it('leaves out a month opened again today, and counts it from the next day', () => {
		const opened = both('2026-04', '2026-05').map((row) =>
			row.month === '2026-05' ? { ...row, state: 'open' as const, reopenedOn: TODAY } : row,
		);
		expect(closedUpTo(opened, '2026-04', TODAY)).toBe('2026-04-30');
		expect(closedUpTo(opened, '2026-04', '2026-12-27')).toBe('2026-05-31');
	});
});

describe('books closed up to, set as month locks', () => {
	const plan = (locks: PeriodLock[], from: string | null, to: string | null, first: string | null = '2026-04') =>
		closeUpToPlan({ locks, first, from, to, today: TODAY });

	it('a first day locks every month from the start of the books that isn’t locked', () => {
		expect(plan([lock('2026-05', 'purchases')], null, '2026-06-30')).toEqual([
			{ part: 'purchases', months: ['2026-04', '2026-06'], state: 'locked' },
			{ part: 'stock', months: ['2026-04', '2026-05', '2026-06'], state: 'locked' },
		]);
	});

	it('a later day locks only the months after it, one that crosses the year too', () => {
		const until = both('2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10');
		expect(plan(until, '2026-10-31', '2026-11-30')).toEqual([
			{ part: 'purchases', months: ['2026-11'], state: 'locked' },
			{ part: 'stock', months: ['2026-11'], state: 'locked' },
		]);
		expect(
			closeUpToPlan({
				locks: both('2026-12'),
				first: '2026-12',
				from: '2026-12-31',
				to: '2027-01-31',
				today: '2027-02-02',
			}),
		).toEqual([
			{ part: 'purchases', months: ['2027-01'], state: 'locked' },
			{ part: 'stock', months: ['2027-01'], state: 'locked' },
		]);
	});

	it('an earlier day opens the months after it, and none opens them all', () => {
		const until = both('2026-04', '2026-05', '2026-06');
		expect(plan(until, '2026-06-30', '2026-04-30')).toEqual([
			{ part: 'purchases', months: ['2026-05', '2026-06'], state: 'open' },
			{ part: 'stock', months: ['2026-05', '2026-06'], state: 'open' },
		]);
		expect(plan(until, '2026-06-30', null)[0]).toEqual({
			part: 'purchases',
			months: ['2026-04', '2026-05', '2026-06'],
			state: 'open',
		});
	});

	it('asks for nothing when nothing would change', () => {
		expect(plan([], null, null)).toEqual([]);
		expect(plan(both('2026-04'), '2026-04-30', '2026-04-30')).toEqual([]);
	});

	it('locks the month itself in books that hold nothing yet', () => {
		expect(plan([], null, '2026-11-30', null)).toEqual([
			{ part: 'purchases', months: ['2026-11'], state: 'locked' },
			{ part: 'stock', months: ['2026-11'], state: 'locked' },
		]);
	});
});
