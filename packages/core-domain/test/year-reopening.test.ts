import { describe, expect, it } from 'vitest';

import {
	finaliseRefusal,
	reopenAnswerRefusal,
	reopenRefusal,
	reopenRequestStands,
	waitsForYearBefore,
	yearBeside,
	yearStanding,
} from '../src/ledger/year-close';

/** Reopening and finalising a closed year (audit C-10), and closing years in order (DT-06). */

describe('a year’s place among the others', () => {
	it('names the year after and the year before, across a century too', () => {
		expect(yearBeside('2026-27', 1)).toBe('2027-28');
		expect(yearBeside('2026-27', -1)).toBe('2025-26');
		expect(yearBeside('2098-99', 1)).toBe('2099-00');
	});

	it('is open, closed or finalised', () => {
		expect(yearStanding(null)).toBe('open');
		expect(yearStanding({ closedAt: null, finalised: {} })).toBe('open');
		expect(yearStanding({ closedAt: '2027-04-12T05:00:00.000Z' })).toBe('closed');
		expect(yearStanding({ closedAt: '2027-04-12T05:00:00.000Z', finalised: { basis: 'audited' } })).toBe(
			'finalised',
		);
	});

	it('waits for the year before only when that year is inside the books and still open', () => {
		const before = { previousYearEnd: '2026-03-31', booksStartOn: '2025-04-01', previousStanding: 'open' as const };
		expect(waitsForYearBefore(before)).toBe(true);
		expect(waitsForYearBefore({ ...before, previousStanding: 'closed' })).toBe(false);
		expect(waitsForYearBefore({ ...before, booksStartOn: '2026-04-01' })).toBe(false);
		expect(waitsForYearBefore({ ...before, booksStartOn: null })).toBe(false);
	});
});

describe('asking to reopen a year', () => {
	it('is for the latest closed year that is not finalised', () => {
		expect(reopenRefusal({ standing: 'closed', laterClosed: null })).toBeNull();
		expect(reopenRefusal({ standing: 'open', laterClosed: null })).toBe('year_not_closed');
		expect(reopenRefusal({ standing: 'finalised', laterClosed: null })).toBe('year_finalised');
		expect(reopenRefusal({ standing: 'closed', laterClosed: '2027-28' })).toBe('year_later_closed');
	});

	it('stands until the end of its last day', () => {
		expect(reopenRequestStands(null, '2027-05-01')).toBe(false);
		expect(reopenRequestStands({}, '2027-05-01')).toBe(true);
		expect(reopenRequestStands({ lapsesOn: '2027-05-01' }, '2027-05-01')).toBe(true);
		expect(reopenRequestStands({ lapsesOn: '2027-05-01' }, '2027-05-02')).toBe(false);
	});

	it('is answered by a second person, on the request they read, before it lapses', () => {
		const asked = {
			request: { id: 'rq_2', askedBy: 'adm_1', lapsesOn: '2027-05-10' },
			requestId: 'rq_2',
			answeredBy: 'adm_2',
			today: '2027-05-10',
		};
		expect(reopenAnswerRefusal(asked)).toBeNull();
		expect(reopenAnswerRefusal({ ...asked, request: null })).toBe('year_reopen_no_request');
		expect(reopenAnswerRefusal({ ...asked, requestId: 'rq_1' })).toBe('year_reopen_no_request');
		expect(reopenAnswerRefusal({ ...asked, today: '2027-05-11' })).toBe('year_reopen_request_lapsed');
		expect(reopenAnswerRefusal({ ...asked, answeredBy: 'adm_1' })).toBe('year_reopen_not_the_asker');
		expect(reopenAnswerRefusal({ ...asked, answeredBy: null })).toBe('year_reopen_not_the_asker');
	});
});

describe('marking a year finalised', () => {
	it('is done once, on a closed year, on a day after its last one that has come', () => {
		const mark = { standing: 'closed' as const, on: '2027-09-20', yearEnd: '2027-03-31', today: '2027-09-20' };
		expect(finaliseRefusal(mark)).toBeNull();
		expect(finaliseRefusal({ ...mark, standing: 'open' })).toBe('year_not_closed');
		expect(finaliseRefusal({ ...mark, standing: 'finalised' })).toBe('year_finalised');
		expect(finaliseRefusal({ ...mark, on: '2027-09-21' })).toBe('finalised_day_in_future');
		expect(finaliseRefusal({ ...mark, on: '2027-03-31' })).toBe('finalised_day_inside_year');
		expect(finaliseRefusal({ ...mark, on: '2027-04-01' })).toBeNull();
	});
});
