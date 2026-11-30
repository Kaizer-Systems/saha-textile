import { describe, expect, it } from 'vitest';

import { SetOffService } from '../src/returns/set-off.service';

/** Wallet brief W24 (approved 30 Nov): a refund set off against what the business account still owes. */

const NOW = new Date('2026-11-30T10:00:00.000Z');
const actor = { id: 'adm_1', name: null };

interface Options {
	business?: boolean;
	payments?: Array<{ method: string; state: string; gateway: { id: string } | null }>;
	switchOn?: boolean | null;
	noOrder?: boolean;
}

function setup(options: Options = {}) {
	const settled: Array<[string, Record<string, unknown>]> = [];
	// Three orders on account: one not invoiced yet (left out), two invoiced, the later order invoiced first.
	const open = [
		{ orderId: 'ord_a', orderNumber: 'ST-A', dueINR: 4_200, placedAt: '2026-10-01', dueOn: '2026-12-02' },
		{ orderId: 'ord_b', orderNumber: 'ST-B', dueINR: 3_000, placedAt: '2026-10-05', dueOn: null },
		{ orderId: 'ord_c', orderNumber: 'ST-C', dueINR: 900, placedAt: '2026-10-07', dueOn: null },
	];
	const invoices: Record<string, Array<{ status: string; number: string; date: string }>> = {
		ord_a: [
			{ status: 'cancelled', number: 'INV/26-27/000040', date: '2026-11-01' },
			{ status: 'issued', number: 'INV/26-27/000057', date: '2026-11-18' },
		],
		ord_b: [{ status: 'issued', number: 'INV/26-27/000041', date: '2026-11-02' }],
		ord_c: [],
	};
	const service = new SetOffService(
		{
			findById: async () =>
				options.noOrder
					? null
					: {
							id: 'ord_x',
							buyer:
								options.business === false
									? { name: 'Priya', customerId: 'cus_1' }
									: { name: 'Bose Boutique', businessId: 'biz_1' },
						},
			listOpenOnAccount: async () => open,
		} as never,
		{ listForOrder: async (orderId: string) => invoices[orderId] ?? [] } as never,
		{ listByOrder: async () => options.payments ?? [{ method: 'upi', state: 'received', gateway: null }] } as never,
		{
			getFeatures: async () =>
				options.switchOn === null ? null : { on: { paypal_set_off: options.switchOn ?? false } },
		} as never,
		{
			settleFromReceipt: async (orderId: string, share: Record<string, unknown>) =>
				void settled.push([orderId, share]),
		} as never,
	);
	return { service, settled };
}

const paypal = [
	{ method: 'gateway', state: 'received', gateway: { id: 'paypal' } },
	{ method: 'gateway', state: 'failed', gateway: { id: 'paypal' } },
];

describe('what a refund can be set off against (W24)', () => {
	it('lists the business account’s invoiced orders still owing, the oldest invoice first', async () => {
		const view = await setup().service.view('ord_x');
		expect(view).toEqual({
			buyerName: 'Bose Boutique',
			rows: [
				{
					orderId: 'ord_b',
					orderNumber: 'ST-B',
					invoiceNumber: 'INV/26-27/000041',
					invoiceDate: '2026-11-02',
					dueOn: null,
					dueINR: 3_000,
				},
				{
					orderId: 'ord_a',
					orderNumber: 'ST-A',
					invoiceNumber: 'INV/26-27/000057',
					invoiceDate: '2026-11-18',
					dueOn: '2026-12-02',
					dueINR: 4_200,
				},
			],
			owedINR: 7_200,
			paypal: false,
			blocked: null,
		});
	});

	it('has nothing to offer for an order no longer found', async () => {
		expect(await setup({ noOrder: true }).service.view('ord_x')).toMatchObject({ buyerName: '', rows: [] });
	});

	it('has nothing to offer a shopper, who never buys on account', async () => {
		expect(await setup({ business: false }).service.view('ord_x')).toMatchObject({
			buyerName: 'Priya',
			rows: [],
			owedINR: 0,
		});
	});

	it('keeps a PayPal refund from set-off until Settings › Features turns it on (CA A2.9)', async () => {
		for (const switchOn of [false, null])
			expect(await setup({ payments: paypal, switchOn }).service.view('ord_x')).toMatchObject({
				paypal: true,
				blocked: 'paypal_set_off_off',
			});
		expect(await setup({ payments: paypal, switchOn: true }).service.view('ord_x')).toMatchObject({
			paypal: true,
			blocked: null,
		});
		// A PayPal payment that failed or was voided brought no money in.
		expect(
			await setup({
				payments: [
					{ method: 'gateway', state: 'void', gateway: { id: 'paypal' } },
					{ method: 'upi', state: 'received', gateway: null },
				],
			}).service.view('ord_x'),
		).toMatchObject({ paypal: false, blocked: null });
	});
});

describe('setting a refund off (W24)', () => {
	it('settles the oldest invoice first, in part or in whole, as set-off payments with no receipt', async () => {
		const part = setup();
		expect(await part.service.apply('ord_x', 2_000, 'CN/26-27/000044', actor, {} as never, NOW)).toBe(2_000);
		expect(part.settled).toEqual([
			[
				'ord_b',
				{
					amountINR: 2_000,
					receiptNumber: null,
					reference: 'CN/26-27/000044',
					receivedOn: '2026-11-30',
					method: 'setOff',
				},
			],
		]);
		const whole = setup();
		// ₹6,000: the older invoice in full, then ₹3,000 of the next, which has ₹1,200 left.
		expect(await whole.service.apply('ord_x', 6_000, 'CN/26-27/000044', actor, {} as never, NOW)).toBe(6_000);
		expect(whole.settled.map(([orderId, share]) => [orderId, share['amountINR']])).toEqual([
			['ord_b', 3_000],
			['ord_a', 3_000],
		]);
	});

	it('sets off no more than is owed, and hands back the rest', async () => {
		const over = setup();
		expect(await over.service.apply('ord_x', 10_000, 'ST-2611-904512', actor, {} as never, NOW)).toBe(7_200);
		expect(over.settled.map(([orderId]) => orderId)).toEqual(['ord_b', 'ord_a']);
	});

	it('refuses a PayPal refund while its switch is off, and a buyer who owes nothing', async () => {
		await expect(
			setup({ payments: paypal }).service.apply('ord_x', 100, 'CN/1', actor, {} as never, NOW),
		).rejects.toThrow('set_off_paypal_off');
		await expect(
			setup({ business: false }).service.apply('ord_x', 100, 'CN/1', actor, {} as never, NOW),
		).rejects.toThrow('set_off_nothing_owed');
		expect(
			await setup({ payments: paypal, switchOn: true }).service.apply('ord_x', 100, 'CN/1', actor, {} as never),
		).toBe(100);
	});
});
