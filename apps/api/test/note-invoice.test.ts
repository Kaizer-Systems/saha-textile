import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Order, type StockOutNote } from '@saha-textile/contracts';
import { orderMoney, StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PieceHolds } from '../src/admin-orders/piece-holds';
import { NoteInvoiceService } from '../src/stock-out-notes/note-invoice.service';

/** Order to Invoice brief (approved 22 Dec 2026), picture 2: the note becomes its place's one tax invoice. */

const saree = (lineId: string, quantity = 1, over: Record<string, unknown> = {}) => ({
	lineId,
	productId: `p_${lineId}`,
	variationId: `v_${lineId}`,
	title: { en: lineId },
	sku: `SKU-${lineId}`,
	quantity,
	unitPriceINR: 2100,
	unitPricePaid: 2100,
	lineTotalINR: 2100 * quantity,
	lineTotalPaid: 2100 * quantity,
	held: true,
	...over,
});
const makeOrder = (patch: Record<string, unknown> = {}): Order =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-257560',
		currency: 'INR',
		status: 'processing',
		shipsFromLocationId: 'loc_bar',
		lines: [saree('a'), saree('b'), saree('c', 3)],
		subtotalINR: 10_500,
		subtotalPaid: 10_500,
		totalINR: 10_500,
		totalPaid: 10_500,
		balance: {
			goodsINR: 10_500,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 10_500,
			paidINR: 10_500,
			dueINR: 0,
			paidAheadINR: 0,
		},
		...patch,
	});
const row = (rowId: string, lineId: string, over: Partial<StockOutNote['rows'][number]> = {}) => ({
	rowId,
	lineId,
	variantId: `v_${lineId}`,
	quantity: 1,
	check: 'good' as const,
	reason: null,
	comment: '',
	photoAssetIds: [],
	outcome: null,
	checkedBy: null,
	checkedAt: null,
	...over,
});
const note = (over: Partial<StockOutNote> = {}): StockOutNote => ({
	id: 'sn_1',
	number: 'SN/26-27/000001',
	orderId: 'ord_1',
	orderNumber: 'ST-2612-257560',
	locationId: 'loc_bar',
	status: 'open',
	rows: [
		row('a~1', 'a'),
		row('b~1', 'b', { check: 'cant_go', reason: 'stained', outcome: 'swap', comment: 'Spot' }),
		row('c~1', 'c'),
		row('c~2', 'c'),
		row('c~3', 'c', {
			check: 'cant_go',
			reason: 'damaged',
			outcome: 'leave_out',
			comment: 'Pulled thread',
			photoAssetIds: ['img_1'],
		}),
	],
	printedAt: null,
	printedBy: null,
	invoiceId: null,
	createdAt: '2026-12-22T00:40:00.000Z',
	createdBy: null,
	updatedAt: '2026-12-22T00:40:00.000Z',
	revision: 3,
	...over,
});

type Setup = {
	order?: Order | null;
	note?: StockOutNote | null;
	others?: StockOutNote[];
	scope?: { all: boolean; ids: string[] };
	earlier?: { id: string; status: string; totalINR: number }[];
};
function setup(options: Setup = {}) {
	const order = options.order === undefined ? makeOrder() : options.order;
	const current = options.note === undefined ? note() : options.note;
	const calls: string[] = [];
	const holds: Array<Record<string, unknown>> = [];
	let saved: Order | null = null;
	let savedNote: StockOutNote | null = null;
	const update = vi.fn(async (next: Order) => ((saved = next), next));
	// The place's stock: holds made, and (for a swap) what is free there.
	const stock = {
		move: async (m: { variantId: string; heldDelta: number }) =>
			void calls.push(`hold ${m.variantId} ${m.heldDelta}`),
		locationStock: async (ids: string[]) =>
			ids.map((variantId) => ({ variantId, locationId: 'loc_bar', onHand: 9, held: 0, reserved: 0 })),
	};
	const orderStock = {
		release: async (_o: Order, lines: Order['lines']) =>
			void calls.push(`release ${lines.map((l) => `${l.lineId}×${l.quantity}`)}`),
		sell: async (_o: Order, lines: Order['lines']) => (
			calls.push(`sell ${lines.map((l) => `${l.lineId}×${l.quantity}`).join(',')}`),
			new Map([
				['a', 900],
				['c', 1100],
			])
		),
	};
	const service = new NoteInvoiceService(
		{
			get: async () => current,
			save: async (n: StockOutNote) => ((savedNote = n), n),
			forOrder: async () => [current as StockOutNote, ...(options.others ?? [])],
			insert: async () => undefined,
			openPieces: async () => [],
			invoicedAwaitingDispatch: async () => [],
		},
		{ findById: async () => order, update } as never,
		stock as never,
		{ withTransaction: (work: (c: object) => Promise<unknown>) => work({}) } as never,
		orderStock as never,
		new PieceHolds(
			stock as never,
			{ save: async (h: Record<string, unknown>) => void holds.push(h) } as never,
			orderStock as never,
		),
		{
			issueFromNote: vi.fn(async (_o: Order, place: { locationId: string; quantities: Map<string, number> }) => ({
				id: 'ti_7',
				number: 'TI/26-27/000007',
				status: 'issued',
				totalINR: [...place.quantities.values()].reduce((sum, n) => sum + n * 2100, 0),
			})),
			listForOrder: async () => options.earlier ?? [],
		} as never,
		{ scope: async () => options.scope ?? { all: true, ids: [] } } as never,
		{
			// The order money rule over the order as it will be saved, with what its balance says was paid.
			moneyOf: async (o: Order) => ({
				money: orderMoney({
					cancelled: false,
					lines: o.lines,
					couponINR: o.balance?.couponINR ?? 0,
					shippingINR: o.balance?.shippingINR ?? 0,
					payments: [{ id: 'pay_1', amountINR: o.balance?.paidINR ?? 0, state: 'received' }],
				}),
			}),
			summary: async () => ({}),
		} as never,
		{ letGo: async () => undefined, invoiced: async () => undefined } as never,
	);
	return { service, calls, holds, update, saved: () => saved, savedNote: () => savedNote };
}
const OWNER = { userId: 'adm_1', permissions: ['order.update'] } as never;
const write = (over: Record<string, unknown> = {}) => ({ revision: 3, moneyLeft: 'hold' as const, ...over });

describe('making the tax invoice from a stock-out note', () => {
	it('sells the good pieces, holds the bad ones, invoices only the good, and packs the order with money held', async () => {
		const { service, calls, holds, saved, savedNote } = setup();
		const done = await service.invoice('ord_1', 'sn_1', write(), OWNER, new Date('2026-12-22T00:52:00Z'));
		expect(calls).toEqual(['hold v_b 1', 'release c×1', 'hold v_c 1', 'sell a×1,b×1,c×2']);
		expect(holds.map((h) => [h['variantId'], h['reason'], h['note'], h['locationId']])).toEqual([
			['v_b', 'damaged', 'stained: Spot · SN/26-27/000001', 'loc_bar'],
			['v_c', 'damaged', 'damaged or torn: Pulled thread · SN/26-27/000001', 'loc_bar'],
		]);
		expect(done.invoice.number).toBe('TI/26-27/000007');
		expect(savedNote()).toMatchObject({ status: 'invoiced', invoiceId: 'ti_7' });
		const order = saved() as Order;
		expect(order.status).toBe('packed');
		expect(order.statusTimeline.at(-1)).toEqual({ status: 'packed', at: '2026-12-22T00:52:00.000Z' });
		expect(order.lines.map((l) => [l.lineId, l.held, l.unitCostINR ?? null])).toEqual([
			['a', false, 900],
			['b', false, null],
			['c', false, 1100],
		]);
		expect(order.lines[2]?.leftOut).toEqual([
			{
				quantity: 1,
				reason: 'damaged',
				comment: 'Pulled thread',
				photoAssetIds: ['img_1'],
				noteNumber: 'SN/26-27/000001',
				at: '2026-12-22T00:52:00.000Z',
				by: 'adm_1',
				replacedByOrderNumber: null,
			},
		]);
		expect(order.lines[1]?.swapped?.[0]).toMatchObject({ reason: 'stained', comment: 'Spot' });
		// Paid ₹10,500; invoiced 4 pieces at ₹2,100 = ₹8,400: ₹2,100 held for the buyer.
		expect(order.moneyLeft).toEqual({
			amountINR: 2100,
			since: '2026-12-22T00:52:00.000Z',
			choice: 'hold',
			settledAt: null,
		});
		expect(order.history.map((h) => h.kind)).toEqual(['pieceCheck', 'pieceCheck', 'invoice', 'status']);
		expect(order.history[2]).toMatchObject({ to: 'TI/26-27/000007', detail: { totalINR: 8400, leftINR: 2100 } });
	});

	it('keeps the order Processing while another place is still checking, and holds a missing or unclear piece', async () => {
		const missing = note({
			rows: [
				row('a~1', 'a'),
				row('b~1', 'b', { check: 'cant_go', reason: 'missing', outcome: 'leave_out' }),
				row('c~1', 'c', { check: 'cant_go', reason: 'other', outcome: null, comment: 'Wrong colour' }),
			],
		});
		const placed = makeOrder({ status: 'placed', balance: undefined });
		const { service, holds, saved } = setup({
			note: missing,
			order: placed,
			others: [note({ id: 'sn_2', locationId: 'loc_mad' })],
		});
		await service.invoice('ord_1', 'sn_1', write(), undefined);
		expect(holds.map((h) => h['reason'])).toEqual(['missing', 'quality_check']);
		expect(saved()?.status).toBe('processing');
		expect(saved()?.moneyLeft).toBeUndefined();
		expect(saved()?.history.at(-1)).toMatchObject({ kind: 'status', from: 'placed', to: 'processing' });
	});

	it('holds no money when nothing is left, and counts invoices made by other places', async () => {
		const all = note({ rows: [row('a~1', 'a'), row('b~1', 'b')] });
		const two = makeOrder({
			lines: [saree('a'), saree('b')],
			balance: {
				goodsINR: 6300,
				couponINR: 0,
				shippingINR: 0,
				totalINR: 6300,
				paidINR: 6300,
				dueINR: 0,
				paidAheadINR: 0,
			},
		});
		const { service, saved } = setup({
			note: all,
			order: two,
			others: [note({ id: 'sn_2', status: 'invoiced' })],
			earlier: [
				{ id: 'ti_6', status: 'issued', totalINR: 2100 },
				{ id: 'ti_5', status: 'cancelled', totalINR: 9999 },
			],
		});
		await service.invoice('ord_1', 'sn_1', write({ moneyLeft: 'wallet' }), OWNER);
		expect(saved()?.status).toBe('packed');
		expect(saved()?.moneyLeft).toBeUndefined();
		expect(saved()?.history.map((h) => h.kind)).toEqual(['invoice', 'status']);
	});

	it('leaves another place’s lines alone, words a swap without a comment, and keeps a Processing order as it is', async () => {
		const swapOnly = note({
			rows: [row('a~1', 'a'), row('b~1', 'b', { check: 'cant_go', reason: 'stained', outcome: 'swap' })],
		});
		const order = makeOrder({ lines: [saree('a'), saree('b'), saree('m', 1, { fromLocationId: 'loc_mad' })] });
		const { service, saved } = setup({
			note: swapOnly,
			order,
			others: [note({ id: 'sn_2', locationId: 'loc_mad' })],
		});
		await service.invoice('ord_1', 'sn_1', write(), OWNER);
		expect(saved()?.status).toBe('processing');
		expect(saved()?.statusTimeline).toEqual(order.statusTimeline);
		expect(saved()?.lines[2]).toEqual(order.lines[2]);
		expect(saved()?.history.map((h) => [h.kind, h.comment])).toEqual([
			['pieceCheck', null],
			['invoice', null],
		]);
	});

	it('refuses what it can’t invoice', async () => {
		const refused = (options: Setup, w = write(), who: unknown = OWNER) =>
			setup(options).service.invoice('ord_1', 'sn_1', w, who as never);
		await expect(refused({ note: null })).rejects.toBeInstanceOf(NotFoundException);
		await expect(refused({ note: note({ orderId: 'ord_2' }) })).rejects.toBeInstanceOf(NotFoundException);
		await expect(refused({ note: note({ status: 'invoiced' }) })).rejects.toBeInstanceOf(BadRequestException);
		await expect(refused({}, write({ revision: 1 }))).rejects.toBeInstanceOf(ConflictException);
		await expect(
			refused({ note: note({ rows: [row('a~1', 'a', { check: 'unchecked' })] }) }),
		).rejects.toMatchObject({
			message: 'stock_out_note_not_checked',
		});
		await expect(refused({ scope: { all: false, ids: ['loc_mad'] } })).rejects.toBeInstanceOf(ForbiddenException);
		await expect(refused({ order: null })).rejects.toBeInstanceOf(NotFoundException);
		const needsAddress = makeOrder();
		(needsAddress as { addresses: unknown }).addresses = { invoice: { needed: true } };
		await expect(refused({ order: needsAddress })).rejects.toMatchObject({
			response: { issues: [{ code: 'invoice_problem:invoice_address_needed' }] },
		});
		const nothing = note({
			rows: [row('a~1', 'a', { check: 'cant_go', reason: 'damaged', outcome: 'leave_out' })],
		});
		await expect(refused({ note: nothing })).rejects.toMatchObject({ message: 'stock_out_nothing_to_invoice' });
	});

	it('says the order or note changed when saved meanwhile, and lets other failures through', async () => {
		const stale = setup();
		stale.update.mockRejectedValueOnce(new StaleRevisionError('order', 'ord_1'));
		await expect(stale.service.invoice('ord_1', 'sn_1', write(), OWNER)).rejects.toMatchObject({
			message: 'order_changed',
		});
		const noteRaced = setup();
		noteRaced.update.mockRejectedValueOnce(new Error('stock_out_note_changed'));
		await expect(noteRaced.service.invoice('ord_1', 'sn_1', write(), OWNER)).rejects.toMatchObject({
			message: 'stock_out_note_changed',
		});
		const broken = setup();
		broken.update.mockRejectedValueOnce(new Error('database down'));
		await expect(broken.service.invoice('ord_1', 'sn_1', write(), OWNER)).rejects.toThrow('database down');
	});
});
