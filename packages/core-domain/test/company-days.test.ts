import type { Director, PartnerDeed } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { booksStartDays, companyDaysChanged, newDeedDays } from '../src/company/company-days';

const director = (id: string, since: string): Director => ({ id, name: id, din: '', since, paidAs: 'none' });
const deed = (from: string | null, to: string): PartnerDeed => ({
	from,
	to,
	interestBasis: 'daily',
	lossYearCharges: false,
	partners: [],
});

describe('what limits the day the books start', () => {
	const books = { earliestEntryOn: '2026-04-05', openingBalancesOn: '2026-03-31' };

	it('is what they already hold, and for all but an Administrator the day set now', () => {
		expect(booksStartDays({ current: '2026-04-01', superAdmin: false, ...books })).toEqual({
			follows: [{ event: 'booksStartSet', on: '2026-04-01' }],
			precedes: [
				{ event: 'firstEntry', on: '2026-04-05' },
				{ event: 'afterOpening', on: '2026-04-01' },
			],
		});
		expect(booksStartDays({ current: '2026-04-01', superAdmin: true, ...books }).follows).toEqual([]);
	});

	it('is nothing for books that hold nothing yet', () => {
		const empty = { current: null, superAdmin: false, earliestEntryOn: null, openingBalancesOn: null };
		const { follows, precedes } = booksStartDays(empty);
		expect([...follows, ...precedes].map(({ on }) => on)).toEqual([null, null, null]);
	});
});

it('a new deed starts the day after the one in force began at the earliest, and any day after one with no start', () => {
	expect(newDeedDays('2026-04-01').follows).toEqual([{ event: 'afterDeed', on: '2026-04-02' }]);
	expect(newDeedDays(null).follows).toEqual([{ event: 'afterDeed', on: null }]);
	expect(newDeedDays(undefined).follows[0]?.on).toBeUndefined();
});

describe('the days a save of the company changes', () => {
	it('asks about a deed and a director that are new or moved, with where each stands in the request', () => {
		const before = {
			deedFrom: '2024-04-01',
			directors: [director('a', '2020-01-01'), director('b', '2021-01-01')],
		};
		const next = {
			deedFrom: '2026-04-01',
			earlierDeeds: [deed(null, '2024-03-31'), deed('2024-04-01', '2026-03-31')],
			directors: [director('a', '2020-01-01'), director('b', '2021-06-01'), director('c', '2026-12-26')],
		};
		expect(companyDaysChanged(before, next)).toEqual([
			{
				field: 'company.deedFrom',
				value: '2026-04-01',
				path: 'profile.deedFrom',
				record: { follows: [{ event: 'afterDeed', on: '2024-04-02' }] },
			},
			{
				field: 'company.directorSince',
				value: '2021-06-01',
				path: 'profile.directors.1.since',
				record: {},
			},
			{
				field: 'company.directorSince',
				value: '2026-12-26',
				path: 'profile.directors.2.since',
				record: {},
			},
		]);
	});

	it('asks about nothing that stands as it was saved, nor about a deed whose day is emptied', () => {
		const saved = { deedFrom: '2024-04-01', earlierDeeds: [], directors: [director('a', '2020-01-01')] };
		expect(companyDaysChanged(saved, saved)).toEqual([]);
		expect(companyDaysChanged(saved, { ...saved, deedFrom: null })).toEqual([]);
	});

	it('asks about every day of a company saved for the first time', () => {
		const next = { deedFrom: '2024-04-01', earlierDeeds: [], directors: [director('a', '2020-01-01')] };
		expect(companyDaysChanged(null, next).map(({ field }) => field)).toEqual([
			'company.deedFrom',
			'company.directorSince',
		]);
	});
});
