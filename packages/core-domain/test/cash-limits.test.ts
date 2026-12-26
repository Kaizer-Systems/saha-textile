import { describe, expect, it } from 'vitest';

import {
	belowSince,
	cashBuyerOf,
	cashInShare,
	cashReceiptProblem,
	cashTakenOut,
	firstCashShort,
	freeInBox,
	type CashBuyer,
	type CashDay,
	type CashReceived,
} from '../src';

/**
 * The money truth table of the limit on cash from one person. The limit here is ₹2,00,000 (rule data in the app). The
 * law's tests are judged each by itself: one day, and one order.
 */
const LIMIT = 20_000_000;
const lakh = (value: number) => value * 10_000_000;
const buyer = (over: Partial<CashBuyer> = {}): CashBuyer => ({
	customerId: null,
	businessId: null,
	gstin: null,
	mobile: null,
	...over,
});
const priya = buyer({ customerId: 'cus_priya', mobile: '9830012345' });
const taken = (paise: number, by: CashBuyer, orderId: string | null = 'ord_other'): CashReceived => ({
	orderId,
	paise,
	buyer: by,
});

interface Case {
	paise: number;
	by?: CashBuyer;
	sameDay?: CashReceived[];
	sameOrders?: CashReceived[];
}
/** One receipt for order A, judged. */
const judge = ({ paise, by = priya, sameDay = [], sameOrders = [] }: Case) =>
	cashReceiptProblem({
		limitPaise: LIMIT,
		buyer: by,
		paise,
		orders: [{ orderId: 'ord_a', paise }],
		sameDay,
		sameOrders,
	});

describe('the limit on cash from one person', () => {
	it.each<[string, Case, ReturnType<typeof judge>]>([
		['a rupee under the limit is taken', { paise: LIMIT - 100 }, null],
		['the limit itself is refused', { paise: LIMIT }, { test: 'day', takenPaise: 0, orderId: null }],
		[
			'two receipts in one day that together reach it',
			{ paise: lakh(1), sameDay: [taken(lakh(1), priya)] },
			{ test: 'day', takenPaise: lakh(1), orderId: null },
		],
		['the same two a paisa short of it', { paise: lakh(1) - 1, sameDay: [taken(lakh(1), priya)] }, null],
		[
			'one buyer by mobile, typed with its country code at the other till',
			{ paise: lakh(1), sameDay: [taken(lakh(1), buyer({ mobile: '+91 98300 12345' }))] },
			{ test: 'day', takenPaise: lakh(1), orderId: null },
		],
		[
			'one buyer by the mobile an order keeps with its calling code, and as typed at a till',
			{
				paise: lakh(1),
				sameDay: [taken(lakh(1), buyer({ mobile: { countryCallingCode: '91', number: '9830012345' } }))],
			},
			{ test: 'day', takenPaise: lakh(1), orderId: null },
		],
		[
			'one buyer abroad by the calling code and the number together',
			{
				paise: lakh(1),
				by: buyer({ mobile: '+65 9123 4567' }),
				sameDay: [taken(lakh(1), buyer({ mobile: { countryCallingCode: '65', number: '91234567' } }))],
			},
			{ test: 'day', takenPaise: lakh(1), orderId: null },
		],
		[
			'one business by the PAN inside two States’ GSTINs',
			{
				paise: lakh(1),
				by: buyer({ gstin: '19ABCDE1234F1Z5' }),
				sameDay: [taken(lakh(1), buyer({ gstin: '27ABCDE1234F1Z9' }))],
			},
			{ test: 'day', takenPaise: lakh(1), orderId: null },
		],
		[
			'one business by its PAN alone against its GSTIN',
			{
				paise: lakh(1),
				by: buyer({ gstin: '19ABCDE1234F1Z5' }),
				sameDay: [taken(lakh(1), buyer({ pan: 'abcde1234f' }), null)],
			},
			{ test: 'day', takenPaise: lakh(1), orderId: null },
		],
		[
			'someone else’s cash that day does not count',
			{ paise: lakh(1), sameDay: [taken(lakh(1.5), buyer({ customerId: 'cus_rina', mobile: '9000000001' }))] },
			null,
		],
		[
			'two walk-ins who gave nothing are not taken for one person',
			{ paise: lakh(1), by: buyer(), sameDay: [taken(lakh(1.5), buyer())] },
			null,
		],
		[
			'part payments of one order on two days that together reach it',
			{ paise: lakh(0.5), sameOrders: [taken(lakh(1.5), priya, 'ord_a')] },
			{ test: 'order', takenPaise: lakh(1.5), orderId: 'ord_a' },
		],
		[
			'cash paid back after a lost card dispute, beside cash the same order had already',
			// The card payment the bank took back was no cash; ₹1,20,000 on delivery was, and ₹80,000 is paid back now.
			{ paise: lakh(0.8), sameOrders: [taken(lakh(1.2), priya, 'ord_a')] },
			{ test: 'order', takenPaise: lakh(1.2), orderId: 'ord_a' },
		],
		[
			'the day and the order are two tests, never added together',
			// ₹1,50,000 for this order last week, ₹1,00,000 today for another, ₹40,000 now: 1,40,000 the day, 1,90,000 the order.
			{
				paise: lakh(0.4),
				sameDay: [taken(lakh(1), priya)],
				sameOrders: [taken(lakh(1.5), priya, 'ord_a')],
			},
			null,
		],
		[
			'cash for this order taken today is in both tests, once in each',
			{
				paise: lakh(0.9),
				sameDay: [taken(lakh(1), priya, 'ord_a')],
				sameOrders: [taken(lakh(1), priya, 'ord_a')],
			},
			null,
		],
	])('%s', (_name, input, expected) => {
		expect(judge(input)).toEqual(expected);
	});

	it('a receipt on account is judged on each order it settles by that order’s share', () => {
		const judged = (sharePaise: number) =>
			cashReceiptProblem({
				limitPaise: LIMIT,
				buyer: buyer({ businessId: 'biz_1' }),
				paise: lakh(1.5),
				orders: [
					{ orderId: 'ord_a', paise: lakh(1.5) - sharePaise },
					{ orderId: 'ord_b', paise: sharePaise },
				],
				sameDay: [],
				sameOrders: [taken(lakh(1.5), buyer({ businessId: 'biz_1' }), 'ord_b')],
			});
		expect(judged(lakh(0.4))).toBeNull();
		expect(judged(lakh(0.5))).toEqual({ test: 'order', takenPaise: lakh(1.5), orderId: 'ord_b' });
	});

	it.each([
		// ₹99,000 in cash and ₹1,000 of TDS settle ₹1,00,000: a ₹50,000 share holds ₹49,500 of cash.
		[5_000_000, 9_900_000, 100_000, 4_950_000],
		[5_000_000, 5_000_000, 0, 5_000_000],
		[0, 0, 0, 0],
	])('a share of %d paise of a receipt of %d with %d of TDS holds %d of cash', (share, receipt, tds, cash) => {
		expect(cashInShare(share, receipt, tds)).toBe(cash);
	});
});

/** V-10: cash cannot be less than nothing, on the day it goes out or on any day since. Rupees here, paise in the rule. */
const days = (rows: Record<string, number>): CashDay[] =>
	Object.entries(rows).map(([day, rupees]) => ({ date: `2026-12-${day}`, paise: rupees * 100 }));

describe('cash that would be less than nothing', () => {
	it.each<
		[
			string,
			{ before: number; held: Record<string, number>; entry: Record<string, number> },
			[string, number] | null,
		]
	>([
		// `held` has the entry in it already, as the ledger does when it is judged.
		['all that is held is paid out', { before: 500, held: { 10: -500 }, entry: { 10: -500 } }, null],
		['a rupee more than is held', { before: 500, held: { 10: -501 }, entry: { 10: -501 } }, ['10', 1]],
		['nothing held at all', { before: 0, held: { 10: -300 }, entry: { 10: -300 } }, ['10', 300]],
		['cash that came in the same day counts', { before: 0, held: { 10: 0 }, entry: { 10: -300 } }, null],
		[
			'cash that came in the day after does not',
			{ before: 0, held: { 10: -300, 11: 300 }, entry: { 10: -300 } },
			['10', 300],
		],
		[
			'dated back, it fits its own day and leaves a later one short',
			// ₹1,000 held, ₹900 paid on the 15th; ₹200 more is dated the 10th.
			{ before: 1000, held: { 10: -200, 15: -900 }, entry: { 10: -200 } },
			['15', 100],
		],
		[
			'a receipt taken back leaves the days since it short',
			{ before: 0, held: { 10: 0, 12: -400 }, entry: { 10: -500 } },
			['12', 400],
		],
		[
			'a day already below nothing is not the entry’s fault when it makes it no worse',
			// ₹500 short since the 5th; a receipt of ₹200 dated the 10th leaves ₹300 short.
			{ before: -500, held: { 10: 200 }, entry: { 10: 200 } },
			null,
		],
		[
			'an edit from ₹800 to ₹900 is judged by what it adds',
			// ₹800 held and paid out; the version's reversal and the new version together take ₹100 more.
			{ before: 800, held: { 10: -900 }, entry: { 10: -100 } },
			['10', 100],
		],
	])('%s', (_name, { before, held, entry }, expected) => {
		const short = firstCashShort({ beforePaise: before * 100, days: days(held) }, days(entry));
		expect(short).toEqual(expected && { date: `2026-12-${expected[0]}`, shortPaise: expected[1] * 100 });
	});

	it('counts only the cash ledgers an entry leaves with less, an edit and what it replaces together', () => {
		const entry = (date: string, lines: [string, number][]) => ({
			date,
			lines: lines.map(([ledgerId, paise]) => ({
				ledgerId,
				debitPaise: Math.max(paise, 0),
				creditPaise: Math.max(-paise, 0),
			})),
		});
		const cash = new Set(['till', 'cash']);
		expect(
			cashTakenOut(
				[
					entry('2026-12-10', [
						['till', -500],
						['bank', 500],
					]),
				],
				cash,
			),
		).toEqual([['till', [{ date: '2026-12-10', paise: -500 }]]]);
		// Cash in, and money that moved between two bank ledgers.
		expect(
			cashTakenOut(
				[
					entry('2026-12-10', [
						['cash', 500],
						['bank', -500],
					]),
				],
				cash,
			),
		).toEqual([]);
		// Between two of our own: only the one it left.
		expect(
			cashTakenOut(
				[
					entry('2026-12-10', [
						['cash', 500],
						['till', -500],
					]),
				],
				cash,
			),
		).toEqual([['till', [{ date: '2026-12-10', paise: -500 }]]]);
		// An edit that changes only the words takes nothing out.
		const paid = entry('2026-12-10', [
			['till', -500],
			['expense', 500],
		]);
		const undone = entry('2026-12-10', [
			['till', 500],
			['expense', -500],
		]);
		expect(cashTakenOut([undone, paid], cash)).toEqual([]);
		// An edit to an earlier day takes the cash out sooner.
		expect(
			cashTakenOut(
				[
					undone,
					entry('2026-12-05', [
						['till', -500],
						['expense', 500],
					]),
				],
				cash,
			),
		).toEqual([
			[
				'till',
				[
					{ date: '2026-12-05', paise: -500 },
					{ date: '2026-12-10', paise: 500 },
				],
			],
		]);
	});

	it.each<[string, Record<string, number>, number, [string, number] | null]>([
		['a current account at nothing', { 10: 500, 11: -500 }, 0, null],
		['below nothing since the 11th, by what it is short today', { 10: 500, 11: -700, 14: -100 }, 0, ['11', 300]],
		['back above nothing', { 10: -200, 12: 900 }, 0, null],
		['below again: since the second time', { 10: -200, 12: 900, 15: -800 }, 0, ['15', 100]],
		['an overdraft within its limit', { 10: -4000 }, -5000, null],
		['an overdraft past its limit', { 10: -4000, 12: -1500 }, -5000, ['12', 500]],
	])('a bank account, %s', (_name, rows, floor, expected) => {
		expect(belowSince(days(rows), floor * 100)).toEqual(
			expected && { since: `2026-12-${expected[0]}`, shortPaise: expected[1] * 100 },
		);
	});
});

describe('a box, and an order’s buyer', () => {
	it('can still give what should be in it less the deposits and moves already asked for', () => {
		expect(freeInBox(50_000, [{ amountPaise: 20_000 }, { amountPaise: 5_000 }])).toBe(25_000);
		expect(freeInBox(50_000, [])).toBe(50_000);
	});

	it('lists every box cash was taken out of, in one order', () => {
		const less = (box: string, other: string) => ({
			date: '2026-12-10',
			lines: [
				{ ledgerId: box, debitPaise: 0, creditPaise: 500 },
				{ ledgerId: other, debitPaise: 500, creditPaise: 0 },
			],
		});
		const out = cashTakenOut([less('till', 'expense'), less('cash', 'expense')], new Set(['till', 'cash']));
		expect(out.map(([ledgerId]) => ledgerId)).toEqual(['cash', 'till']);
	});

	it('knows the buyer by the customer, else by the account that ordered, else by nothing', () => {
		const mobile = { countryCallingCode: '91', number: '9000000000' };
		expect(cashBuyerOf({ userId: 'usr_1', buyer: { customerId: 'cus_1', mobile } })).toEqual(
			buyer({ customerId: 'cus_1', mobile }),
		);
		expect(cashBuyerOf({ userId: 'usr_1', buyer: { businessId: 'biz_1', gstin: '19AAAAA0000A1Z5' } })).toEqual(
			buyer({ customerId: 'usr_1', businessId: 'biz_1', gstin: '19AAAAA0000A1Z5' }),
		);
		expect(cashBuyerOf({})).toEqual(buyer());
	});
});
