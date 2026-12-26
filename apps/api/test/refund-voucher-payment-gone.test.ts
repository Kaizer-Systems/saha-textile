import { describe, expect, it } from 'vitest';

import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('rf_problem_', 'ord_problem_', 'ret_problem_');

/** A gateway's refund voucher whose payment can't be read: neither step may guess what became of its money. */
describe('a refund voucher whose payment isn’t there', () => {
	const unread = {} as never;
	const service = (status: 'to_send' | 'waiting_for_gateway') =>
		new RefundVouchersService(
			unread,
			unread,
			{ findById: async () => null } as never,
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
});
