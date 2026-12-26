import type { RefundVoucher } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/** Order to Invoice brief (approved 22 Dec 2026), picture 3: money held for left-out pieces goes back. */

const NOW = new Date('2026-12-22T09:00:00.000Z');
const payment = (id: string, method: string, amountINR: number, extra: Record<string, unknown> = {}) => ({
	id,
	orderId: 'ord_1',
	method,
	state: 'received',
	amountINR,
	currency: 'INR',
	amount: amountINR,
	reference: `${id}-REF`,
	gateway: null,
	receivedOn: '2026-12-22',
	receiptNumber: `RC/${id}`,
	...extra,
});

function setup(moneyLeft: Record<string, unknown> | null, revision = 7) {
	const vouchers: RefundVoucher[] = [];
	const settled: unknown[][] = [];
	const order = {
		id: 'ord_1',
		orderNumber: 'ST-2612-257560',
		revision,
		shipsFromLocationId: 'loc_bar',
		buyer: { name: 'Ananya Sen', customerId: null },
		lines: [{ lineId: 'a', quantity: 1, lineTotalINR: 6_300 }],
		moneyLeft,
	};
	const payments = [
		payment('pay_gw', 'gateway', 4_200, {
			gateway: { id: 'ccavenue', attemptId: 'att_1', reference: '110000000027', requestId: null },
		}),
		payment('pay_upi', 'upi', 2_100),
	];
	let n = 0;
	const service = new RefundVouchersService(
		{
			settleMoneyLeft: vi.fn(async (...args: unknown[]) => void settled.push(args)),
			refundSettled: async () => undefined,
		} as never,
		{ findById: async () => order } as never,
		{
			listByOrder: async () => payments,
			findById: async (id: string) => payments.find((p) => p.id === id) ?? null,
			save: async (p: unknown) => p,
		} as never,
		{ listForOrder: async () => [] } as never,
		{
			insert: async (v: RefundVoucher) => void vouchers.push(v),
			get: async (id: string) => vouchers.find((v) => v.id === id) ?? null,
			listForOrder: async () => [...vouchers],
			save: async () => undefined,
		} as never,
		{ list: async () => [] } as never,
		{
			inr: {
				gateway: 'ccavenue',
				refundPayment: async () => ({ outcome: 'accepted', refundReference: 'x', refusalReason: null }),
			},
			paypal: null,
		} as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{ issue: async () => `RF/26-27/00000${++n}` } as never,
		{
			post: async () => ({ id: `jv_${n}` }),
			ensureRoleLedger: async () => 'led_wallet',
			chart: async () => ({
				ledgers: [{ id: 'led_hdfc', groupId: 'g_bank' }],
				groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
			}),
		} as never,
		{ append: async () => undefined } as never,
	);
	return { service, vouchers, settled };
}
const actor = { id: 'adm_1', name: null };
const held = { amountINR: 2_100, since: '2026-12-22T00:52:00.000Z', choice: 'hold', settledAt: null };

describe('giving back money held for left-out pieces', () => {
	it('shares it across the payments, back where each came from, and settles the held money', async () => {
		const { service, vouchers, settled } = setup(held);
		const made = await service.giveBackLeft(
			'ord_1',
			{
				revision: 7,
				refund: {
					how: 'each',
					payments: [
						{ paymentId: 'pay_gw', way: { how: 'gateway' } },
						{ paymentId: 'pay_upi', way: { how: 'upi', ledgerId: 'led_hdfc', reference: 'UPI-BACK-01' } },
					],
				},
			} as never,
			actor,
			NOW,
		);
		expect(made.map((v) => [v.paymentId, v.amountINR, v.reason])).toEqual([
			['pay_gw', 1_400, 'pieces_left_out'],
			['pay_upi', 700, 'pieces_left_out'],
		]);
		expect(vouchers).toHaveLength(2);
		expect(settled).toEqual([['ord_1', 'each', actor, NOW]]);
	});

	it('refuses when nothing is held, it was settled, or the order changed', async () => {
		await expect(
			setup(null).service.giveBackLeft('ord_1', { revision: 7, refund: { how: 'gateway' } } as never, actor),
		).rejects.toMatchObject({
			response: { issues: [{ code: 'money_left_none' }] },
		});
		await expect(
			setup({ ...held, settledAt: NOW.toISOString() }).service.giveBackLeft(
				'ord_1',
				{ revision: 7, refund: { how: 'gateway' } } as never,
				actor,
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'money_left_none' }] } });
		await expect(
			setup({ ...held, amountINR: 0 }).service.giveBackLeft(
				'ord_1',
				{ revision: 7, refund: { how: 'gateway' } } as never,
				actor,
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'money_left_none' }] } });
		await expect(
			setup(held, 8).service.giveBackLeft('ord_1', { revision: 7, refund: { how: 'gateway' } } as never, actor),
		).rejects.toMatchObject({
			response: { issues: [{ code: 'order_changed' }] },
		});
	});
});
