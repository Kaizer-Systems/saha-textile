import { describe, expect, it } from 'vitest';

import { MoneyHeldController } from '../src/admin-orders/money-held.controller';
import { heldOf, MoneyHeldService, viaOf } from '../src/admin-orders/money-held.service';

/** Where held money waits (Order to Invoice brief, round 4, pictures 29-32, approved 23 Dec 2026). */
const held = (amountINR: number, over: Record<string, unknown> = {}) => ({
	amountINR,
	since: '2026-12-22T00:52:00.000Z',
	choice: 'hold',
	settledAt: null,
	...over,
});
const line = (title: Record<string, string>, leftOut: unknown[] = [], sku = 'SKU-1') => ({ title, sku, leftOut });
const out = (quantity: number, reason: string, comment = '') => ({ quantity, reason, comment });
const order = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	orderNumber: `ST-2612-${id}`,
	status: 'packed',
	buyer: { kind: 'person', customerId: 'cus_ananya', businessId: null, name: 'Ananya Sen' },
	shipsFromLocationId: 'loc_hp',
	lines: [line({ en: 'Cream Kalamkari Print Saree' }, [out(1, 'damaged', 'Tear near border')])],
	moneyLeft: held(2_100),
	createdAt: '2026-12-20T10:00:00.000Z',
	...over,
});
const principal = (permissions: string[], userId = 'adm_1') => ({ userId, permissions }) as never;

function setup(
	options: {
		held?: unknown[] | null;
		waiting?: unknown[] | null;
		payments?: Record<string, unknown[]>;
		reach?: { all: boolean; ids: string[] };
		mode?: string | null;
		/** Tax invoices on credit nobody has sent. */
		unsent?: unknown[];
	} = {},
) {
	const asked: unknown[] = [];
	const service = new MoneyHeldService(
		{
			...(options.held === null
				? {}
				: { listMoneyHeld: async (filter: unknown) => (asked.push(['held', filter]), options.held ?? []) }),
			...(options.waiting === null
				? {}
				: {
						listWaitingForPlace: async (limit: number) => (
							asked.push(['waiting', limit]),
							options.waiting ?? []
						),
					}),
		} as never,
		{ listByOrder: async (id: string) => options.payments?.[id] ?? [] } as never,
		{
			scope: async (who: unknown) => (asked.push(['scope', who]), options.reach ?? { all: true, ids: [] }),
		} as never,
		options.mode === null ? null : ({ get: async () => ({ mode: options.mode ?? 'auto' }) } as never),
		options.unsent
			? ({
					listOnCredit: async (filter: unknown) => (asked.push(['credit', filter]), options.unsent),
				} as never)
			: null,
	);
	return { service, asked };
}

describe('where held money waits (round 4)', () => {
	it('holds money only above ₹0, not settled, and on an order not cancelled', () => {
		expect(heldOf(order('a') as never)?.amountINR).toBe(2_100);
		expect(heldOf(order('b', { moneyLeft: null }) as never)).toBeNull();
		expect(heldOf(order('c', { status: 'cancelled' }) as never)).toBeNull();
		expect(
			heldOf(order('d', { moneyLeft: held(2_100, { settledAt: '2026-12-22T02:00:00.000Z' }) }) as never),
		).toBeNull();
		expect(heldOf(order('e', { moneyLeft: held(0) }) as never)).toBeNull();
	});

	it('names how the buyer paid last, as the order page’s Held card does', () => {
		expect(viaOf([])).toBeNull();
		expect(viaOf([{ state: 'failed', method: 'upi' }] as never)).toBeNull();
		expect(
			viaOf([
				{ state: 'received', method: 'upi' },
				{ state: 'failed', method: 'gateway' },
			] as never),
		).toBe('upi');
		expect(viaOf([{ state: 'received', method: 'gateway', gateway: { id: 'paypal' } }] as never)).toBe('paypal');
		expect(viaOf([{ state: 'received', method: 'gateway', gateway: { id: 'ccavenue' } }] as never)).toBe(
			'inr_gateway',
		);
		expect(viaOf([{ state: 'received', method: 'gateway' }] as never)).toBe('inr_gateway');
	});

	it('lists a customer’s orders holding money in the reader’s reach, with the pieces, the used part and how they paid', async () => {
		const { service, asked } = setup({
			reach: { all: false, ids: ['loc_hp'] },
			held: [
				order('257560', {
					lines: [
						line({ en: 'Cream Kalamkari Print Saree' }, [out(1, 'damaged', 'Tear near border')]),
						line({ bn: 'নীল শাড়ি' }, [out(2, 'stained')]),
						{ title: {}, sku: 'SKU-PLAIN' },
					],
				}),
				order('198433', {
					shipsFromLocationId: null,
					moneyLeft: held(300, {
						usedOn: [
							{
								orderId: 'ord_new',
								orderNumber: 'ST-2612-204417',
								paymentId: 'pay_9',
								amountINR: 1_800,
								at: '2026-12-11T10:00:00.000Z',
							},
						],
					}),
					buyer: { kind: 'person', customerId: 'cus_ananya', name: 'Ananya Sen' },
				}),
				order('elsewhere', { shipsFromLocationId: 'loc_other' }),
				order('another', { buyer: { kind: 'person', customerId: 'cus_other', name: 'Ritu Agarwal' } }),
				order('settled', { moneyLeft: held(100, { settledAt: '2026-12-22T03:00:00.000Z' }) }),
				order('noname', { buyer: undefined, addresses: { delivery: { fullName: 'Walk In' } } }),
			],
			payments: { '257560': [{ state: 'received', method: 'upi' }] },
		});
		const rows = await service.forOwner('cus_ananya', principal(['customer.index']));
		expect(asked[0]).toEqual(['scope', principal(['customer.index'])]);
		expect(asked[1]).toEqual(['held', { ownerId: 'cus_ananya' }]);
		expect(rows).toEqual([
			{
				orderId: '257560',
				orderNumber: 'ST-2612-257560',
				buyerName: 'Ananya Sen',
				amountINR: 2_100,
				since: '2026-12-22T00:52:00.000Z',
				usedOn: [],
				pieces: [
					{
						title: 'Cream Kalamkari Print Saree',
						quantity: 1,
						reason: 'damaged',
						comment: 'Tear near border',
					},
					{ title: 'নীল শাড়ি', quantity: 2, reason: 'stained', comment: '' },
				],
				via: 'upi',
			},
			{
				orderId: '198433',
				orderNumber: 'ST-2612-198433',
				buyerName: 'Ananya Sen',
				amountINR: 300,
				since: '2026-12-22T00:52:00.000Z',
				usedOn: [
					{
						orderId: 'ord_new',
						orderNumber: 'ST-2612-204417',
						amountINR: 1_800,
						at: '2026-12-11T10:00:00.000Z',
					},
				],
				pieces: [
					{
						title: 'Cream Kalamkari Print Saree',
						quantity: 1,
						reason: 'damaged',
						comment: 'Tear near border',
					},
				],
				via: null,
			},
		]);
	});

	it('uses the delivery name, or nothing, when an order has no buyer name; a line with no title says its SKU', async () => {
		const { service } = setup({
			held: [
				order('a', {
					buyer: { kind: 'business', businessId: 'biz_1', name: '' },
					lines: [line({}, [out(1, 'missing')], 'SKU-9')],
				}),
				order('b', { buyer: { kind: 'business', businessId: 'biz_1' }, addresses: {} }),
			],
		});
		const rows = await service.forOwner('biz_1', undefined);
		expect(rows.map((r) => [r.buyerName, r.pieces[0]?.title])).toEqual([
			['', 'SKU-9'],
			['', 'Cream Kalamkari Print Saree'],
		]);
		const named = setup({
			held: [
				order('c', {
					buyer: { kind: 'business', businessId: 'biz_1' },
					addresses: { delivery: { fullName: 'Nandini' } },
				}),
			],
		});
		expect((await named.service.forOwner('biz_1', undefined))[0]?.buyerName).toBe('Nandini');
	});

	it('lists nothing when the order store can’t read held money', async () => {
		const { service } = setup({ held: null, waiting: null });
		expect(await service.forOwner('cus_ananya', undefined)).toEqual([]);
		expect(await service.worklistRows(principal(['order.index', 'order.edit', 'refund.action']))).toEqual([]);
	});

	it('gives the Worklist a row per order holding money for those who may give it back, in their reach', async () => {
		const { service, asked } = setup({
			reach: { all: false, ids: ['loc_hp'] },
			held: [
				order('257560'),
				order('198433', {
					moneyLeft: held(300.5, {
						usedOn: [
							{
								orderId: 'o1',
								orderNumber: 'ST-2612-204417',
								paymentId: 'p1',
								amountINR: 1_800,
								at: 'x',
							},
							{ orderId: 'o2', orderNumber: 'ST-2612-204418', paymentId: 'p2', amountINR: 99.5, at: 'y' },
						],
					}),
				}),
				order('out', { shipsFromLocationId: 'loc_other' }),
				order('done', { status: 'cancelled' }),
				order('anon', { buyer: undefined, addresses: undefined }),
			],
			waiting: [],
		});
		const rows = await service.worklistRows(principal(['order.index', 'order.edit', 'refund.action']));
		expect(asked).toContainEqual(['held', {}]);
		expect(rows).toEqual([
			{
				id: 'money_held:257560',
				kind: 'money_held',
				needs: 'check',
				area: 'orders',
				params: {
					amount: '2,100',
					name: 'Ananya Sen',
					orderNumber: 'ST-2612-257560',
					pieces: 'Cream Kalamkari Print Saree',
					used: '',
					usedOn: '',
				},
				askedBy: null,
				since: '2026-12-22T00:52:00.000Z',
				open: { path: ['/order/details', '257560'], query: { show: 'held' } },
				answerable: false,
			},
			expect.objectContaining({
				id: 'money_held:198433',
				params: expect.objectContaining({
					amount: '300.50',
					used: '1,899.50',
					usedOn: 'ST-2612-204417, ST-2612-204418',
				}),
			}),
			expect.objectContaining({ id: 'money_held:anon', params: expect.objectContaining({ name: '' }) }),
		]);
		const named = setup({
			held: [order('d', { buyer: undefined, addresses: { delivery: { fullName: 'Walk In' } } })],
		});
		expect(
			(await named.service.worklistRows(principal(['order.index', 'order.edit', 'refund.action'])))[0]?.params[
				'name'
			],
		).toBe('Walk In');
	});

	it('leaves held money off the Worklist for those who can’t give it back, and orders waiting for a manager to Order › Edit', async () => {
		const waiting = [order('189027'), order('nodate', { createdAt: undefined })];
		const editOnly = setup({ held: [order('257560')], waiting, mode: 'auto_no_split' });
		const rows = await editOnly.service.worklistRows(principal(['order.edit']));
		expect(editOnly.asked).toEqual([['waiting', 100]]);
		expect(rows).toEqual([
			{
				id: 'order_waiting:189027',
				kind: 'order_waiting',
				needs: 'approve',
				area: 'orders',
				params: { orderNumber: 'ST-2612-189027', why: 'no_one_place' },
				askedBy: null,
				since: '2026-12-20T10:00:00.000Z',
				open: { path: ['/order/details', '189027'], query: {} },
				answerable: false,
			},
			expect.objectContaining({ id: 'order_waiting:nodate', since: new Date(0).toISOString() }),
		]);
		const manual = setup({ waiting: [order('1')], mode: 'manual' });
		expect((await manual.service.worklistRows(principal(['order.edit'])))[0]?.params['why']).toBe('every_order');
		const noRouting = setup({ waiting: [order('1')], mode: null });
		expect((await noRouting.service.worklistRows(principal(['order.edit'])))[0]?.params['why']).toBe(
			'no_one_place',
		);
		const refundOnly = setup({ held: [order('257560')], waiting });
		expect(await refundOnly.service.worklistRows(principal(['refund.action']))).toEqual([]);
		expect(await refundOnly.service.worklistRows(undefined)).toEqual([]);
	});

	it('shows no held money to someone who works at no location', async () => {
		const { service } = setup({
			reach: { all: false, ids: [] },
			held: [order('1', { shipsFromLocationId: null })],
		});
		expect(await service.worklistRows(principal(['order.index', 'refund.action']))).toEqual([]);
		// An order with no place yet is anybody's who works at one.
		const one = setup({ reach: { all: false, ids: ['loc_x'] }, held: [order('1', { shipsFromLocationId: null })] });
		expect(await one.service.worklistRows(principal(['order.index', 'refund.action']))).toHaveLength(1);
	});

	it('names a tax invoice on credit nobody has sent, for those who may send it, at their locations', async () => {
		const unsent = [
			{
				id: 'inv_9',
				number: 'TI/26-27/000009',
				orderId: 'ord_9',
				orderNumber: 'ST-2612-000009',
				buyer: { name: 'Boutique Nila' },
				credit: { days: 30, dueOn: '2027-01-21' },
				createdAt: '2026-12-22T05:00:00.000Z',
			},
			{
				id: 'inv_8',
				number: 'TI/26-27/000008',
				orderId: 'ord_8',
				orderNumber: 'ST-2612-000008',
				buyer: { name: 'Loom House' },
				credit: null,
				createdAt: '2026-12-21T05:00:00.000Z',
			},
		];
		const { service, asked } = setup({ unsent, reach: { all: false, ids: ['loc_hp'] } });
		const rows = await service.worklistRows(principal(['order.index', 'order.send']));
		expect(asked).toContainEqual(['credit', { sent: false, locationIds: ['loc_hp'], limit: 50 }]);
		expect(rows).toEqual([
			{
				id: 'invoice_not_sent:inv_9',
				kind: 'invoice_not_sent',
				needs: 'check',
				area: 'orders',
				params: {
					invoiceNumber: 'TI/26-27/000009',
					orderNumber: 'ST-2612-000009',
					name: 'Boutique Nila',
					dueOn: '2027-01-21',
				},
				askedBy: null,
				since: '2026-12-22T05:00:00.000Z',
				open: { path: ['/order/details', 'ord_9'], query: {} },
				answerable: false,
			},
			expect.objectContaining({
				id: 'invoice_not_sent:inv_8',
				params: expect.objectContaining({ name: 'Loom House', dueOn: '' }),
			}),
		]);
		for (const codes of [['order.index'], ['order.send']])
			expect(await setup({ unsent }).service.worklistRows(principal(codes))).toEqual([]);
	});

	it('answers the customer and business pages from the same read', async () => {
		const calls: unknown[] = [];
		const controller = new MoneyHeldController({
			forOwner: async (id: string, who: unknown) => (calls.push([id, who]), [id]),
		} as never);
		const who = principal(['customer.index', 'order.index']);
		expect(await controller.customer('cus_1', who)).toEqual(['cus_1']);
		expect(await controller.business('biz_1')).toEqual(['biz_1']);
		expect(calls).toEqual([
			['cus_1', who],
			['biz_1', undefined],
		]);
	});
});
