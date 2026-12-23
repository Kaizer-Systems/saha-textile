import { describe, expect, it } from 'vitest';

import { PaypalRefundWrite } from '../src/index';

/** "Refunded in PayPal" (wallet brief W11, approved 29 Nov 2026). */
describe('PayPal refund record contracts', () => {
	const write = {
		transactionId: '8AB12345CD678901E',
		date: '2026-11-29',
		amount: 94.34,
		rupeesDebitedINR: 9_812.5,
		takenFrom: 'paypal_balance',
		reason: 'Settled by phone',
		against: { type: 'creditNote', id: 'cn_1' },
	};
	const message = (patch: object) => PaypalRefundWrite.safeParse({ ...write, ...patch }).error?.issues[0]?.message;

	it('reads a refund with its defaults: no fee, no GST invoice, no bank', () => {
		expect(PaypalRefundWrite.parse(write)).toMatchObject({
			kind: 'refund',
			feeINR: 0,
			feeGstINR: 0,
			gstInvoice: false,
			bankLedgerId: null,
		});
	});

	it('takes GST on the fee only with PayPal’s tax invoice, and a bank only when PayPal took it from the bank', () => {
		expect(message({ feeGstINR: 27 })).toBe('paypal_refund_gst_needs_invoice');
		expect(message({ feeGstINR: 27, gstInvoice: true })).toBeUndefined();
		expect(message({ takenFrom: 'bank' })).toBe('paypal_refund_bank_ledger');
		expect(message({ bankLedgerId: 'led_bank' })).toBe('paypal_refund_bank_ledger');
		expect(message({ takenFrom: 'bank', bankLedgerId: 'led_bank', kind: 'chargeback' })).toBeUndefined();
	});
});
