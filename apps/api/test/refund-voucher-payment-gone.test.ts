import { describe, expect, it } from 'vitest';

import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('rf_problem_', 'ord_problem_', 'ret_problem_');

/** A gateway's refund voucher whose payment or refund can't be read: no step may guess what became of its money. */
describe('a refund voucher whose payment isn’t there, or whose gateway can’t be asked', () => {
	const unread = {} as never;
	const service = (status: 'to_send' | 'waiting_for_gateway', payment: object | null = null) =>
		new RefundVouchersService(
			unread,
			unread,
			{ findById: async () => payment } as never,
			unread,
			{
				get: async () => ({ id: 'rf_1', how: 'gateway', status, paymentId: 'pay_gone', reference: 'RF1' }),
			} as never,
			unread,
			unread,
			unread,
			unread,
			unread,
			unread,
		);
	const gone = { status: 404, response: { issues: [{ code: 'payment_not_found' }] } };

	it('is not sent, not asked about again, and not paid by bank transfer instead', async () => {
		const write = { ledgerId: 'led_hdfc', utr: 'HDFC0001', paidOn: '2026-12-26' } as never;
		await expect(service('to_send').retry('rf_1', null)).rejects.toMatchObject(gone);
		await expect(service('waiting_for_gateway').retry('rf_1', null)).rejects.toMatchObject(gone);
		await expect(service('to_send').byHand('rf_1', write, null)).rejects.toMatchObject(gone);
	});

	it('is not paid by bank transfer while its gateway hasn’t said what became of it', async () => {
		const write = { ledgerId: 'led_hdfc', utr: 'HDFC0001', paidOn: '2026-12-26' } as never;
		const unasked = service('waiting_for_gateway', { id: 'pay_1', gateway: null });
		await expect(unasked.byHand('rf_1', write, null)).rejects.toMatchObject({
			status: 409,
			response: { issues: [{ code: 'refund_voucher_gateway_unanswered' }] },
		});
	});
});
