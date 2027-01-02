import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { type InvoicePaid, Order, type OrderPayment, type StockOutNote } from '@saha-textile/contracts';
import { orderMoney, StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PieceHolds } from '../src/admin-orders/piece-holds';
import { NoteInvoiceService } from '../src/stock-out-notes/note-invoice.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('sn_problem_', 'ord_problem_', 'inv_problem_');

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

const PAID = {
	id: 'pay_1',
	method: 'upi',
	state: 'received',
	currency: 'INR',
	amount: 10_500,
	reference: '425519904417',
	gateway: null,
	recordedAt: '2026-12-21T09:00:00.000Z',
} as unknown as OrderPayment;
/** Where the invoice's pieces lie, how many of each, and how the order had been paid by then. */
type InvoicePlace = { locationId: string; quantities: Map<string, number>; paid: () => Promise<InvoicePaid> };

type Setup = {
	order?: Order | null;
	note?: StockOutNote | null;
	others?: StockOutNote[];
	scope?: { all: boolean; ids: string[] };
	earlier?: { id: string; status: string; totalINR: number }[];
	/** What is on hand at each place, by variant; nothing said: plenty at Barasat. */
	onHand?: { variantId: string; locationId: string; onHand: number }[];
	giftCards?: object;
};
function setup(options: Setup = {}) {
	const order = options.order === undefined ? makeOrder() : options.order;
	const current = options.note === undefined ? note() : options.note;
	const calls: string[] = [];
	const holds: Array<Record<string, unknown>> = [];
	const paid: InvoicePaid[] = [];
	let saved: Order | null = null;
	let savedNote: StockOutNote | null = null;
	const update = vi.fn(async (next: Order) => ((saved = next), next));
	// The place's stock: holds made, and (for a swap) what is free there.
	const stock = {
		move: async (m: { variantId: string; heldDelta: number }) =>
			void calls.push(`hold ${m.variantId} ${m.heldDelta}`),
		locationStock: async (ids: string[]) =>
			options.onHand?.map((r) => ({ held: 0, reserved: 0, ...r })) ??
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
			issueFromNote: vi.fn(async (_o: Order, place: InvoicePlace) => {
				paid.push(await place.paid());
				return {
					id: 'ti_7',
					number: 'TI/26-27/000007',
					status: 'issued',
					totalINR: [...place.quantities.values()].reduce((sum, n) => sum + n * 2100, 0),
				};
			}),
			listForOrder: async () => options.earlier ?? [],
		} as never,
		{ scope: async () => options.scope ?? { all: true, ids: [] } } as never,
		{
			// The order money rule over the order as it will be saved, with what its balance says was paid.
			moneyOf: async (o: Order) => ({
				payments: [{ ...PAID, amountINR: o.balance?.paidINR ?? 0 }],
				money: orderMoney({
					cancelled: false,
					lines: o.lines,
					couponINR: o.balance?.couponINR ?? 0,
					shippingINR: o.balance?.shippingINR ?? 0,
					payments: [{ id: 'pay_1', amountINR: o.balance?.paidINR ?? 0, state: 'received' }],
				}),
				creditNotes: [],
			}),
			summary: async () => ({}),
		} as never,
		{ letGo: async (_o: Order, why: string) => void calls.push(`let go of credit: ${why}`) } as never,
		(options.giftCards ?? null) as never,
	);
	return { service, calls, holds, update, paid, saved: () => saved, savedNote: () => savedNote };
}
const OWNER = { userId: 'adm_1', permissions: ['order.update'] } as never;
const write = (over: Record<string, unknown> = {}) => ({ revision: 3, moneyLeft: 'hold' as const, ...over });

describe('making the tax invoice from a stock-out note', () => {
	it('sells the good pieces, holds the bad ones, invoices only the good, and packs the order with money held', async () => {
		const { service, calls, holds, paid, saved, savedNote } = setup();
		const done = await service.invoice('ord_1', 'sn_1', write(), OWNER, new Date('2026-12-22T00:52:00Z'));
		// The order lets go of what is left out first, then a swapped piece's bad twin is held from what is free.
		expect(calls).toEqual(['release c×1', 'hold v_c 1', 'hold v_b 1', 'sell a×1,b×1,c×2']);
		expect(holds.map((h) => [h['variantId'], h['reason'], h['note'], h['locationId']])).toEqual([
			['v_c', 'damaged', 'damaged or torn: Pulled thread · SN/26-27/000001', 'loc_bar'],
			['v_b', 'damaged', 'stained: Spot · SN/26-27/000001', 'loc_bar'],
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
		// The invoice is told how the order was paid, and that nothing is owed.
		expect(paid).toEqual([
			{
				payments: [{ paymentId: 'pay_1', method: 'upi', amountINR: 10_500, reference: '425519904417' }],
				dueINR: 0,
			},
		]);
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

	it('tells the invoice what the order owes without the pieces left out of it', async () => {
		// ₹8,000 paid of ₹10,500; with the ₹2,100 piece left out, ₹400 is still to come.
		const part = makeOrder({ balance: { ...makeOrder().balance, paidINR: 8_000, dueINR: 2_500 } });
		const { service, paid } = setup({ order: part });
		await service.invoice('ord_1', 'sn_1', write(), OWNER, new Date('2026-12-22T00:52:00Z'));
		expect(paid[0]?.dueINR).toBe(400);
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

describe('a swap, once the note is decided (OS-12)', () => {
	const swapped = (over: Partial<StockOutNote['rows'][number]> = {}) =>
		row('b~1', 'b', { check: 'cant_go', reason: 'stained', outcome: 'swap', ...over });

	it('needs a free piece of the same at the note’s own place, one for each piece swapped', async () => {
		const press = (rows: StockOutNote['rows'], onHand: Setup['onHand']) =>
			setup({ note: note({ rows }), onHand }).service.invoice('ord_1', 'sn_1', write(), OWNER);
		const short = { message: 'stock_out_swap_no_spare' };
		// None on record there; one at another shop only; one there for two bad pieces.
		await expect(press([swapped()], [])).rejects.toMatchObject(short);
		await expect(
			press([swapped()], [{ variantId: 'v_b', locationId: 'loc_mad', onHand: 5 }]),
		).rejects.toMatchObject(short);
		const one = [{ variantId: 'v_b', locationId: 'loc_bar', onHand: 1 }];
		await expect(press([swapped(), swapped({ rowId: 'b~2' })], one)).rejects.toMatchObject(short);
		await expect(press([swapped()], one)).resolves.toMatchObject({ invoice: { id: 'ti_7' } });
	});

	it('is never possible for a made-to-order piece', async () => {
		const order = makeOrder({ lines: [saree('a'), saree('b', 1, { madeToOrder: true })] });
		const { service, update } = setup({ order, note: note({ rows: [row('a~1', 'a'), swapped()] }) });
		await expect(service.invoice('ord_1', 'sn_1', write(), OWNER)).rejects.toMatchObject({
			message: 'stock_out_swap_made_to_order',
		});
		expect(update).not.toHaveBeenCalled();
	});
});

describe('a note none of whose pieces can go (OS-06)', () => {
	const failed = (over: Partial<StockOutNote> = {}) =>
		note({
			rows: [
				row('a~1', 'a', { check: 'cant_go', reason: 'damaged', outcome: 'leave_out' }),
				row('b~1', 'b', { check: 'cant_go', reason: 'missing', outcome: 'leave_out' }),
			],
			...over,
		});
	const two = (over: Record<string, unknown> = {}) => makeOrder({ lines: [saree('a'), saree('b')], ...over });

	it('is closed with no invoice: nothing sold, no money held, and the order left to be cancelled', async () => {
		const { service, calls, saved, savedNote } = setup({ order: two(), note: failed() });
		const done = await service.close('ord_1', 'sn_1', { revision: 3 }, OWNER, new Date('2026-12-22T01:00:00Z'));
		expect(done.nothingToSend).toBe(true);
		expect(savedNote()).toMatchObject({ status: 'closed', invoiceId: null });
		expect(calls).toEqual([
			'release a×1',
			'hold v_a 1',
			'release b×1',
			'hold v_b 1',
			'let go of credit: pieces_left_out',
		]);
		expect(saved()).toMatchObject({ status: 'processing' });
		expect(saved()?.moneyLeft).toBeUndefined();
		expect(saved()?.history.at(-1)).toMatchObject({
			kind: 'pieceCheck',
			detail: { note: 'SN/26-27/000001', closed: true, nothingToSend: true, leftINR: 0 },
		});
	});

	it('holds the money of its pieces when another place has sent its own, afresh once earlier held money is settled', async () => {
		const others = [note({ id: 'sn_2', locationId: 'loc_mad', status: 'invoiced' })];
		const earlier = [{ id: 'ti_6', status: 'issued', totalINR: 2100, lines: [{ lineId: 'm', quantity: 1 }] }];
		const balance = {
			goodsINR: 6300,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 6300,
			paidINR: 6300,
			dueINR: 0,
			paidAheadINR: 0,
		};
		const lines = [saree('a'), saree('b'), saree('m', 1, { fromLocationId: 'loc_mad' })];
		const left = { amountINR: 500, since: '2026-12-01T00:00:00.000Z', choice: 'wallet', settledAt: null };
		const closedWith = async (moneyLeft?: object) => {
			const made = setup({ order: two({ lines, balance, moneyLeft }), note: failed(), others, earlier });
			await made.service.close('ord_1', 'sn_1', { revision: 3 }, OWNER, new Date('2026-12-22T01:00:00Z'));
			return made.saved();
		};
		const held = { amountINR: 4200, since: '2026-12-22T01:00:00.000Z', choice: 'hold', settledAt: null };
		await expect(closedWith()).resolves.toMatchObject({ status: 'packed', moneyLeft: held });
		await expect(closedWith({ ...left, settledAt: '2026-12-05T00:00:00.000Z' })).resolves.toMatchObject({
			moneyLeft: held,
		});
		// Money already held and not settled keeps its day and the buyer's choice; its amount follows the summary.
		await expect(closedWith(left)).resolves.toMatchObject({ moneyLeft: left });
	});

	it('cannot be closed while it has a good piece', async () => {
		const { service, update } = setup();
		await expect(service.close('ord_1', 'sn_1', { revision: 3 }, OWNER)).rejects.toMatchObject({
			message: 'stock_out_note_has_good_pieces',
		});
		expect(update).not.toHaveBeenCalled();
	});
});

describe('an order that moved on while its note was open', () => {
	it('is not invoiced once it was sent, or when a line of the note is gone from it', async () => {
		const refused = (order: Order) => setup({ order }).service.invoice('ord_1', 'sn_1', write(), OWNER);
		await expect(refused(makeOrder({ status: 'shipped' }))).rejects.toMatchObject({
			message: 'stock_out_order_not_open',
		});
		await expect(refused(makeOrder({ lines: [saree('a'), saree('b')] }))).rejects.toMatchObject({
			message: 'stock_out_note_changed',
		});
	});
});

describe('the promotional gift card share of left-out pieces (OS-18)', () => {
	const draw = {
		lotId: 'lot_1',
		lotKind: 'promotional',
		cardId: 'gc_1',
		last4: '4821',
		amountINR: 210,
		refundedINR: 0,
		expiresOn: '2027-03-31',
	};
	const back = {
		drawLotId: 'lot_1',
		cardId: 'gc_1',
		last4: '4821',
		lotId: 'lot_2',
		amountINR: 105,
		until: '2027-03-31',
		ended: false,
		reason: 'pieces_left_out',
		document: { type: 'order', id: 'ord_1', number: 'ST-2612-257560' },
		round: 0,
		valueINR: 1995,
		on: '2026-12-22',
		at: '2026-12-22T01:00:00.000Z',
		by: 'adm_1',
		undoneAt: null,
	};
	const cards = () => ({
		givePromoBack: vi.fn(async (..._args: unknown[]) => ({
			draws: [{ ...draw, refundedINR: 105 }],
			backs: [back],
		})),
	});
	const leaveOut = (lineId: string) =>
		note({
			rows: [
				row('a~1', 'a'),
				row(`${lineId}~1`, lineId, { check: 'cant_go', reason: 'damaged', outcome: 'leave_out' }),
			],
		});
	// ₹210 of promotional money over two sarees of ₹2,100: ₹105 off each.
	const order = (over: Record<string, unknown> = {}) =>
		makeOrder({
			lines: [saree('a', 1, { couponINR: 105 }), saree('b', 1, { couponINR: 105 })],
			giftCardDiscounts: [draw],
			...over,
		});

	it('goes back to its card in the same step, once for the note', async () => {
		const giftCards = cards();
		const { service, saved } = setup({ order: order(), note: leaveOut('b'), giftCards });
		await service.invoice('ord_1', 'sn_1', write(), OWNER);
		expect(giftCards.givePromoBack).toHaveBeenCalledTimes(1);
		expect(giftCards.givePromoBack.mock.calls[0]?.slice(1, 3)).toEqual([
			10_500,
			{ key: 'order:ord_1:promo:left:sn_1', reason: 'pieces_left_out', by: 'adm_1', valuePaise: 199_500 },
		]);
		expect(saved()).toMatchObject({ giftCardDiscounts: [{ refundedINR: 105 }], promoBacks: [back] });
	});

	it('is added after what an earlier note gave back', async () => {
		const before = { ...back, lotId: 'lot_0', amountINR: 10, valueINR: 190 };
		const { service, saved } = setup({
			order: order({ promoBacks: [before] }),
			note: leaveOut('b'),
			giftCards: cards(),
		});
		await service.invoice('ord_1', 'sn_1', write(), OWNER);
		expect(saved()?.promoBacks?.map((one) => one.lotId)).toEqual(['lot_0', 'lot_2']);
	});

	it('is nothing when no piece is left out, no promotional money is out, or the pieces cost nothing', async () => {
		const press = async (options: Setup) => {
			const giftCards = cards();
			const { service, saved } = setup({ ...options, giftCards });
			await service.invoice('ord_1', 'sn_1', write(), OWNER);
			expect(giftCards.givePromoBack).not.toHaveBeenCalled();
			expect(saved()?.promoBacks).toBeUndefined();
		};
		await press({ order: order(), note: note({ rows: [row('a~1', 'a'), row('b~1', 'b')] }) });
		await press({
			order: order({ giftCardDiscounts: [{ ...draw, refundedINR: 210 }] }),
			note: leaveOut('b'),
		});
		const free = saree('f', 1, { unitPriceINR: 0, unitPricePaid: 0, lineTotalINR: 0, lineTotalPaid: 0 });
		await press({
			order: order({ lines: [saree('a', 1, { couponINR: 210 }), free] }),
			note: leaveOut('f'),
		});
	});
});
