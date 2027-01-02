import type { OrderPayment } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	gatewayRefundReference,
	creditNoteRefundShares,
	creditNotesTook,
	proRataParts,
	refundablePayments,
	refundInPaymentCurrency,
	refundLeft,
	refundPart,
	refundStatusOf,
	refundVoucherPosting,
} from '../src/invoicing/refund-voucher-rules';

describe('refund vouchers (accounts brief C, Rule 51)', () => {
	it('makes a gateway refund reference of at most 30 letters and digits, the same every time', () => {
		expect(gatewayRefundReference('RF', 'pay_45a292d4-cfd2-41dd-928f-8e04704eb182')).toBe(
			'RFpay45a292d4cfd241dd928f8e047',
		);
		expect(gatewayRefundReference('CN', 'cn_1')).toBe('CNcn1');
	});

	it('reads the gateway’s answer as refunded, failed or waiting', () => {
		expect(refundStatusOf('accepted')).toBe('refunded');
		expect(refundStatusOf('duplicate')).toBe('refunded');
		expect(refundStatusOf('refused')).toBe('failed');
		expect(refundStatusOf(null)).toBe('waiting_for_gateway');
	});

	it('gives back only received money with a receipt', () => {
		const payment = (patch: Partial<OrderPayment>) =>
			({ id: 'p', state: 'received', amountINR: 100, receiptNumber: 'RC/1', ...patch }) as OrderPayment;
		expect(
			refundablePayments([
				payment({ id: 'a' }),
				payment({ id: 'b', state: 'refunded' }),
				payment({ id: 'c', amountINR: 0 }),
				payment({ id: 'd', receiptNumber: null }),
			]).map((p) => p.id),
		).toEqual(['a']);
	});

	it('takes the advance off against the gateway or the bank', () => {
		expect(refundVoucherPosting(2_600, { role: 'gateway_clearing' })).toEqual([
			{ ledger: { role: 'customer_advances' }, debitPaise: 260_000 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 260_000 },
		]);
		expect(refundVoucherPosting(10.005, { id: 'led_hdfc' })[1]).toEqual({
			ledger: { id: 'led_hdfc' },
			creditPaise: 1_001,
		});
	});

	it('keeps the 6% of a cancelled PayPal order as Other income, the rest going to the wallet', () => {
		// Owner, 30 Nov (CA A2.10): the PayPal mark-up given back on top, a cost we bear; none when it is ₹0.
		expect(
			refundVoucherPosting(10_000, { id: 'led_wallet' }, 0, { ledger: { id: 'led_markup' }, amountINR: 600 }),
		).toEqual([
			{ ledger: { role: 'customer_advances' }, debitPaise: 1_000_000 },
			{ ledger: { id: 'led_markup' }, debitPaise: 60_000 },
			{ ledger: { id: 'led_wallet' }, creditPaise: 1_060_000 },
		]);
		expect(
			refundVoucherPosting(10_000, { id: 'led_wallet' }, 0, { ledger: { id: 'led_markup' }, amountINR: 0 }),
		).toEqual([
			{ ledger: { role: 'customer_advances' }, debitPaise: 1_000_000 },
			{ ledger: { id: 'led_wallet' }, creditPaise: 1_000_000 },
		]);
		expect(refundVoucherPosting(8_836, { id: 'led_wallet' }, 564)).toEqual([
			{ ledger: { role: 'customer_advances' }, debitPaise: 940_000 },
			{ ledger: { id: 'led_wallet' }, creditPaise: 883_600 },
			{ ledger: { role: 'other_income' }, creditPaise: 56_400 },
		]);
	});
});

describe('refundInPaymentCurrency (FX8: what they paid, in their currency)', () => {
	const dollars = { currency: 'USD', amount: 121, amountINR: 10_000 };

	it('gives a whole payment back exactly as paid, whatever the rupees say', () => {
		expect(refundInPaymentCurrency(dollars, 10_000)).toEqual({ currency: 'USD', amountMinor: 12_100 });
	});

	it('gives a part back as the same share of what was paid, never a fresh conversion', () => {
		expect(refundInPaymentCurrency(dollars, 2_500)).toEqual({ currency: 'USD', amountMinor: 3_025 });
		expect(refundInPaymentCurrency({ currency: 'INR', amount: 4_999.5, amountINR: 4_999.5 }, 1_200.25)).toEqual({
			currency: 'INR',
			amountMinor: 120_025,
		});
	});
});

describe('refundPart (FX8: the last part gives back what is left)', () => {
	const dollars = { id: 'pay_1', currency: 'USD', amount: 100.01, amountINR: 9_000 };
	/** Parts of a payment one after another, as vouchers keep them: what each gave back, and what is left at the end. */
	const inParts = (payment: typeof dollars, parts: readonly number[]) => {
		const made: { paymentId: string; amountINR: number; amount: number }[] = [];
		const given = parts.map((paise) => {
			const part = refundPart(payment, paise, refundLeft(payment, made));
			made.push({ paymentId: payment.id, amountINR: paise / 100, amount: part.amountMinor / 100 });
			return part;
		});
		return { given, left: refundLeft(payment, made) };
	};
	const halves = [450_000, 450_000];
	const thirds = [300_000, 300_000, 300_000];

	it('gives two and three equal parts of an odd number of cents back to the cent', () => {
		const two = inParts(dollars, halves);
		expect(two.given.map((part) => part.amountMinor)).toEqual([5_001, 5_000]);
		expect(two.given.every((part) => part.fits && part.currency === 'USD')).toBe(true);
		expect(two.left).toMatchObject({ inrPaise: 0, minor: 0 });
		const three = inParts(dollars, thirds);
		expect(three.given.map((part) => part.amountMinor)).toEqual([3_334, 3_334, 3_333]);
		expect(three.left).toMatchObject({ inrPaise: 0, minor: 0 });
	});

	it('gives back exactly what was paid, whatever it was and however it is parted', () => {
		for (let cents = 9_000; cents < 9_200; cents += 1)
			for (const parts of [halves, thirds, [123_457, 400_001, 376_542], [1_00, 899_900]]) {
				const { given, left } = inParts({ ...dollars, amount: cents / 100 }, parts);
				expect(given.every((part) => part.fits)).toBe(true);
				expect(given.reduce((sum, part) => sum + part.amountMinor, 0)).toBe(cents);
				expect(left).toMatchObject({ inrPaise: 0, minor: 0 });
			}
	});

	it('never gives more than is left, in rupees or in the payment’s own currency', () => {
		expect(refundPart(dollars, 900_001, { inrPaise: 900_000, minor: 10_001 }).fits).toBe(false);
		// Earlier parts rounded up: this one, not the last, takes the cents there are.
		expect(refundPart(dollars, 300_000, { inrPaise: 300_001, minor: 3_333 })).toEqual({
			currency: 'USD',
			amountMinor: 3_333,
			fits: true,
		});
		// Nothing of the payment’s own currency is left for the last paise: they go back another way.
		expect(refundPart(dollars, 10, { inrPaise: 10, minor: 0 })).toMatchObject({ amountMinor: 0, fits: false });
		expect(refundPart(dollars, 10, { inrPaise: 10, minor: -1 })).toMatchObject({ amountMinor: 0, fits: false });
	});
});

describe('creditNotesTook (what credit notes’ refunds took of a payment)', () => {
	const dollars = { id: 'pay_1', currency: 'USD', amount: 100.01, amountINR: 9_000 };
	const claim = (paise: number, over: object = {}) => ({
		paymentId: 'pay_1',
		paise,
		gatewayReference: null,
		...over,
	});
	const note = (refund: object | null) => ({ refund: refund as never });

	it('reads the claims of refunds made and being sent, in rupees and in the payment’s own currency', () => {
		const notes = [
			note({ status: 'paid', claims: [claim(300_000, { gatewayReference: 'CN1', amountMinor: 3_334 })] }),
			note({
				status: 'due',
				sending: {
					claims: [claim(100_000), claim(50_000, { paymentId: 'pay_2' })],
				},
			}),
		];
		expect(creditNotesTook(dollars, notes)).toEqual([
			{ paymentId: 'pay_1', amountINR: 3_000, amount: 33.34 },
			{ paymentId: 'pay_1', amountINR: 1_000, amount: 11.11 },
		]);
		expect(refundLeft(dollars, creditNotesTook(dollars, notes))).toEqual({
			inrPaise: 500_000,
			minor: 5_556,
			count: 2,
		});
	});

	it('reads what a refund from before claims were kept says it gave back of the payment', () => {
		const given = (paymentId: string | null, amount: number | null) => ({ paymentId, amount });
		const notes = [
			note({ status: 'paid', ...given('pay_1', 25) }),
			note({ status: 'paid', ...given('pay_2', 10) }),
			note({
				status: 'paid',
				...given('pay_1', 40),
				parts: [given('pay_1', 40), given('pay_1', null), given('pay_2', 5)],
			}),
		];
		expect(creditNotesTook(dollars, notes)).toEqual([
			{ paymentId: 'pay_1', amountINR: 2_249.78, amount: 25 },
			{ paymentId: 'pay_1', amountINR: 3_599.64, amount: 40 },
		]);
	});

	it('counts nothing for a note with no refund, one that is due, and one whose refund was undone', () => {
		const undone = { status: 'due', undone: [{ how: 'never_left' }] };
		expect(creditNotesTook(dollars, [note(null), note({ status: 'due' }), note(undone)])).toEqual([]);
	});
});

describe('refundLeft (OD11 Q2: a part refund leaves the rest)', () => {
	it('takes off only this payment’s vouchers, in rupees and in its own currency', () => {
		const dollars = { id: 'pay_1', amountINR: 10_000, amount: 121 };
		expect(refundLeft(dollars, [])).toEqual({ inrPaise: 1_000_000, minor: 12_100, count: 0 });
		const vouchers = [
			{ paymentId: 'pay_1', amountINR: 2_500.5, amount: 30.25 },
			{ paymentId: 'pay_2', amountINR: 900, amount: 900 },
		];
		expect(refundLeft(dollars, vouchers)).toEqual({ inrPaise: 749_950, minor: 9_075, count: 1 });
	});
});

describe('a refund of an order paid in more than one way (wallet brief Q5 A)', () => {
	const pay = (id: string, paidPaise: number, leftPaise = paidPaise) => ({ id, paidPaise, leftPaise });

	it('shares it in the proportion the order was paid, each part back where it came from', () => {
		expect(proRataParts([pay('wallet', 300_000), pay('card', 700_000)], 100_000)).toEqual([
			{ id: 'wallet', paise: 30_000 },
			{ id: 'card', paise: 70_000 },
		]);
	});

	it('gives a rounding paisa to the payment that paid the most', () => {
		expect(proRataParts([pay('a', 100), pay('b', 200), pay('c', 100)], 100)).toEqual([
			{ id: 'a', paise: 25 },
			{ id: 'b', paise: 50 },
			{ id: 'c', paise: 25 },
		]);
		expect(proRataParts([pay('a', 100), pay('b', 100), pay('c', 101)], 100)).toEqual([
			{ id: 'a', paise: 33 },
			{ id: 'b', paise: 33 },
			{ id: 'c', paise: 34 },
		]);
	});

	it('caps a part at what is left on its payment, the rest going to the others in turn', () => {
		expect(proRataParts([pay('wallet', 500_000, 10_000), pay('card', 500_000)], 100_000)).toEqual([
			{ id: 'wallet', paise: 10_000 },
			{ id: 'card', paise: 90_000 },
		]);
		expect(proRataParts([pay('a', 100, 10), pay('b', 100, 20)], 500)).toEqual([
			{ id: 'a', paise: 10 },
			{ id: 'b', paise: 20 },
		]);
	});

	it('leaves out payments with nothing left or nothing paid, and parts of nothing', () => {
		expect(proRataParts([pay('done', 100, 0), pay('free', 0, 50), pay('card', 100)], 60)).toEqual([
			{ id: 'card', paise: 60 },
		]);
		expect(proRataParts([pay('card', 100)], 0)).toEqual([]);
		expect(proRataParts([pay('card', 100)], -5)).toEqual([]);
		expect(proRataParts([], 100)).toEqual([]);
	});
});

describe('a credit note’s refund shared over the order’s payments (wallet brief Q5 A, audit R1-14)', () => {
	const pay = (id: string, paidPaise: number, leftPaise = paidPaise) => ({ id, paidPaise, leftPaise });
	const none = { rest: [], wallet: [], giftCard: [], setOff: [] };
	const shares = (pays: Partial<Parameters<typeof creditNoteRefundShares>[0]>, paise: number) =>
		Object.fromEntries(creditNoteRefundShares({ ...none, ...pays }, paise));

	it('shares it as the order was paid, the last payment taking what rounding leaves', () => {
		const pays = {
			rest: [pay('online', 300_000), pay('upi', 100_000), pay('card', 200_000), pay('cash', 100_000)],
		};
		expect(shares(pays, 468_000)).toEqual({ online: 200_571, upi: 66_857, card: 133_714, cash: 66_858 });
	});

	it('gives each group its own share: the wallet’s, the gift cards’ and a set-off’s', () => {
		const pays = {
			rest: [pay('upi', 400)],
			wallet: [pay('paypal', 300)],
			giftCard: [pay('gift', 200)],
			setOff: [pay('account', 100)],
		};
		expect(shares(pays, 500)).toEqual({ upi: 200, paypal: 150, gift: 100, account: 50 });
	});

	it('loses no paisa to rounding when only the wallet and the gift cards paid', () => {
		const pays = { wallet: [pay('paypal', 100)], giftCard: [pay('gift', 100)] };
		expect(shares(pays, 101)).toEqual({ paypal: 51, gift: 50 });
	});

	it('takes no more from a payment than it has left, the others giving the rest', () => {
		// ₹800 of the card's ₹1,000 went back already: the card gives its last ₹200, the UPI payment ₹800.
		const pays = { rest: [pay('card', 100_000, 20_000), pay('upi', 100_000)] };
		expect(shares(pays, 100_000)).toEqual({ card: 20_000, upi: 80_000 });
		expect(
			shares(
				{ rest: [pay('card', 100, 0)], wallet: [pay('paypal', 100, 30)], setOff: [pay('account', 100)] },
				90,
			),
		).toEqual({ card: 0, paypal: 30, account: 60 });
	});

	it('leaves what no payment has room for on the first, whose claim then refuses it', () => {
		expect(shares({ rest: [pay('card', 100, 10), pay('upi', 100, -5)] }, 50)).toEqual({ card: 50, upi: 0 });
	});

	it('keeps all of it on the account when only a set-off paid, and shares nothing over no payment', () => {
		expect(shares({ setOff: [pay('account', 100)] }, 40)).toEqual({ account: 40 });
		expect(shares({}, 40)).toEqual({});
	});
});
