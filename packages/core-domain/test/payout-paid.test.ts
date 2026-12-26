import { describe, expect, it } from 'vitest';

import { paidBeyond, rowsPaidBeyond, stillToPayOut, stillWaiting } from '../src/settlements/payout-paid';

/** Audit C-13: when a payout row pays a payment more than is left of it. */
const rupees = { amountINR: 1_000, currency: 'INR', amount: 1_000 };
/** US$ 12.00, ₹1,000 on the order; PayPal's own rate brought ₹20 less: ₹980 for the whole of it. */
const dollars = {
	amountINR: 1_000,
	currency: 'USD',
	amount: 12,
	expected: { chargesPaise: 5_000, gstPaise: 0, netPaise: 93_000, exchangePaise: -2_000, source: 'gateway' as const },
};
/** ¥1,800 at ₹0.55: one yen is 55 paise, and there is nothing smaller. */
const yen = {
	...dollars,
	amountINR: 990,
	currency: 'JPY',
	amount: 1_800,
	expected: { ...dollars.expected, exchangePaise: 0 },
};
const untold = { ...dollars, expected: null };

describe('a payout row against what is left of its payment', () => {
	it.each([
		['a payment paid out whole', rupees, 0, 100_000],
		['the first part of it', rupees, 0, 40_000],
		['its last part', rupees, 40_000, 60_000],
		['less than what is left', rupees, 40_000, 59_999],
		['a row that pays nothing: a refund or a chargeback taken off', rupees, 100_000, 0],
		['dollars, at the gateway’s own rate', dollars, 0, 98_000],
		['dollars in two parts', dollars, 49_000, 49_000],
		['dollars, half a cent of rounding', dollars, 0, 98_040],
		['yen, less than half a yen of rounding', yen, 0, 99_020],
		['dollars whose rate the gateway never told, paid the first time', untold, 0, 104_000],
		['the same, in two parts that come to its rupees', untold, 60_000, 40_000],
	])('passes %s', (_what, payment, before, row) => {
		expect(paidBeyond(payment, before, row)).toBeNull();
	});

	it.each([
		['the same payment again', rupees, 100_000, 100_000, ['INR', 1_000, 1_000, 0, 1_000]],
		['one paisa more than is left', rupees, 40_000, 60_001, ['INR', 1_000, 400, 600, 600.01]],
		['more than the payment, the first time', rupees, 0, 100_100, ['INR', 1_000, 0, 1_000, 1_001]],
		['a part after more than the whole was accepted', rupees, 150_000, 10_000, ['INR', 1_000, 1_500, 0, 100]],
		['dollars again', dollars, 98_000, 98_000, ['USD', 12, 12, 0, 12]],
		// ₹20 looks left on the order's rupees; at PayPal's rate nothing is.
		['dollars paid whole, then the ₹20 the rate took', dollars, 98_000, 2_000, ['USD', 12, 12, 0, 0.24]],
		['yen, one yen more', yen, 0, 99_055, ['JPY', 1_800, 0, 1_800, 1_801]],
		['dollars whose rate was never told, again', untold, 98_000, 98_000, ['INR', 1_000, 980, 20, 980]],
		['a payment of nothing', { ...rupees, amountINR: 0, amount: 0 }, 0, 500, ['INR', 0, 0, 0, 5]],
	])('names %s', (_what, payment, before, row, [currency, amount, paid, left, pays]) => {
		expect(paidBeyond(payment, before, row)).toEqual({ currency, amount, paid, left, pays });
	});
});

describe('what a gateway still has to pay out of a payment', () => {
	it.each([
		['all of it while no payout paid it', rupees, 0, 100_000],
		['the rest after a part', rupees, 60_000, 40_000],
		['nothing once it is paid', rupees, 100_000, 0],
		['nothing when more than the whole was paid', rupees, 120_000, 0],
		['the rest, less what was refunded meanwhile', { ...rupees, refundedINR: 300 }, 60_000, 10_000],
		['nothing when the refund is the rest of it', { ...rupees, refundedINR: 400 }, 60_000, 0],
		['dollars at the gateway’s own rate', dollars, 0, 98_000],
		['nothing of dollars paid whole at that rate', dollars, 98_000, 0],
		['half of the dollars', dollars, 49_000, 49_000],
		['nothing of dollars whose rate was never told, once a payout paid them', untold, 97_000, 0],
	])('is %s', (_what, payment, paid, left) => {
		expect(stillToPayOut(payment, paid)).toBe(left);
	});
});

describe('the rows of a payout file against the payouts before them', () => {
	const pays = (paymentId: string | null, grossPaise: number) => ({ paymentId, grossPaise });
	const payments = new Map([
		['pay_1', rupees],
		['pay_2', rupees],
	]);
	const earlier = [
		{ paymentId: 'pay_1', paise: 60_000, provider: 'CCAvenue', payoutReference: 'UTR1', date: '2026-11-02' },
	];

	it('asks each row with what the books and the rows before it paid, and names those payouts', () => {
		const file = [
			{
				payoutReference: 'UTR2',
				date: '2026-11-09',
				// The rest of the first payment, a payment no order was found for, a refund row, and one whose record is gone.
				rows: [pays('pay_1', 40_000), pays(null, 5_000), pays('pay_2', 0), pays('pay_9', 100_000)],
			},
			{ payoutReference: 'UTR3', date: '2026-11-16', rows: [pays('pay_1', 40_000), pays('pay_2', 100_000)] },
		];
		expect(rowsPaidBeyond(file, 'CC Avenue', payments, earlier)).toEqual([
			[null, null, null, null],
			[
				{
					currency: 'INR',
					amount: 1_000,
					paid: 1_000,
					left: 0,
					pays: 400,
					by: [
						{ provider: 'CCAvenue', payoutReference: 'UTR1', date: '2026-11-02' },
						{ provider: 'CC Avenue', payoutReference: 'UTR2', date: '2026-11-09' },
					],
				},
				null,
			],
		]);
	});
});

describe('payments a gateway still owes', () => {
	it('adds up what each payment’s payouts paid, and leaves out one paid in full', () => {
		const payment = (id: string) => ({ id, ...rupees });
		expect(
			stillWaiting([payment('p1'), payment('p2'), payment('p3')], [
				{ paymentId: 'p1', paise: 30_000 },
				{ paymentId: 'p1', paise: 20_000 },
				{ paymentId: 'p2', paise: 100_000 },
			] as never).map((one) => [one.payment.id, one.paidPaise, one.leftPaise]),
		).toEqual([
			['p1', 50_000, 50_000],
			['p3', 0, 100_000],
		]);
	});
});
