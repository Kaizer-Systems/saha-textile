import type { YearEndStock } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { payrollOutsideNote, yearEndStockNote } from '../src/reports/year-close-notes';

/** Notes of a year's statements on what a person settled by their word (audit A-27, C-19). */

type Settled = YearEndStock['locations'][number];
const mark = { reason: 'The store was shut for repairs', by: 'adm_1', byName: 'Owner', at: '2027-04-12T05:00:00.000Z' };
const store = (over: Partial<Settled>): Settled =>
	({
		locationId: 'loc_1',
		name: 'Warehouse',
		how: 'worked_back',
		countId: 'sc_9',
		countNumber: 'SC/27-28/000001',
		countedOn: '2027-05-20',
		daysFromYearEnd: 50,
		mark,
		notCountedItems: null,
		...over,
	}) as Settled;
const note = (...rows: Partial<Settled>[]) => yearEndStockNote(rows.map(store), new Set(['loc_1'])).texts;

describe('the year-end stock’s note', () => {
	it('says a warehouse was not counted, with the reason', () => {
		expect(note({ how: 'not_counted', countedOn: null, daysFromYearEnd: null })).toEqual([
			{ place: 'Warehouse', months: [], reason: mark.reason, words: 'stockNotCounted', count: null },
		]);
	});

	it('says how many days after or before the year’s end a count was accepted', () => {
		expect(note({}, { daysFromYearEnd: -40, countedOn: '2027-02-19', countNumber: null })).toEqual([
			{
				place: 'Warehouse',
				months: [],
				reason: mark.reason,
				words: 'stockCountedAfter',
				count: { number: 'SC/27-28/000001', on: '2027-05-20', days: 50 },
			},
			{
				place: 'Warehouse',
				months: [],
				reason: mark.reason,
				words: 'stockCountedBefore',
				count: { number: '', on: '2027-02-19', days: 40 },
			},
		]);
	});

	it('says nothing of a warehouse no reason was given for, one counted on the day, or one outside the statement', () => {
		expect(note({ mark: null }, { locationId: 'loc_2' }, { countedOn: null }, { daysFromYearEnd: 0 })).toEqual([]);
	});
});

describe('the note on payroll paid outside the app', () => {
	it('reads the period’s months marked with the same reason as one line, in order', () => {
		const marks = {
			'2026-06': { reason: 'Paid in cash' },
			'2026-04': { reason: 'Paid in cash' },
			'2026-05': { reason: 'Old payroll' },
			'2026-03': { reason: 'Paid in cash' },
			'2027-04': { reason: 'Paid in cash' },
		};
		expect(payrollOutsideNote(marks, { from: '2026-04-01', to: '2027-03-31' })).toEqual({
			kind: 'payrollOutside',
			texts: [
				{
					words: 'payrollOutside',
					place: null,
					count: null,
					months: ['2026-04', '2026-06'],
					reason: 'Paid in cash',
				},
				{ words: 'payrollOutside', place: null, count: null, months: ['2026-05'], reason: 'Old payroll' },
			],
		});
	});
});
