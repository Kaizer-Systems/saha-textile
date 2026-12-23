import { describe, expect, it } from 'vitest';

import {
	addDays,
	bucketStart,
	bucketStarts,
	daysInRange,
	eachDay,
	fyOf,
	fyQuarterOf,
	granularityFor,
	indiaDayStart,
	indiaHour,
	indiaDay,
	InsightRangeError,
	lastYear,
	monthKey,
	previousPeriod,
	resolveInsightRange,
	seasonsWithin,
	weekdayOf,
	weekStart,
} from '../src';

/** Business Insights brief: the filter bar's dates, in India time, weeks from Monday, years from April. */

const season = (id: string, from: string, to: string) => ({ id, name: { en: id }, from, to });

describe('days in India', () => {
	it('reads the calendar day and hour on a clock in India', () => {
		// 20:00 UTC on 28 Nov is 01:30 on 29 Nov in India.
		expect(indiaDay(new Date('2026-11-28T20:00:00Z'))).toBe('2026-11-29');
		expect(indiaHour(new Date('2026-11-28T20:00:00Z'))).toBe(1);
		expect(indiaDayStart('2026-11-29').toISOString()).toBe('2026-11-28T18:30:00.000Z');
	});

	it('counts and walks days', () => {
		expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
		expect(daysInRange({ from: '2026-11-01', to: '2026-11-30' })).toBe(30);
		expect(eachDay({ from: '2026-11-29', to: '2026-12-01' })).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
	});

	it('starts weeks on Monday', () => {
		expect(weekdayOf('2026-11-30')).toBe(0); // Monday
		expect(weekdayOf('2026-11-29')).toBe(6); // Sunday
		expect(weekStart('2026-11-29')).toBe('2026-11-23');
		expect(monthKey('2026-11-29')).toBe('2026-11');
	});

	it('starts financial years and quarters in April', () => {
		expect(fyOf('2026-04-01')).toBe(2026);
		expect(fyOf('2026-03-31')).toBe(2025);
		expect(fyQuarterOf('2026-04-15')).toBe('2026-Q1');
		expect(fyQuarterOf('2026-07-01')).toBe('2026-Q2');
		expect(fyQuarterOf('2026-12-31')).toBe('2026-Q3');
		expect(fyQuarterOf('2027-02-01')).toBe('2026-Q4');
	});
});

describe('compare ranges', () => {
	it('takes the same days a year earlier, 29 Feb reading as 28 Feb', () => {
		expect(lastYear({ from: '2024-02-29', to: '2024-03-31' })).toEqual({ from: '2023-02-28', to: '2023-03-31' });
	});

	it('takes the period of the same length just before', () => {
		expect(previousPeriod({ from: '2026-11-01', to: '2026-11-10' })).toEqual({
			from: '2026-10-22',
			to: '2026-10-31',
		});
	});
});

describe('resolveInsightRange', () => {
	const today = '2026-11-29';
	const resolve = (preset: string, extra: Record<string, string> = {}, compare = 'none') =>
		resolveInsightRange({ preset, compare, ...extra } as never, today, 4, [
			season('puja', '2026-09-23', '2026-10-21'),
			season('wed', '2026-11-15', '2027-02-15'),
		]);

	it.each([
		['today', '2026-11-29', '2026-11-29'],
		['yesterday', '2026-11-28', '2026-11-28'],
		['last_7_days', '2026-11-23', '2026-11-29'],
		['last_30_days', '2026-10-31', '2026-11-29'],
		['last_90_days', '2026-09-01', '2026-11-29'],
		['this_month', '2026-11-01', '2026-11-29'],
		['last_month', '2026-10-01', '2026-10-31'],
		['this_quarter', '2026-10-01', '2026-11-29'],
		['this_fy', '2026-04-01', '2026-11-29'],
		['last_fy', '2025-04-01', '2026-03-31'],
		['last_12_months', '2025-12-01', '2026-11-29'],
	])('%s runs %s to %s', (preset, from, to) => {
		expect(resolve(preset).range).toEqual({ from, to });
	});

	it('reads a season from settings, ending today while it is still on', () => {
		expect(resolve('season', { season: 'puja' }).range).toEqual({ from: '2026-09-23', to: '2026-10-21' });
		expect(resolve('season', { season: 'wed' }).range).toEqual({ from: '2026-11-15', to: '2026-11-29' });
		expect(() => resolve('season', { season: 'gone' })).toThrow(InsightRangeError);
	});

	it('cuts a custom range at today', () => {
		expect(resolve('custom', { from: '2026-01-01', to: '2026-02-01' }).range).toEqual({
			from: '2026-01-01',
			to: '2026-02-01',
		});
		expect(resolve('custom', { from: '2026-11-01', to: '2026-12-31' }).range).toEqual({
			from: '2026-11-01',
			to: '2026-11-29',
		});
	});

	it('adds the compare range asked for', () => {
		expect(resolve('this_month', {}, 'none').compareRange).toBeNull();
		expect(resolve('this_month', {}, 'last_year').compareRange).toEqual({ from: '2025-11-01', to: '2025-11-29' });
		expect(resolve('this_month', {}, 'previous').compareRange).toEqual({ from: '2026-10-03', to: '2026-10-31' });
	});

	it('works the quarter out from the first month of a quarter too', () => {
		expect(resolveInsightRange({ preset: 'this_quarter', compare: 'none' }, '2026-04-10', 4).range.from).toBe(
			'2026-04-01',
		);
		expect(resolveInsightRange({ preset: 'this_fy', compare: 'none' }, '2026-02-10', 4).range.from).toBe(
			'2025-04-01',
		);
	});

	it('follows the company’s own year from Settings › Company (owner lock, 12 Dec 2026)', () => {
		const range = (preset: string, day: string, start: number) =>
			resolveInsightRange({ preset, compare: 'none' } as never, day, start).range;
		// A year from July: its quarters run July, October, January, April.
		expect(range('this_fy', '2026-11-29', 7)).toEqual({ from: '2026-07-01', to: '2026-11-29' });
		expect(range('last_fy', '2026-11-29', 7)).toEqual({ from: '2025-07-01', to: '2026-06-30' });
		expect(range('this_fy', '2026-06-30', 7)).toEqual({ from: '2025-07-01', to: '2026-06-30' });
		expect(range('this_quarter', '2026-11-29', 7)).toEqual({ from: '2026-10-01', to: '2026-11-29' });
		// A calendar year; and a year from February, whose quarters start in February, May, August, November.
		expect(range('last_fy', '2026-11-29', 1)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
		expect(range('this_quarter', '2026-11-29', 2)).toEqual({ from: '2026-11-01', to: '2026-11-29' });
		expect(range('this_quarter', '2026-01-15', 2)).toEqual({ from: '2025-11-01', to: '2026-01-15' });
	});
});

describe('buckets', () => {
	it('picks days, weeks or months by length', () => {
		expect(granularityFor({ from: '2026-11-01', to: '2026-11-30' })).toBe('day');
		expect(granularityFor({ from: '2026-01-01', to: '2026-11-30' })).toBe('week');
		expect(granularityFor({ from: '2024-04-01', to: '2026-11-30' })).toBe('month');
	});

	it('finds the start of each bucket', () => {
		expect(bucketStart('2026-11-29', 'day')).toBe('2026-11-29');
		expect(bucketStart('2026-11-29', 'week')).toBe('2026-11-23');
		expect(bucketStart('2026-11-29', 'month')).toBe('2026-11-01');
	});

	it('lists bucket starts, the first clamped to the range', () => {
		expect(bucketStarts({ from: '2026-11-25', to: '2026-12-02' }, 'week')).toEqual(['2026-11-25', '2026-11-30']);
		expect(bucketStarts({ from: '2026-10-30', to: '2026-11-02' }, 'month')).toEqual(['2026-10-30', '2026-11-01']);
	});

	it('clips seasons to the range and drops those outside it', () => {
		const list = [
			season('a', '2026-09-01', '2026-09-30'),
			season('b', '2026-10-15', '2026-12-31'),
			season('c', '2027-01-01', '2027-01-31'),
			season('d', '2026-11-05', '2026-11-06'),
		];
		expect(seasonsWithin({ from: '2026-09-15', to: '2026-11-30' }, list)).toEqual([
			season('a', '2026-09-15', '2026-09-30'),
			season('b', '2026-10-15', '2026-11-30'),
			season('d', '2026-11-05', '2026-11-06'),
		]);
	});
});
