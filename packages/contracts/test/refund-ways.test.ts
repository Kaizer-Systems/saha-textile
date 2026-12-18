import { describe, expect, it } from 'vitest';

import { CancelAndRefundWrite, CreditNoteRefundWrite, RefundPaymentWays, RefundWay, ReturnStart } from '../src/index';

/** Brief "Refunds, fees and draft entries" §1 (R1–R4, 18 Dec 2026): one refund instruction per payment. */
describe('refund ways', () => {
	it('reads each way with what it needs: the machine’s refund reference, a ledger and a reference by hand', () => {
		expect(RefundWay.parse({ how: 'gateway' })).toEqual({ how: 'gateway' });
		expect(RefundWay.safeParse({ how: 'card_machine' }).success).toBe(false);
		expect(RefundWay.parse({ how: 'card_machine', reference: ' RFD-0045 ' })).toEqual({
			how: 'card_machine',
			reference: 'RFD-0045',
		});
		for (const how of ['upi', 'bank_transfer', 'cash'] as const) {
			expect(RefundWay.safeParse({ how, ledgerId: 'led_1', reference: 'ab' }).success).toBe(false);
			expect(RefundWay.parse({ how, ledgerId: 'led_1', reference: 'UTR 4123' })).toMatchObject({ how });
		}
		expect(RefundWay.parse({ how: 'wallet' })).toEqual({ how: 'wallet', buyerAsked: null });
	});

	it('names each payment once', () => {
		const one = { paymentId: 'pay_1', way: { how: 'gateway' } };
		expect(RefundPaymentWays.safeParse([one, one]).error?.issues[0]?.message).toBe('refund_payment_named_twice');
		expect(RefundPaymentWays.safeParse([]).success).toBe(false);
		expect(RefundPaymentWays.parse([one, { ...one, paymentId: 'pay_2' }])).toHaveLength(2);
	});

	it('carries them on Cancel and refund, a set-off’s rest and a credit note’s Refund now', () => {
		const payments = [{ paymentId: 'pay_1', way: { how: 'cash', ledgerId: 'led_cash', reference: 'Till 2' } }];
		const cancel = { comment: null, cancel: { reason: 'customerAsked', note: null }, revision: 3 };
		expect(CancelAndRefundWrite.parse({ ...cancel, refund: { how: 'each', payments } }).refund).toMatchObject({
			how: 'each',
		});
		expect(
			CancelAndRefundWrite.parse({ ...cancel, refund: { how: 'set_off', rest: { how: 'each', payments } } })
				.refund,
		).toMatchObject({ how: 'set_off', rest: { how: 'each' } });
		expect(CreditNoteRefundWrite.parse({ how: 'each', payments })).toMatchObject({ how: 'each' });
	});

	it('keeps Start a return’s pick for each payment for Refund now', () => {
		const start = {
			lines: [{ lineId: 'l1', quantity: 1 }],
			reason: 'wrong_item',
			how: 'pickup',
			refundTo: 'original_payment',
		};
		expect(ReturnStart.parse(start).refundWays).toBeUndefined();
		expect(ReturnStart.parse({ ...start, refundWays: [{ paymentId: 'pay_1', how: 'cash' }] }).refundWays).toEqual([
			{ paymentId: 'pay_1', how: 'cash' },
		]);
		expect(ReturnStart.safeParse({ ...start, refundWays: [{ paymentId: 'pay_1', how: 'upi' }] }).success).toBe(
			false,
		);
	});
});
