import { describe, expect, it } from 'vitest';

import { cashInShare, cashReceiptProblem, type CashBuyer, type CashReceived } from '../src';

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
