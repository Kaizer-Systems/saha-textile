import type { OrderPayment } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	gatewayRefundReference,
	refundablePayments,
	refundInPaymentCurrency,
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
});

describe('refundInPaymentCurrency (FX8: what they paid, in their currency)', () => {
	const dollars = { currency: 'USD', amount: 121, amountINR: 10_000 };

	it('gives a whole payment back exactly as paid, whatever the rupees say', () => {
		expect(refundInPaymentCurrency(dollars, 10_000)).toEqual({ currency: 'USD', amountMinor: 12_100, fits: true });
	});

	it('gives a part back as the same share of what was paid, never a fresh conversion', () => {
		expect(refundInPaymentCurrency(dollars, 2_500)).toEqual({ currency: 'USD', amountMinor: 3_025, fits: true });
		expect(refundInPaymentCurrency({ currency: 'INR', amount: 4_999.5, amountINR: 4_999.5 }, 1_200.25)).toEqual({
			currency: 'INR',
			amountMinor: 120_025,
			fits: true,
		});
	});

	it('does not fit when the rupees pass the payment, or earlier refunds left too little', () => {
		expect(refundInPaymentCurrency(dollars, 10_000.01).fits).toBe(false);
		expect(refundInPaymentCurrency(dollars, 5_000, 6_100).fits).toBe(false);
		expect(refundInPaymentCurrency(dollars, 5_000, 6_050).fits).toBe(true);
	});
});
