import {
	Order,
	OrderSettings,
	type OrderLine,
	type OrderPayment,
	type PaymentRequest,
	type Shipment,
	type StatusChangeWrite,
	type StockOutNote,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminOrdersService, machineOrder, refuseOutside } from '../src/admin-orders/admin-orders.service';
import { dateRulesOver } from './date-rules-memory';

/**
 * The order page's service where it reads or changes something beside the order itself: money held for pieces left out,
 * the order that took it, a payment dispute's hold, stock-out notes, gift cards bought on the order, coupons, and the
 * people and places a step is for. Orders are in rupees, made at 12:00 in India on 20 Dec 2026 or earlier.
 */

const NOON = new Date('2026-12-20T06:30:00.000Z');
const STAFF = { id: 'adm_1', name: 'Rina' };
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const line = (lineId: string, quantity = 1, over: object = {}) => ({
	lineId,
	productId: `p_${lineId}`,
	title: { en: `Saree ${lineId}` },
	sku: `SAR-${lineId}`,
	quantity,
	unitPriceINR: 1_000,
	unitPricePaid: 1_000,
	lineTotalINR: 1_000 * quantity,
	lineTotalPaid: 1_000 * quantity,
	held: true,
	...over,
});
const LEFT_OUT = [{ quantity: 1, reason: 'damaged', noteNumber: 'SN/1', at: '2026-12-19T06:00:00.000Z', by: 'adm_1' }];
const makeOrder = (over: object = {}, lines: object[] = [line('a', 2), line('b')]) => {
	const totalINR = lines.reduce((sum, each) => sum + (each as OrderLine).lineTotalINR, 0);
	return Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000100',
		currency: 'INR',
		lines,
		subtotalINR: totalINR,
		subtotalPaid: totalINR,
		totalINR,
		totalPaid: totalINR,
		status: 'processing',
		paymentStatus: 'paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
		addresses: { billing: address, delivery: address },
		balance: {
			goodsINR: totalINR,
			couponINR: 0,
			shippingINR: 0,
			totalINR,
			paidINR: totalINR,
			dueINR: 0,
			paidAheadINR: 0,
		},
		shipsFromLocationId: 'loc_1',
		createdAt: '2026-12-18T06:30:00.000Z',
		...over,
	});
};
const payment = (over: object = {}) =>
	({
		id: 'pay_1',
		orderId: 'ord_1',
		method: 'upi',
		state: 'received',
		amountINR: 3_000,
		currency: 'INR',
		amount: 3_000,
		reference: 'UTR 1',
		gateway: null,
		receivedOn: '2026-12-18',
		receiptNumber: 'RV/1',
		recordedBy: 'adm_1',
		recordedAt: '2026-12-18T07:00:00.000Z',
		...over,
	}) as unknown as OrderPayment;
const liveRequest = {
	id: 'req_1',
	orderId: 'ord_1',
	amountINR: 100,
	status: 'active',
	expiresAt: '2026-12-22T06:30:00.000Z',
	attempts: [],
	createdBy: null,
} as unknown as PaymentRequest;
const issuedInvoice = (lineIds: string[]) =>
	({
		id: 'ti_1',
		number: 'KRM/26-27/000007',
		status: 'issued',
		date: '2026-12-19',
		totalINR: 1_000 * lineIds.length,
		lines: lineIds.map((lineId) => ({ lineId, quantity: 1 })),
	}) as unknown as TaxInvoice;
const heldByDispute = [{ disputeId: 'dsp_1', caseId: 'PP-1', state: 'open', since: '2026-12-19T06:00:00.000Z' }];

interface Options {
	order?: Order;
	/** Every other order there is, by its id. */
	others?: Record<string, Order>;
	payments?: OrderPayment[];
	requests?: PaymentRequest[];
	shipments?: Shipment[];
	/** What the app wires beside the order's own stores, each by the service's own name for it. */
	with?: Record<string, unknown>;
}

function harness(options: Options = {}) {
	let stored = options.order ?? makeOrder();
	const payments = options.payments ?? [payment()];
	const shipments = [...(options.shipments ?? [])];
	const released: [string, number][] = [];
	const service = new AdminOrdersService(
		{
			findById: async (id: string) => (id === stored.id ? stored : (options.others?.[id] ?? null)),
			update: vi.fn(async (next: Order, revision: number) => {
				if (revision !== stored.revision) throw new Error(`saved over revision ${revision}`);
				stored = { ...next, revision: revision + 1 };
				return stored;
			}),
		} as never,
		{
			listByOrder: async (id: string) => payments.filter((row) => row.orderId === id),
			findById: async (id: string) => payments.find((row) => row.id === id) ?? null,
			save: async (row: OrderPayment) => {
				payments[payments.findIndex((each) => each.id === row.id)] = row;
				return row;
			},
		} as never,
		{ listByOrder: async () => options.requests ?? [], change: async () => null } as never,
		{
			listByOrder: async () => [...shipments],
			courierNames: async () => [],
			save: async (row: Shipment) => {
				const at = shipments.findIndex((each) => each.id === row.id);
				if (at < 0) shipments.push(row);
				else shipments[at] = row;
				return row;
			},
		} as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ findById: async () => null } as never,
		{ balance: async () => 0 } as never,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{
			childNumber: async (_kind: string, number: string, count: number) => `${number}/P${count}`,
			issue: async () => 'RV/2',
		} as never,
		{ check: async (input: object) => input } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{
			release: async (_order: Order, lines: OrderLine[]) =>
				void released.push(...lines.map((each): [string, number] => [each.sku, each.quantity])),
			sell: async () => new Map(),
		} as never,
	);
	Object.assign(service, options.with ?? {});
	return {
		service,
		released,
		shipments,
		payments,
		stored: () => stored,
		change: (next: Partial<Order>) => void (stored = { ...stored, ...next }),
	};
}

const step = (to: StatusChangeWrite['to'], over: object = {}) =>
	({ to, comment: null, shipped: null, delivered: null, cancel: null, revision: 0, ...over }) as StatusChangeWrite;
const cancel = (over: object = {}) => step('cancelled', { cancel: { reason: 'customerAsked', note: null }, ...over });
const shipped = (over: object = {}) => ({
	mode: 'manual' as const,
	courierName: 'DTDC',
	trackingNumber: 'D1',
	trackingUrl: null,
	shippedOn: '2026-12-20',
	extraDeliveryINR: 0,
	...over,
});
const parcel = (id: string, pieces: { lineId: string; quantity: number }[], over: object = {}) =>
	({
		id,
		orderId: 'ord_1',
		number: `ST-2612-000100/${id}`,
		lineIds: pieces.map((piece) => piece.lineId),
		pieces,
		mode: 'manual',
		courierName: 'DTDC',
		trackingNumber: 'D1',
		trackingUrl: null,
		shippedOn: '2026-12-19',
		deliveredOn: null,
		events: [],
		status: 'shipped',
		endedOn: null,
		corrections: [],
		extraDeliveryINR: 0,
		extraBilledBy: null,
		challans: [],
		...over,
	}) as unknown as Shipment;
/** A refusal's own code. */
const refusal = async (work: Promise<unknown>) => {
	const error = (await work.then(
		() => null,
		(raised: unknown) => raised,
	)) as { getResponse?: () => { issues: { code: string }[] }; message: string } | null;
	return error?.getResponse?.().issues[0]?.code ?? error?.message ?? null;
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOON });
});
afterEach(() => {
	vi.useRealTimers();
});

describe('a step at a location the person does not work at', () => {
	const at = (ids: string[]) => ({ ...STAFF, act: { every: false as const, ids } });

	it('is refused, and one at theirs is not; an order with no location is for anyone who works somewhere', () => {
		expect(() => refuseOutside(at(['loc_1']), ['loc_1'])).not.toThrow();
		expect(() => refuseOutside(at(['loc_1']), ['loc_1', 'loc_2'])).toThrow('location_out_of_scope');
		expect(() => refuseOutside(at(['loc_1']), [null])).not.toThrow();
		expect(() => refuseOutside(at([]), [null])).toThrow('location_out_of_scope');
		expect(() => refuseOutside({ ...STAFF, act: { every: true } } as never, ['loc_9'])).not.toThrow();
	});
});

describe('money left over from pieces that could not go', () => {
	const use = (orderId: string, amountINR: number) => ({
		orderId,
		orderNumber: `ST/${orderId}`,
		paymentId: `pay_${orderId}`,
		amountINR,
		at: '2026-12-19T08:00:00.000Z',
	});
	const held = (usedOn: ReturnType<typeof use>[]) =>
		makeOrder(
			{
				moneyLeft: {
					amountINR: 0,
					since: '2026-12-19T06:00:00.000Z',
					choice: 'different_item',
					usedOn,
				},
			},
			[line('a', 2, { leftOut: LEFT_OUT }), line('b')],
		);
	const other = (id: string, shipsFromLocationId: string, lines: object[]) =>
		makeOrder({ id, orderNumber: `ST/${id}`, shipsFromLocationId }, lines);

	it('names each order it went to, with what else came in there, for a person who may see that order', async () => {
		const near = other('ord_2', 'loc_1', [
			line('x', 1, { lineTotalINR: 1_500 }),
			line('x1', 1, { parentLineId: 'x', lineTotalINR: 0 }),
			line('y'),
			line('z', 1, { lineTotalINR: 0 }),
		]);
		// Lines kept before every title had its English one: named in what there is, else by the SKU.
		const titles: Record<string, object> = { y: { bn: 'শাড়ি' }, z: {} };
		near.lines = near.lines.map(
			(each) => ({ ...each, title: titles[each.lineId ?? ''] ?? each.title }) as OrderLine,
		);
		const { service } = harness({
			order: held([use('ord_2', 400), use('ord_3', 100), use('ord_gone', 50)]),
			others: { ord_2: near, ord_3: other('ord_3', 'loc_2', [line('q')]) },
			payments: [
				payment(),
				payment({ id: 'pay_ord_2', orderId: 'ord_2', method: 'heldMoney', amountINR: 400 }),
				payment({ id: 'pay_2', orderId: 'ord_2', amountINR: 2_100 }),
				payment({ id: 'pay_3', orderId: 'ord_2', state: 'failed', amountINR: 2_100 }),
			],
		});
		const reach = { see: { every: false, ids: ['loc_1'] }, act: { every: false, ids: [] } } as const;
		const page = await service.detail('ord_1', NOON, { reach });
		expect(page.moneyUsed).toEqual([
			{
				orderId: 'ord_2',
				orderNumber: 'ST/ord_2',
				amountINR: 400,
				at: '2026-12-19T08:00:00.000Z',
				items: ['Saree x', 'শাড়ি', 'SAR-z'],
				totalINR: 2_500,
				morePaidINR: 2_100,
				morePaid: [{ state: 'received', method: 'upi', gateway: null }],
			},
			// Another store's order: this order's own record of it, and nothing read from that order.
			expect.objectContaining({
				orderId: 'ord_3',
				amountINR: 100,
				outOfReach: true,
				items: [],
				totalINR: 100,
				morePaidINR: 0,
			}),
			// Gone: its number and amount alone.
			expect.objectContaining({ orderId: 'ord_gone', items: [], totalINR: 50, morePaidINR: 0, morePaid: [] }),
		]);
		expect(page.replacedBy).toEqual([
			{ orderId: 'ord_2', orderNumber: 'ST/ord_2' },
			{ orderId: 'ord_3', orderNumber: 'ST/ord_3', outOfReach: true },
			{ orderId: 'ord_gone', orderNumber: 'ST/ord_gone' },
		]);
		// Of the 1,000 for the piece left out, 550 is used: 450 is still held.
		expect(page.order.moneyLeft?.amountINR).toBe(450);
	});

	it('gives another order’s own figures to no one when the page is read by nobody', async () => {
		const { service } = harness({
			order: held([use('ord_2', 400)]),
			others: { ord_2: other('ord_2', 'loc_1', [line('x')]) },
		});
		expect((await service.detail('ord_1')).moneyUsed?.[0]).toMatchObject({ outOfReach: true, items: [] });
	});

	it('works the summary out for an order about to be saved, with a request the buyer can pay now', async () => {
		const order = makeOrder({ paymentStatus: 'unpaid' });
		const { service } = harness({ order, payments: [], requests: [liveRequest] });
		expect(await service.summary(order)).toMatchObject({
			balance: { totalINR: 3_000, dueINR: 3_000 },
			paymentStatus: 'request_sent',
		});
	});

	describe('given back', () => {
		const give = (made: ReturnType<typeof harness>, revision = 0, within = vi.fn(async () => undefined)) => ({
			within,
			work: made.service.giveHeldBack('ord_1', { revision, how: 'wallet' }, STAFF, NOON, within),
		});

		it('is what is held at that moment, kept on the order with how it went', async () => {
			const made = harness({ order: held([use('ord_2', 400)]), requests: [liveRequest] });
			const { within, work } = give(made);
			const saved = await work;
			expect(within).toHaveBeenCalledWith({}, expect.objectContaining({ id: 'ord_1' }), 600);
			expect(saved.moneyLeft).toMatchObject({ amountINR: 600, settledAt: NOON.toISOString() });
			expect(saved.history.at(-1)).toMatchObject({
				kind: 'moneyLeft',
				by: 'adm_1',
				detail: { amountINR: 600, how: 'wallet' },
			});
			// Asked again: it is settled.
			expect(await refusal(give(made, 1).work)).toBe('money_left_none');
		});

		it('is refused over a page read before the order changed, and with nothing held any more', async () => {
			const moved = give(harness({ order: held([]) }), 4);
			expect(await refusal(moved.work)).toBe('order_changed');
			const none = give(harness({ order: held([use('ord_2', 1_000)]) }));
			expect(await refusal(none.work)).toBe('money_left_none');
			expect(none.within).not.toHaveBeenCalled();
		});
	});
});

describe('an e-way bill the portal refuses', () => {
	it('is answered with its words and the tax invoice it will be typed against, and nothing is kept on the order', async () => {
		const answer = async (invoice: { id: string; number: string | null } | null) => {
			const made = harness({
				order: makeOrder({ status: 'packed' }),
				with: {
					eWayBill: {
						connected: true,
						raise: async () => ({ kind: 'refused', message: '312: Vehicle number is not valid' }),
					},
					invoicesSvc: { issueBeforeDispatch: async () => null, currentFor: async () => invoice },
				},
			});
			const said = await made.service.raise('ord_1', 'eWayBill', STAFF);
			expect(made.stored()).toMatchObject({ revision: 0, history: [] });
			expect(made.stored().eWayBill ?? null).toBeNull();
			return said;
		};
		const refused = { outcome: 'refused', message: '312: Vehicle number is not valid' };
		expect(await answer({ id: 'ti_1', number: 'KRM/26-27/000007' })).toEqual({
			...refused,
			invoice: { id: 'ti_1', number: 'KRM/26-27/000007' },
		});
		// An invoice without its number yet, or none at all: there is nothing to name.
		expect(await answer({ id: 'ti_1', number: null })).toEqual({ ...refused, invoice: null });
		expect(await answer(null)).toEqual({ ...refused, invoice: null });
	});
});

describe('an order a payment dispute holds (A-46)', () => {
	it('says so while a piece is still here: before it ships, and after with pieces waiting', async () => {
		const page = async (order: Order, shipments: Shipment[] = []) =>
			(await harness({ order, shipments }).service.detail('ord_1')).disputeHold;
		expect(await page(makeOrder({ disputeHolds: heldByDispute }))).toBe('disputeOpen');
		const gone = makeOrder({ disputeHolds: heldByDispute, status: 'shipped' });
		expect(await page(gone, [parcel('P1', [{ lineId: 'a', quantity: 2 }])])).toBe('disputeOpen');
		const all = [
			{ lineId: 'a', quantity: 2 },
			{ lineId: 'b', quantity: 1 },
		];
		expect(await page(gone, [parcel('P1', all)])).toBeUndefined();
	});

	it('gets no e-invoice before its tax invoice, and one after', async () => {
		const order = makeOrder({ disputeHolds: heldByDispute });
		const before = harness({ order }).service;
		expect(await refusal(before.raise('ord_1', 'eInvoice', STAFF))).toBe('order_held_by_dispute');
		const cancelled = { ...issuedInvoice(['a']), id: 'ti_0', status: 'cancelled' };
		const after = harness({
			order,
			with: {
				taxInvoices: { listForOrder: async () => [cancelled, issuedInvoice(['a', 'b'])] },
				edocs: { invoicesWithoutIrn: async (issued: TaxInvoice[]) => issued },
			},
		}).service;
		// Not connected: typed by hand next, against the invoice that has no IRN yet, never a cancelled one.
		expect(await after.raise('ord_1', 'eInvoice', STAFF)).toEqual({
			outcome: 'notConnected',
			invoice: { id: 'ti_1', number: 'KRM/26-27/000007' },
		});
	});

	it('sends no more of its pieces', async () => {
		const { service } = harness({
			order: makeOrder({ disputeHolds: heldByDispute, status: 'shipped' }),
			shipments: [parcel('P1', [{ lineId: 'a', quantity: 2 }])],
		});
		expect(
			await refusal(
				service.addParcel('ord_1', { shipped: shipped(), comment: null, revision: 0 } as never, STAFF),
			),
		).toBe('order_held_by_dispute');
	});
});

describe('a parcel leaving', () => {
	const ship = (made: ReturnType<typeof harness>, over: object = {}) =>
		made.service.changeStatus('ord_1', step('shipped', { shipped: shipped(over) }), STAFF);
	const packed = (over: object = {}) => makeOrder({ status: 'packed', ...over });

	it('can’t have left after today or before the order was made; an order with no day of its own takes any', async () => {
		const judged = (order: Order) => harness({ order, with: { dates: dateRulesOver() } });
		expect(await refusal(ship(judged(packed()), { shippedOn: '2026-12-21' }))).toBe('shipped_on_after_today');
		expect(await refusal(ship(judged(packed()), { shippedOn: '2026-12-17' }))).toBe('shipped_on_before_order');
		const old = judged({ ...packed(), createdAt: undefined });
		expect((await ship(old, { shippedOn: '2026-12-17' })).order.status).toBe('shipped');
	});

	it('waits for the tax invoice of a piece on a stock-out note; a cancelled note stops nothing', async () => {
		const note = { status: 'open', rows: [{ rowId: 'a~1', lineId: 'a', quantity: 1 }] };
		const withNote = (status: string) => ({
			stockOutNotes: { forOrder: async () => [{ ...note, status }] },
		});
		expect(await refusal(ship(harness({ order: packed(), with: withNote('open') })))).toBe('parcel_needs_invoice');
		const free = harness({ order: packed(), with: withNote('cancelled') });
		await ship(free);
		expect(free.shipments).toHaveLength(1);
	});

	it('leaves without a line its note left out whole, which is on no tax invoice and never goes', async () => {
		const note = {
			status: 'invoiced',
			rows: ['a', 'b'].map((lineId) => ({ rowId: `${lineId}~1`, lineId, quantity: 1 })),
		};
		const sell = vi.fn(async (_order: Order, _lines: OrderLine[]) => new Map());
		const made = harness({
			order: packed({ lines: makeOrder({}, [line('a'), line('b', 1, { leftOut: LEFT_OUT })]).lines }),
			with: {
				taxInvoices: { listForOrder: async () => [issuedInvoice(['a'])] },
				stockOutNotes: { forOrder: async () => [note] },
				stock: { sell },
			},
		});
		expect((await ship(made)).order.status).toBe('shipped');
		expect(made.shipments.map((each) => each.pieces)).toEqual([[{ lineId: 'a', quantity: 1 }]]);
		// Nothing is sold as it leaves: the good piece was sold on its invoice, and the other one stays here.
		expect(sell.mock.calls.map(([, lines]) => lines)).toEqual([[]]);
	});

	it('is measured against the e-way bill limit by the pieces that go, without those left out', () => {
		const order = makeOrder({}, [
			line('a', 3, { leftOut: LEFT_OUT }),
			line('b', 1, { leftOut: LEFT_OUT }),
			line('c'),
		]);
		expect(order.balance?.goodsINR).toBe(5_000);
		expect(machineOrder(order).goodsINR).toBe(3_000);
		expect(machineOrder({ ...order, balance: undefined }).goodsINR).toBe(3_000);
		// Whether our delivery charge and the price after a coupon count is open with the CA (round 4, Q1.17): neither does yet.
		const balance = { ...order.balance!, shippingINR: 200, couponINR: 500 };
		expect(machineOrder({ ...order, balance }).goodsINR).toBe(3_000);
	});

	it('waits for the e-way bill above the limit, never at it', async () => {
		const sent = (limit: number) =>
			ship(
				harness({
					order: packed(),
					with: {
						edocs: {
							eInvoiceEnabled: async () => false,
							eWayBillLimit: async () => limit,
							invoicesWithoutIrn: async () => [],
						},
					},
				}),
			);
		const value = machineOrder(packed()).goodsINR;
		expect((await sent(value)).order.status).toBe('shipped');
		const error = (await sent(value - 0.01).then(
			() => null,
			(raised: unknown) => raised,
		)) as { getResponse: () => { issues: object[] } } | null;
		expect(error?.getResponse().issues[0]).toMatchObject({
			code: 'status_blocked',
			params: { reason: 'eDocumentsMissing' },
		});
	});

	it('of a whole-rupee order asks an extra delivery charge in whole rupees', async () => {
		const pieces = [{ lineId: 'a', quantity: 2 }];
		const paise = harness({ order: packed({ wholeRupees: true }) });
		expect(await refusal(ship(paise, { pieces, extraDeliveryINR: 49.5 }))).toBe('parcel_extra_whole_rupees');
		const whole = harness({ order: packed({ wholeRupees: true }) });
		await ship(whole, { pieces, extraDeliveryINR: 50 });
		expect(whole.stored().balance).toMatchObject({ shippingINR: 50, dueINR: 50 });
	});

	it('that came back or was lost takes no step and no new courier', async () => {
		const ended = parcel('P1', [{ lineId: 'a', quantity: 2 }], { status: 'returned', endedOn: '2026-12-20' });
		const { service } = harness({ order: makeOrder({ status: 'shipped' }), shipments: [ended] });
		const move = (over: object) =>
			service
				.moveParcel(
					'ord_1',
					'P1',
					{ to: null, courier: null, comment: null, revision: 0, ...over } as never,
					STAFF,
				)
				.then(
					() => null,
					(error: { getResponse: () => { issues: unknown[] } }) => error.getResponse().issues[0],
				);
		expect(await move({ to: 'out_for_delivery' })).toMatchObject({
			code: 'parcel_ended',
			path: 'to',
			params: { status: 'returned' },
		});
		const courier = { courierName: 'Blue Dart', trackingNumber: 'B1', trackingUrl: null };
		expect(await move({ courier })).toMatchObject({ code: 'parcel_ended', path: 'courier' });
	});
});

describe('an order cancelled', () => {
	it('puts back on sale only pieces its notes did not mark; those are held as marked (OS-14)', async () => {
		const row = (rowId: string, lineId: string, over: object = {}) => ({
			rowId,
			lineId,
			quantity: 1,
			check: 'good',
			reason: null,
			comment: '',
			outcome: null,
			...over,
		});
		const bad = { check: 'cant_go', reason: 'damaged', comment: 'Torn' };
		const note = {
			id: 'sn_1',
			status: 'open',
			revision: 2,
			rows: [row('a~1', 'a', bad), row('a~2', 'a'), row('b~1', 'b', bad)],
		} as unknown as StockOutNote;
		const second = { ...note, id: 'sn_2', rows: [row('a~3', 'a', bad)] } as unknown as StockOutNote;
		const pieceHolds = { leaveOut: vi.fn(async () => undefined), holdSwapped: vi.fn(async () => undefined) };
		const save = vi.fn(async (next: StockOutNote) => next);
		// Line a: 3 ordered, one marked on each of two notes; line b: its one piece marked; and a line from before ids.
		const { lineId: _none, ...old } = line('old');
		const { service, released } = harness({
			order: makeOrder({}, [line('a', 3), line('b'), old]),
			payments: [],
			with: { stockOutNotes: { forOrder: async () => [note, second], save }, pieceHolds },
		});
		await service.changeStatus('ord_1', cancel(), STAFF);
		expect(released).toEqual([
			['SAR-a', 1],
			['SAR-old', 1],
		]);
		expect(pieceHolds.leaveOut).toHaveBeenCalledTimes(2);
		expect(pieceHolds.holdSwapped).toHaveBeenCalledTimes(2);
		expect(save.mock.calls.map(([saved]) => [saved.id, saved.status])).toEqual([
			['sn_1', 'cancelled'],
			['sn_2', 'cancelled'],
		]);
	});

	describe('with gift cards bought on it (A-74)', () => {
		const cards = [
			{ cardId: 'gc_1', amountINR: 500 },
			{ cardId: 'gc_2', amountINR: 700 },
			{ cardId: null, amountINR: 100 },
			{ cardId: 'gc_3', amountINR: 900, refundedAt: '2026-12-19T06:00:00.000Z' },
		] as unknown as NonNullable<Order['giftCards']>;
		const ordered = () => ({ ...makeOrder(), giftCards: cards });
		/** Card gc_2 was added by someone; every undo saves the order's line, as the gift card service does. */
		const giftCards = (made: () => ReturnType<typeof harness>, added: string[]) => ({
			card: vi.fn(async (id: string) => ({
				id,
				kind: 'sold',
				orderId: 'ord_1',
				refundedAt: null,
				heldBy: added.includes(id) ? 'cus_9' : null,
				amountINR: 500,
				leftINR: 500,
			})),
			undoSale: vi.fn(async (id: string) => {
				const order = made().stored();
				made().change({
					revision: order.revision + 1,
					giftCards: order.giftCards?.map((card) =>
						card.cardId === id ? { ...card, refundedAt: NOON.toISOString() } : card,
					),
				});
			}),
		});

		it('undoes those nobody has added, and saves over the order they left', async () => {
			const service = giftCards(() => made, ['gc_2']);
			const made: ReturnType<typeof harness> = harness({ order: ordered(), with: { giftCards: service } });
			const page = await made.service.changeStatus('ord_1', cancel(), STAFF);
			expect(service.undoSale.mock.calls).toEqual([['gc_1', STAFF, {}, NOON, 'order_cancelled']]);
			expect(page.order.status).toBe('cancelled');
			expect(made.stored().revision).toBe(2);
			expect(made.stored().giftCards?.map((card) => !!card.refundedAt)).toEqual([true, false, false, true]);
		});

		it('undoes none when someone has added every one of them', async () => {
			const service = giftCards(() => made, ['gc_1', 'gc_2']);
			const made: ReturnType<typeof harness> = harness({ order: ordered(), with: { giftCards: service } });
			await made.service.changeStatus('ord_1', cancel(), STAFF);
			expect(service.undoSale).not.toHaveBeenCalled();
			expect(made.stored()).toMatchObject({ status: 'cancelled', revision: 1 });
		});
	});

	it('stops holding the business’s credit once no waiting piece is left to invoice (OS-09)', async () => {
		const letGo = vi.fn(async () => undefined);
		const accountHold = { letGo, moneyFollows: async () => undefined };
		const waiting = (invoiced: string[]) =>
			harness({
				order: makeOrder({ status: 'shipped' }, [line('a'), line('b'), line('c')]),
				shipments: [parcel('P1', [{ lineId: 'a', quantity: 1 }])],
				with: { accountHold, taxInvoices: { listForOrder: async () => [issuedInvoice(invoiced)] } },
			}).service.cancelWaiting(
				'ord_1',
				{
					pieces: [{ lineId: 'c', quantity: 1 }],
					cancel: { reason: 'customerAsked', note: null },
					comment: null,
					revision: 0,
				},
				STAFF,
			);
		await waiting(['a']);
		expect(letGo).not.toHaveBeenCalled();
		const saved = await waiting(['a', 'b']);
		expect(saved.lines.map((each) => each.lineId)).toEqual(['a', 'b']);
		expect(letGo).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: 'ord_1' }),
			'pieces_cancelled',
			'adm_1',
			NOON.toISOString(),
			{},
		);
	});
});

describe('money and coupons with a step', () => {
	it('spends the order’s coupons when the menu places it', async () => {
		const coupons = { keepUse: vi.fn(async () => undefined), releaseUse: vi.fn(async () => undefined) };
		const order = {
			...makeOrder({ status: 'awaiting_payment' }),
			coupons: [{ couponId: 'cpn_1', code: 'PUJA' }] as unknown as Order['coupons'],
		};
		const { service } = harness({ order, with: { coupons } });
		await service.changeStatus('ord_1', step('placed'), STAFF);
		expect(coupons.keepUse).toHaveBeenCalledExactlyOnceWith('cpn_1', 'customer:cus_1', 'ord_1', {});
		expect(coupons.releaseUse).not.toHaveBeenCalled();
	});

	it('asks the limit on cash for cash on delivery our own staff brought in, never for a courier’s', async () => {
		const receive = async (collector: 'staff' | 'courier') => {
			const refuseOver = vi.fn(async () => undefined);
			const { service, payments } = harness({
				order: makeOrder({ paymentStatus: 'unpaid' }),
				payments: [payment({ method: 'cashOnDelivery', state: 'pending', collector, receiptNumber: null })],
				with: { cashReceipts: { refuseOver } },
			});
			await service.markReceived(
				'ord_1',
				'pay_1',
				{ reference: 'Cash', receivedOn: '2026-12-19', revision: 0 },
				STAFF,
			);
			expect(payments[0]).toMatchObject({ state: 'received', receivedOn: '2026-12-19', receiptNumber: 'RV/2' });
			return refuseOver.mock.calls;
		};
		expect(await receive('staff')).toEqual([
			[
				expect.objectContaining({
					day: '2026-12-19',
					cashINR: 3_000,
					orders: [{ orderId: 'ord_1', cashINR: 3_000 }],
				}),
				{},
			],
		]);
		expect(await receive('courier')).toEqual([]);
	});
});
