import { describe, expect, it } from 'vitest';

import { AccountMoneyWrite, PartyOpening, PartyOpeningPayWrite, PartyOpeningWrite } from '../src/party-openings';

/** The opening balances of customers and suppliers: what the form may send. */
const write = {
	requestKey: 'party-opening-1',
	side: 'payable',
	kind: 'bill',
	number: 'NT/118',
	date: '2026-02-10',
	dueOn: '2026-02-25',
	amountINR: 47_200,
};
const problems = (over: object) =>
	PartyOpeningWrite.safeParse({ ...write, ...over }).error?.issues.map((issue) => issue.message) ?? [];

describe('an opening balance', () => {
	it('takes a bill with its due day, and an advance without one', () => {
		expect(PartyOpeningWrite.parse(write)).toMatchObject({ note: null, broughtIn: null });
		expect(problems({ kind: 'advance', dueOn: null })).toEqual([]);
	});

	it('needs the due day of a bill, never before the bill', () => {
		expect(problems({ dueOn: null })).toEqual(['opening_due_day_needed']);
		expect(problems({ dueOn: '2026-02-09' })).toEqual(['opening_due_before_bill']);
	});

	it('refuses nothing owed, more than two decimals and no number', () => {
		expect(problems({ amountINR: 0 })).toHaveLength(1);
		expect(problems({ amountINR: 10.555 })).toHaveLength(1);
		expect(problems({ number: '  ' })).toHaveLength(1);
	});

	it('is paid with no TDS asked: it was due when the bill was entered in the earlier books', () => {
		expect(PartyOpeningPayWrite.shape).not.toHaveProperty('tds');
	});

	it('stands with nothing settled on it until something is', () => {
		const day = '2026-03-31T10:00:00.000Z';
		const kept = PartyOpening.parse({
			...write,
			id: 'open_1',
			businessId: 'biz_1',
			partyName: 'Nila Traders',
			bookedOn: '2026-03-31',
			locationId: 'loc_1',
			journalVoucherId: 'jv_1',
			createdAt: day,
			createdBy: null,
			updatedAt: day,
			version: 0,
		});
		expect(kept).toMatchObject({ paidINR: 0, status: 'standing', paymentVouchers: [], undone: null });
	});

	it('puts account money on the oldest first when no part is named', () => {
		expect(AccountMoneyWrite.parse({ requestKey: 'money-ahead-1', amountINR: 500 }).allocations).toEqual([]);
	});
});
