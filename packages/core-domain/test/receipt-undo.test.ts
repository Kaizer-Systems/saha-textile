import { describe, expect, it } from 'vitest';

import { orderMoney, type OrderMoneyInput } from '../src/orders/order-money';
import {
	bounceDayRefusal,
	bouncedNote,
	paymentUndoRefusal,
	receiptTakenBack,
	receiptWay,
	returnedOnOf,
	tdsKeptShares,
} from '../src/orders/receipt-undo';

/**
 * "Cheque bounced" and "Receipt entered wrongly" (audit A-31): the money truth table. What an order is due once a
 * payment is taken back, by the one order money rule; what a bounced receipt keeps settled (its customer's TDS); and
 * which payments and days the two actions take.
 */
const base = (input: Partial<OrderMoneyInput>): OrderMoneyInput => ({
	cancelled: false,
	lines: [],
	couponINR: 0,
	shippingINR: 0,
	payments: [],
	...input,
});
const line = (lineTotalINR: number) => ({ lineTotalINR, quantity: 1, couponINR: 0 });
const figures = (input: Partial<OrderMoneyInput>) => {
	const money = orderMoney(base(input));
	return { worth: money.worthINR, received: money.receivedINR, due: money.dueINR };
};

describe('an order’s money after a payment is taken back (the order money rule, nothing patched)', () => {
	const order = { lines: [line(10_000)] };

	it.each([
		[
			'a cheque of ₹10,000 received',
			[{ id: 'p1', amountINR: 10_000, state: 'received' as const }],
			{ worth: 10_000, received: 10_000, due: 0 },
		],
		[
			'the same cheque bounced or entered wrongly: void, the whole order is due again',
			[{ id: 'p1', amountINR: 10_000, state: 'void' as const }],
			{ worth: 10_000, received: 0, due: 10_000 },
		],
		[
			'two payments, the second taken back: only it is due again',
			[
				{ id: 'p1', amountINR: 4_000, state: 'received' as const },
				{ id: 'p2', amountINR: 6_000, state: 'void' as const },
			],
			{ worth: 10_000, received: 4_000, due: 6_000 },
		],
		[
			'a receipt of ₹9,900 with ₹100 TDS bounced: its share is void and the TDS stays as its own payment',
			[
				{ id: 'share', amountINR: 10_000, state: 'void' as const },
				{ id: 'tds', amountINR: 100, state: 'received' as const },
			],
			{ worth: 10_000, received: 100, due: 9_900 },
		],
	])('%s', (_name, payments, expected) => {
		expect(figures({ ...order, payments })).toEqual(expected);
	});
});

describe('what a bounced receipt still settles: the TDS its customer deducted', () => {
	it.each([
		['no TDS: nothing stays', [{ orderId: 'a', amountINR: 5_000 }], 0, []],
		[
			'one order: the TDS stays on it',
			[{ orderId: 'a', amountINR: 10_000 }],
			100,
			[{ orderId: 'a', amountINR: 100 }],
		],
		[
			'split over two orders: oldest first, as the receipt settled them',
			[
				{ orderId: 'a', amountINR: 60 },
				{ orderId: 'b', amountINR: 9_940 },
			],
			100,
			[
				{ orderId: 'a', amountINR: 60 },
				{ orderId: 'b', amountINR: 40 },
			],
		],
		[
			'more TDS than the shares took: the rest stays on the account, as money left over does',
			[{ orderId: 'a', amountINR: 75.5 }],
			100,
			[{ orderId: 'a', amountINR: 75.5 }],
		],
		['a receipt that settled no order: the TDS stays on the account', [], 100, []],
		[
			'paise are kept exact',
			[
				{ orderId: 'a', amountINR: 0.1 },
				{ orderId: 'b', amountINR: 0.2 },
			],
			0.3,
			[
				{ orderId: 'a', amountINR: 0.1 },
				{ orderId: 'b', amountINR: 0.2 },
			],
		],
	])('%s', (_name, shares, tds, kept) => {
		expect(tdsKeptShares(shares, tds)).toEqual(kept);
		// What is un-allocated less what stays is never negative and never more than the receipt settled.
		const settled = shares.reduce((sum, share) => sum + Math.round(share.amountINR * 100), 0);
		const stays = kept.reduce((sum, share) => sum + Math.round(share.amountINR * 100), 0);
		expect(stays).toBeLessThanOrEqual(Math.min(settled, Math.round(tds * 100)));
	});
});

describe('which payments the two actions take', () => {
	const payment = (over: object = {}) => ({ state: 'received' as const, method: 'bankTransfer' as const, ...over });

	it.each([
		['a bank transfer typed in, on the order page', payment(), 'order', null],
		['a card machine payment typed in', payment({ method: 'card' }), 'order', null],
		['a gateway payment', payment({ method: 'gateway' }), 'order', 'payment_not_by_hand'],
		['a wallet payment', payment({ method: 'wallet' }), 'order', 'payment_not_by_hand'],
		[
			'a receipt’s share, tried on the order page',
			payment({ method: 'onAccount' }),
			'order',
			'payment_not_by_hand',
		],
		['a receipt’s share, taken back with its receipt', payment({ method: 'onAccount' }), 'receipt', null],
		['one already taken back', payment({ state: 'void' }), 'order', 'payment_not_received'],
		['one still pending at the bank', payment({ state: 'pending' }), 'order', 'payment_not_received'],
		['one refunded', payment({ state: 'refunded' }), 'order', 'payment_refunded'],
		['one part refunded', payment({ state: 'partRefunded' }), 'order', 'payment_refunded'],
		['one a refund has claimed ₹1 of', payment({ refundClaimedINR: 1 }), 'order', 'payment_refunded'],
		['one ₹0.01 has gone back from', payment({ refundedINR: 0.01 }), 'receipt', 'payment_refunded'],
	] as const)('%s', (_name, of, from, refusal) => {
		expect(paymentUndoRefusal(of, from)).toBe(refusal);
	});
});

describe('the day a bounce may carry: the bank’s return day', () => {
	it.each([
		['the day it was received', '2026-12-10', null],
		['a week later', '2026-12-17', null],
		['today', '2026-12-24', null],
		['tomorrow', '2026-12-25', 'bounce_in_future'],
		['the day before the receipt', '2026-12-09', 'bounce_before_receipt'],
	] as const)('%s', (_name, returnedOn, refusal) => {
		expect(bounceDayRefusal(returnedOn, '2026-12-10', '2026-12-24')).toBe(refusal);
	});
});

describe('how a business’s receipt was taken back, by its rows on the account', () => {
	it.each([
		['one that stands, with the TDS deducted', ['receipt', 'tdsDeducted'], null],
		['a bounced one, with its charge', ['receipt', 'tdsDeducted', 'receiptBounced', 'bounceCharge'], 'bounced'],
		['one entered wrongly', ['receipt', 'tdsDeducted', 'receiptReversed', 'reversal'], 'entered_wrongly'],
	] as const)('%s', (_name, kinds, way) => {
		expect(receiptTakenBack(kinds.map((kind) => ({ kind })))).toBe(way);
	});
});

describe('how a business’s receipt came, by its own row', () => {
	const landsBy = { methodId: 'pm_card', instrumentId: 'pm_plutus2' };
	it.each([
		['its own way of paying', { method: 'cheque', note: 'cheque · 001122' }, { method: 'cheque' }],
		['an older row, by its note', { note: 'bankTransfer · NEFT 1' }, { method: 'bankTransfer' }],
		[
			'marked against a Payment methods row',
			{ method: 'card', note: null, landsBy },
			{ method: 'card', ...landsBy },
		],
		['a card whose machine was not kept', { method: 'card', note: 'card' }, null],
		['a note that says no way of paying', { note: 'NEFT 1' }, null],
		['no note', { note: null }, null],
	] as const)('%s', (_name, row, way) => {
		expect(receiptWay(row)).toEqual(way);
	});
});

describe('the day a bounced receipt was returned on, read back from its row', () => {
	const bounced = (note: string | null) => [
		{ kind: 'receipt' as const, note: 'cheque · Returned on 2026-04-01: no' },
		{ kind: 'receiptBounced' as const, note },
	];
	it.each([
		['as the bounce wrote it', bounced(bouncedNote('2026-04-05', 'Funds insufficient')), '2026-04-05'],
		['a row without the words', bounced('Funds insufficient'), null],
		['a row without a note', bounced(null), null],
		['a receipt that stands', bounced('').slice(0, 1), null],
	])('%s', (_name, rows, day) => {
		expect(returnedOnOf(rows)).toBe(day);
	});
});
