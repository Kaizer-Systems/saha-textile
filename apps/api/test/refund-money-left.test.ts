import type { OrderPayment } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { refusalsInWords } from './refusals-in-words';
import { refundGateway, RefundMemory } from './selling-refund-memory';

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
	const memory = new RefundMemory(
		{
			id: 'ord_1',
			orderNumber: 'ST-2612-257560',
			revision,
			shipsFromLocationId: 'loc_bar',
			buyer: { name: 'Ananya Sen', customerId: null },
			// Three pieces at ₹2,100; one of them left out by its stock-out note.
			lines: [{ lineId: 'a', quantity: 3, lineTotalINR: 6_300, leftOut: [{ quantity: 1 }] }],
			moneyLeft,
		},
		[
			payment('pay_gw', 'gateway', 4_200, {
				gateway: { id: 'ccavenue', attemptId: 'att_1', reference: '110000000027', requestId: null },
			}),
			payment('pay_upi', 'upi', 2_100),
		] as unknown as OrderPayment[],
	);
	let n = 0;
	const service = new RefundVouchersService(
		memory.adminOrders as never,
		{ findById: async () => memory.order } as never,
		memory.paymentStore as never,
		{ listForOrder: async () => [] } as never,
		memory.voucherStore as never,
		{ list: async () => [] } as never,
		{ inr: refundGateway({}).port, paypal: null } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{ issue: async () => `RF/26-27/00000${++n}`, refundRegistration: async () => null } as never,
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
	return { service, memory };
}
const actor = { id: 'adm_1', name: null };
const held = { amountINR: 2_100, since: '2026-12-22T00:52:00.000Z', choice: 'hold', settledAt: null };

describe('giving back money held for left-out pieces', () => {
	it('shares it across the payments, back where each came from, and settles the held money', async () => {
		const { service, memory } = setup(held);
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
		expect(made.map((v) => v.eventKey)).toEqual([`held:ord_1:${held.since}`, `held:ord_1:${held.since}`]);
		expect(memory.steps).toEqual([
			{ step: 'giveHeldBack', args: ['ord_1', { revision: 7, how: 'each' }, actor, NOW] },
		]);
	});

	it('stops when the payments can no longer give all of it back', async () => {
		const { service, memory } = setup(held);
		// The gateway payment was refunded meanwhile: ₹2,100 is held, and only the UPI payment is left open.
		memory.payments[0] = { ...memory.payments[0], state: 'partRefunded' } as OrderPayment;
		memory.payments[1] = { ...memory.payments[1], refundClaimedINR: 1_000 } as OrderPayment;
		await expect(
			service.giveBackLeft(
				'ord_1',
				{
					revision: 7,
					refund: { how: 'upi', ledgerId: 'led_hdfc', reference: 'UPI-BACK-01' },
				} as never,
				actor,
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'refund_more_than_payment' }] } });
		expect(memory.vouchers).toEqual([]);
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
			setup(held, 8).service.giveBackLeft('ord_1', { revision: 7, refund: { how: 'gateway' } } as never, actor),
		).rejects.toMatchObject({
			response: { issues: [{ code: 'order_changed' }] },
		});
	});
});
