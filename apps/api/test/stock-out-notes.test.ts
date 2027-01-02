import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Order, type StockOutNote, type StockOutNoteView, StockOutRowWrite } from '@saha-textile/contracts';
import { orderMoney } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { StockOutNotesController } from '../src/stock-out-notes/stock-out-notes.controller';
import { stockOutNoteData } from '../src/stock-out-notes/stock-out-note-print';
import { StockOutNotesService } from '../src/stock-out-notes/stock-out-notes.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('sn_problem_', 'ord_problem_', 'inv_problem_');

/** Order to Invoice brief (approved 22 Dec 2026): the stock-out note, pictures 1, 7 and 21. */

const saree = (lineId: string, variationId: string, over: Record<string, unknown> = {}) => ({
	lineId,
	productId: `p_${lineId}`,
	variationId,
	title: {
		en:
			{ a: 'Maroon Handloom Tant Saree', b: 'Teal Paithani Weave Saree', c: 'Cream Kalamkari Print Saree' }[
				lineId
			] ?? lineId,
	},
	sku: `SKU-${lineId}`,
	quantity: 1,
	unitPriceINR: 2100,
	unitPricePaid: 2100,
	lineTotalINR: 2100,
	lineTotalPaid: 2100,
	held: true,
	...over,
});
const makeOrder = (patch: Record<string, unknown> = {}): Order =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-257560',
		currency: 'INR',
		status: 'placed',
		shipsFromLocationId: 'loc_bar',
		lines: [saree('a', 'v_a'), saree('b', 'v_b'), saree('c', 'v_c')],
		subtotalINR: 6300,
		subtotalPaid: 6300,
		totalINR: 6300,
		totalPaid: 6300,
		...patch,
	});

type Setup = {
	order?: Order | null;
	notes?: StockOutNote[];
	scope?: { all: boolean; ids: string[] };
	metre?: string[];
	earlier?: {
		status: string;
		totalINR: number;
		roundOffINR?: number;
		lines: { lineId: string; quantity: number }[];
	}[];
	/** Products with no stock record of their own. */
	stockless?: string[];
	users?: Record<string, unknown>;
};
function setup(options: Setup = {}) {
	let order = options.order === undefined ? makeOrder() : options.order;
	const notes: StockOutNote[] = [...(options.notes ?? [])];
	let numbers = 0;
	const insert = vi.fn(async (note: StockOutNote) => {
		if (notes.some((n) => n.orderId === note.orderId && n.locationId === note.locationId && n.status === 'open'))
			throw new Error('stock_out_note_exists');
		notes.push(note);
	});
	const save = vi.fn(async (note: StockOutNote, revision: number) => {
		const at = notes.findIndex((n) => n.id === note.id);
		if (at < 0 || notes[at]?.revision !== revision) throw new Error('stock_out_note_changed');
		const next = { ...note, revision: revision + 1 };
		notes[at] = next;
		return next;
	});
	const changeStatus = vi.fn(async (_id: string, write: { to: Order['status'] }) => {
		order = { ...(order as Order), status: write.to };
		return {};
	});
	const renderActive = vi.fn(async () => new Uint8Array([37, 80, 68, 70]));
	const service = new StockOutNotesService(
		{
			insert,
			save,
			get: async (id: string) => notes.find((n) => n.id === id) ?? null,
			forOrder: async (orderId: string) => notes.filter((n) => n.orderId === orderId),
			openPieces: async () => [],
			invoicedAwaitingDispatch: async () => [],
		},
		{ findById: async () => order },
		{
			locationStock: async () => [
				{
					variantId: 'v_c',
					productId: 'p',
					locationId: 'loc_bar',
					onHand: 2,
					held: 0,
					reserved: 1,
					updatedAt: null,
				},
			],
		},
		{
			list: async () => [
				{ id: 'loc_bar', name: 'Barasat warehouse' },
				{ id: 'loc_mad', name: 'Madhyamgram shop' },
			],
		} as never,
		{
			findById: async (id: string) => ({ id, soldBy: (options.metre ?? []).includes(id) ? 'metre' : 'piece' }),
		} as never,
		{ withTransaction: (work: (c: object) => Promise<unknown>) => work({}) } as never,
		{
			variantIdOf: async (line: { productId: string; variationId: string | null }) => {
				if (options.stockless?.includes(line.productId)) throw new ConflictException('variant_missing');
				return line.variationId;
			},
		} as never,
		{ issue: async () => `SN/26-27/${String(++numbers).padStart(6, '0')}` } as never,
		{ scope: async () => options.scope ?? { all: true, ids: [] } } as never,
		{ sellerOf: async () => ({ name: 'Saha Textile', lines: ['Barasat warehouse'] }), renderActive } as never,
		{
			changeStatus,
			// The order money rule over the order as it stands, with what its balance says was paid.
			moneyOf: async (o: Order) => ({
				money: orderMoney({
					cancelled: false,
					wholeRupees: o.wholeRupees === true,
					lines: o.lines,
					couponINR: o.balance?.couponINR ?? 0,
					shippingINR: o.balance?.shippingINR ?? 0,
					payments: [{ id: 'pay_1', amountINR: o.balance?.paidINR ?? 0, state: 'received' }],
				}),
			}),
		} as never,
		{
			listForOrder: async () => options.earlier ?? [],
			nextNumber: async (locationId: string) => (locationId === 'loc_gone' ? null : 'TI/26-27/000002'),
		} as never,
		options.users
			? ({
					findById: async (id: string) =>
						id === 'adm_down'
							? Promise.reject(new Error('down'))
							: ((options.users as Record<string, unknown>)[id] ?? null),
				} as never)
			: null,
	);
	return { service, notes, insert, save, changeStatus, renderActive, order: () => order };
}
const OWNER = { userId: 'adm_1', permissions: ['order.update'] } as never;
const mark = (over: Record<string, unknown>) => StockOutRowWrite.parse({ revision: 0, ...over });

describe('the stock-out note', () => {
	it('makes one note per place a paid order goes from, a row per piece, and lists them with what can be swapped', async () => {
		const split = makeOrder({
			lines: [
				saree('a', 'v_a', { quantity: 2 }),
				saree('b', 'v_b', { fromLocationId: 'loc_mad' }),
				saree('c', 'v_c'),
			],
		});
		const { service, notes } = setup({ order: split });
		const views = await service.list('ord_1', OWNER);
		expect(notes.map((n) => [n.number, n.locationId, n.rows.map((r) => r.rowId)])).toEqual([
			['SN/26-27/000001', 'loc_bar', ['a~1', 'a~2', 'c~1']],
			['SN/26-27/000002', 'loc_mad', ['b~1']],
		]);
		expect(views[0]).toMatchObject({
			locationName: 'Barasat warehouse',
			ready: false,
			counts: { checked: 0, good: 0, cantGo: 0, of: 3 },
		});
		expect(views[0]?.rows[2]).toMatchObject({
			title: 'Cream Kalamkari Print Saree',
			sku: 'SKU-c',
			spare: 1,
			unitPriceINR: 2100,
			amountINR: 2100,
		});
		expect(views[0]?.rows[0]).toMatchObject({ spare: 0, imageUrl: null });
		expect(views[1]?.locationName).toBe('Madhyamgram shop');
		// Shown again: nothing new is made.
		await service.list('ord_1', OWNER);
		expect(notes).toHaveLength(2);
	});

	it('makes a metre line one row, keeps checks as lines change, and cancels the note of a place the order left', async () => {
		const { service, notes, save } = setup({
			metre: ['p_b'],
			order: makeOrder({ lines: [saree('b', 'v_b', { quantity: 25 })] }),
		});
		await service.sync('ord_1', 'adm_1');
		expect(notes[0]?.rows).toMatchObject([{ rowId: 'b~1', quantity: 25 }]);
		await service.check('ord_1', notes[0]?.id as string, 'b~1', mark({ check: 'good' }), OWNER);
		// Nothing changed: no save.
		save.mockClear();
		await service.sync('ord_1', 'adm_1');
		expect(save).not.toHaveBeenCalled();
		const more = setup({
			notes: [...notes],
			order: makeOrder({ status: 'processing', lines: [saree('b', 'v_b', { quantity: 25 }), saree('d', 'v_d')] }),
			metre: ['p_b'],
		});
		await more.service.sync('ord_1', 'adm_1');
		expect(more.notes[0]?.rows.map((r) => [r.rowId, r.check])).toEqual([
			['b~1', 'good'],
			['d~1', 'unchecked'],
		]);
		const moved = setup({
			notes: [...more.notes],
			order: makeOrder({ status: 'processing', shipsFromLocationId: 'loc_mad', lines: [saree('d', 'v_d')] }),
		});
		const after = await moved.service.sync('ord_1', 'adm_1');
		expect(after.map((n) => [n.locationId, n.status])).toEqual([
			['loc_bar', 'cancelled'],
			['loc_mad', 'open'],
		]);
		// A note saved meanwhile by someone else is left for the next look.
		const raced = setup({
			notes: [{ ...(more.notes[0] as StockOutNote), revision: 9 }],
			order: makeOrder({ status: 'processing', shipsFromLocationId: 'loc_mad', lines: [saree('d', 'v_d')] }),
		});
		raced.save.mockRejectedValueOnce(new Error('stock_out_note_changed'));
		await raced.service.sync('ord_1', null);
		raced.save.mockRejectedValueOnce(new Error('disk full'));
		await expect(
			setup({
				notes: [{ ...(more.notes[0] as StockOutNote) }],
				order: makeOrder({ status: 'processing', lines: [] }),
			}).service.sync('ord_1', null),
		).resolves.toBeTruthy();
	});

	it('previews the invoice: good pieces after coupons, delivery on the first invoice, the total and the money left', async () => {
		const order = makeOrder({
			lines: [
				saree('a', 'v_a', { quantity: 2, lineTotalINR: 4200, couponINR: 100 }),
				saree('b', 'v_b'),
				saree('c', 'v_c', { fromLocationId: 'loc_mad' }),
			],
			balance: {
				goodsINR: 8400,
				couponINR: 100,
				shippingINR: 79.4,
				totalINR: 8379.4,
				paidINR: 8379,
				dueINR: 0,
				paidAheadINR: 0,
				refundedINR: 0,
			},
		});
		Object.assign(order, { shipping: { chargeINR: 79.4 } });
		const first = setup({ order });
		const views = await first.service.list('ord_1', OWNER);
		const bar = views[0] as StockOutNoteView;
		await first.service.check(
			'ord_1',
			bar.id,
			'a~2',
			mark({ check: 'cant_go', reason: 'damaged', revision: 0 }),
			OWNER,
		);
		// b is one piece: left out whole, it adds nothing.
		const [mid] = await first.service.list('ord_1', OWNER);
		await first.service.check(
			'ord_1',
			bar.id,
			'b~1',
			mark({ check: 'cant_go', reason: 'missing', revision: (mid as StockOutNoteView).revision }),
			OWNER,
		);
		await first.service.check(
			'ord_1',
			bar.id,
			'b~1',
			mark({ check: 'good', revision: (mid as StockOutNoteView).revision + 1 }),
			OWNER,
		);
		const [after, mad] = await first.service.list('ord_1', OWNER);
		// Barasat: one of two a (₹2,100 less half the ₹100 coupon) and b: ₹4,150 + ₹79.40 delivery = ₹4,229.
		expect(after?.preview).toEqual({
			piecesINR: 4150,
			deliveryINR: 79.4,
			totalINR: 4229,
			paidINR: 8379,
			leftINR: null,
			invoiceNumber: 'TI/26-27/000002',
			heldAs: { damaged: 1, check: 0, missing: 0 },
		});
		expect(mad?.preview.leftINR).toBeNull();
		// The last place, after Barasat's invoice (₹4,229.40 stated as ₹4,229): no delivery, and the money of the piece
		// left out there (₹2,100 less half the coupon) is still with the shop.
		const billed = {
			...order,
			wholeRupees: true,
			lines: order.lines.map((line) =>
				line.lineId === 'a' ? { ...line, leftOut: [{ quantity: 1, reason: 'damaged', comment: '' }] } : line,
			),
		} as Order;
		const last = setup({
			order: billed,
			notes: [
				{ ...(first.notes[0] as StockOutNote), status: 'invoiced' },
				{ ...(first.notes[1] as StockOutNote) },
			],
			earlier: [
				{
					status: 'issued',
					totalINR: 4229,
					roundOffINR: -0.4,
					lines: [
						{ lineId: 'a', quantity: 1 },
						{ lineId: 'b', quantity: 1 },
					],
				},
				{ status: 'cancelled', totalINR: 1, lines: [{ lineId: 'c', quantity: 1 }] },
			],
		});
		const only = (await last.service.list('ord_1', OWNER)).find((n) => n.status === 'open');
		expect(only?.preview).toEqual({
			piecesINR: 2100,
			deliveryINR: 0,
			totalINR: 2100,
			paidINR: 8379,
			leftINR: 2050,
			invoiceNumber: 'TI/26-27/000002',
			heldAs: { damaged: 0, check: 0, missing: 0 },
		});
	});

	it('leaves an order that is not being checked alone, and loses a race to make a note quietly', async () => {
		const packed = setup({ order: makeOrder({ status: 'packed' }) });
		expect(await packed.service.list('ord_1', OWNER)).toEqual([]);
		expect(packed.insert).not.toHaveBeenCalled();
		// Every piece of its only line was left out already: nothing to check.
		const decided = makeOrder({ lines: [saree('a', 'v_a')] });
		Object.assign(decided.lines[0] as object, { leftOut: [{ quantity: 1, reason: 'damaged', comment: '' }] });
		expect(await setup({ order: decided }).service.list('ord_1', OWNER)).toEqual([]);
		const unassigned = setup({ order: makeOrder({ shipsFromLocationId: null }) });
		expect(await unassigned.service.sync('ord_1', null)).toEqual([]);
		const raced = setup();
		raced.insert.mockRejectedValueOnce(new Error('stock_out_note_exists'));
		expect(await raced.service.sync('ord_1', null)).toEqual([]);
		const broken = setup();
		broken.insert.mockRejectedValueOnce(new Error('database down'));
		await expect(broken.service.sync('ord_1', null)).rejects.toThrow('database down');
		await expect(setup({ order: null }).service.list('ord_1', OWNER)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('marks pieces, starts the order on the first mark, and refuses stale, closed, unknown or out-of-reach notes', async () => {
		const { service, notes, changeStatus, order } = setup();
		await service.sync('ord_1', 'adm_1');
		const id = notes[0]?.id as string;
		const good = await service.check(
			'ord_1',
			id,
			'a~1',
			mark({ check: 'good' }),
			OWNER,
			new Date('2026-12-22T00:45:00Z'),
		);
		expect(good.rows[0]).toMatchObject({
			check: 'good',
			checkedBy: 'adm_1',
			checkedAt: '2026-12-22T00:45:00.000Z',
			outcome: null,
		});
		expect(changeStatus).toHaveBeenCalledTimes(1);
		expect(order()?.status).toBe('processing');
		const bad = await service.check(
			'ord_1',
			id,
			'c~1',
			mark({ check: 'cant_go', reason: 'damaged', comment: 'Tear near border', revision: 1 }),
			OWNER,
		);
		expect(bad.rows[2]).toMatchObject({
			check: 'cant_go',
			reason: 'damaged',
			comment: 'Tear near border',
			outcome: 'leave_out',
		});
		const undone = await service.check(
			'ord_1',
			id,
			'c~1',
			mark({ check: 'unchecked', revision: 2, reason: 'damaged' }),
			OWNER,
		);
		expect(undone.rows[2]).toMatchObject({
			check: 'unchecked',
			reason: null,
			comment: '',
			checkedBy: null,
			checkedAt: null,
		});
		expect(changeStatus).toHaveBeenCalledTimes(1);
		await expect(
			service.check('ord_1', id, 'a~1', mark({ check: 'good', revision: 0 }), OWNER),
		).rejects.toBeInstanceOf(ConflictException);
		await expect(
			service.check('ord_1', id, 'zz', mark({ check: 'good', revision: 3 }), OWNER),
		).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			service.check('ord_2', id, 'a~1', mark({ check: 'good', revision: 3 }), OWNER),
		).rejects.toBeInstanceOf(NotFoundException);
		const staff = setup({ notes: [...notes], scope: { all: false, ids: ['loc_mad'] } });
		await expect(
			staff.service.check('ord_1', id, 'a~1', mark({ check: 'good', revision: 3 }), OWNER),
		).rejects.toBeInstanceOf(ForbiddenException);
		const closed = setup({ notes: notes.map((n) => ({ ...n, status: 'invoiced' as const })) });
		await expect(
			closed.service.check('ord_1', id, 'a~1', mark({ check: 'good', revision: 3 }), OWNER),
		).rejects.toBeInstanceOf(BadRequestException);
		const raced = setup({ notes: [...notes] });
		raced.save.mockRejectedValueOnce(new Error('stock_out_note_changed'));
		await expect(
			raced.service.check('ord_1', id, 'a~1', mark({ check: 'good', revision: 3 }), OWNER),
		).rejects.toBeInstanceOf(ConflictException);
		raced.save.mockRejectedValueOnce(new Error('disk full'));
		await expect(
			raced.service.check('ord_1', id, 'a~1', mark({ check: 'good', revision: 3 }), undefined),
		).rejects.toThrow('disk full');
	});

	it('keeps a mark when the order moved on meanwhile, and lets other status failures through', async () => {
		const { service, notes, changeStatus } = setup();
		await service.sync('ord_1', null);
		changeStatus.mockRejectedValueOnce(new ConflictException('order_changed'));
		const kept = await service.check('ord_1', notes[0]?.id as string, 'a~1', mark({ check: 'good' }), OWNER);
		expect(kept.rows[0]?.check).toBe('good');
		const other = setup();
		await other.service.sync('ord_1', null);
		other.changeStatus.mockRejectedValueOnce(new Error('mail down'));
		await expect(
			other.service.check('ord_1', other.notes[0]?.id as string, 'a~1', mark({ check: 'good' }), OWNER),
		).rejects.toThrow('mail down');
	});

	it('says who marked the latest piece and when, by their name, username or email', async () => {
		const users = {
			adm_1: { displayName: 'Shop Owner' },
			adm_2: { displayName: ' ', username: 'rahul' },
			adm_3: { email: 'mita@saha-textile.test' },
			adm_4: {},
		};
		const { service, notes } = setup({ users });
		expect((await service.list('ord_1', OWNER))[0]?.lastCheck).toBeNull();
		const id = notes[0]?.id as string;
		const who = async (userId: string, revision: number, at: string) => {
			await service.check(
				'ord_1',
				id,
				'a~1',
				mark({ check: 'good', revision }),
				{ userId } as never,
				new Date(at),
			);
			return (await service.list('ord_1', OWNER))[0]?.lastCheck;
		};
		expect(await who('adm_1', 0, '2026-12-22T00:40:00Z')).toEqual({
			byName: 'Shop Owner',
			at: '2026-12-22T00:40:00.000Z',
		});
		expect((await who('adm_2', 1, '2026-12-22T00:41:00Z'))?.byName).toBe('rahul');
		expect((await who('adm_3', 2, '2026-12-22T00:42:00Z'))?.byName).toBe('mita');
		expect((await who('adm_4', 3, '2026-12-22T00:43:00Z'))?.byName).toBeNull();
		expect((await who('adm_down', 4, '2026-12-22T00:44:00Z'))?.byName).toBeNull();
		// Two marked pieces: the later one names the checker.
		await service.check(
			'ord_1',
			id,
			'b~1',
			mark({ check: 'good', revision: 5 }),
			{ userId: 'adm_1' } as never,
			new Date('2026-12-22T00:39:00Z'),
		);
		expect((await service.list('ord_1', OWNER))[0]?.lastCheck?.at).toBe('2026-12-22T00:44:00.000Z');
		// Without the staff store, no name.
		const plain = setup();
		await plain.service.sync('ord_1', null);
		await plain.service.check('ord_1', plain.notes[0]?.id as string, 'a~1', mark({ check: 'good' }), OWNER);
		expect((await plain.service.list('ord_1', OWNER))[0]?.lastCheck?.byName).toBeNull();
	});

	it('sends another one of the same when asked, and starts nothing on an order already under way', async () => {
		const { service, notes, changeStatus } = setup({ order: makeOrder({ status: 'processing' }) });
		await service.sync('ord_1', null);
		const swap = await service.check(
			'ord_1',
			notes[0]?.id as string,
			'c~1',
			mark({ check: 'cant_go', reason: 'stained', outcome: 'swap' }),
			undefined,
		);
		expect(swap.rows[2]).toMatchObject({ outcome: 'swap', checkedBy: null });
		expect(changeStatus).not.toHaveBeenCalled();
	});

	it('prints the note, marking it printed and the order started the first time only', async () => {
		const { service, notes, renderActive, changeStatus } = setup();
		await service.sync('ord_1', null);
		const id = notes[0]?.id as string;
		const first = await service.print('ord_1', id, OWNER, new Date('2026-12-22T00:40:00Z'));
		expect(first.number).toBe('SN/26-27/000001');
		expect(renderActive).toHaveBeenCalledWith('stockOutNote', expect.objectContaining({ title: 'Stock-out note' }));
		expect(notes[0]).toMatchObject({ printedAt: '2026-12-22T00:40:00.000Z', printedBy: 'adm_1' });
		expect(changeStatus).toHaveBeenCalledTimes(1);
		await service.print('ord_1', id, undefined);
		expect(notes[0]?.revision).toBe(1);
		expect(notes[0]).toMatchObject({ printedAt: '2026-12-22T00:40:00.000Z', printedBy: 'adm_1' });
		const unprinted = () => setup({ notes: [{ ...(notes[0] as StockOutNote), printedAt: null, printedBy: null }] });
		const broken = unprinted();
		broken.save.mockRejectedValueOnce(new Error('disk full'));
		await expect(broken.service.print('ord_1', id, undefined)).rejects.toThrow('disk full');
		await expect(service.print('ord_1', 'none', undefined)).rejects.toBeInstanceOf(NotFoundException);
		const gone = setup({ notes: [{ ...(notes[0] as StockOutNote), locationId: 'loc_gone' }] });
		await gone.service.print('ord_1', id, undefined);
	});

	it('keeps the first print when a piece is marked while the paper is made, and the other’s when two print at once', async () => {
		const printed = setup({ order: makeOrder({ status: 'processing' }) });
		await printed.service.sync('ord_1', null);
		const id = printed.notes[0]?.id as string;
		const marked = (checkedBy: string) => {
			const note = printed.notes[0] as StockOutNote;
			const rows = note.rows.map((row, at) => (at ? row : { ...row, check: 'good' as const, checkedBy }));
			printed.notes[0] = { ...note, rows, revision: note.revision + 1 };
		};
		// Marked while the paper is made, and once more between the note being read and the print being kept.
		printed.renderActive.mockImplementationOnce(async () => {
			marked('adm_2');
			return new Uint8Array([37]);
		});
		printed.save.mockImplementationOnce(async () => {
			marked('adm_3');
			throw new Error('stock_out_note_changed');
		});
		await printed.service.print('ord_1', id, OWNER, new Date('2026-12-22T00:40:00Z'));
		expect(printed.notes[0]).toMatchObject({ printedAt: '2026-12-22T00:40:00.000Z', printedBy: 'adm_1' });
		expect(printed.notes[0]?.rows[0]).toMatchObject({ check: 'good', checkedBy: 'adm_3' });
		// Somebody else's print was kept first, or the note became its invoice meanwhile: it stays as it is.
		for (const meanwhile of [
			{ printedAt: '2026-12-22T00:39:00.000Z', printedBy: 'adm_2' },
			{ status: 'invoiced' as const, printedAt: null },
		]) {
			const late = setup({ order: makeOrder({ status: 'processing' }) });
			await late.service.sync('ord_1', null);
			late.renderActive.mockImplementationOnce(async () => {
				late.notes[0] = { ...(late.notes[0] as StockOutNote), ...meanwhile };
				return new Uint8Array([37]);
			});
			await late.service.print('ord_1', late.notes[0]?.id as string, OWNER);
			expect(late.notes[0]).toMatchObject(meanwhile);
			expect(late.save).not.toHaveBeenCalled();
		}
	});
});

describe('the stock-out note: what it shows when things have moved on', () => {
	it('names a gone line by its id, a gone place by its id, and a line without English by any name or its SKU', async () => {
		const order = makeOrder({ status: 'packed', lines: [saree('a', 'v_a'), saree('b', 'v_b')] });
		Object.assign(order.lines[0] as object, { title: { bn: 'মেরুন' } });
		Object.assign(order.lines[1] as object, { title: {} });
		const kept = {
			id: 'sn_9',
			number: 'SN/26-27/000009',
			orderId: 'ord_1',
			orderNumber: order.orderNumber,
			locationId: 'loc_gone',
			status: 'invoiced',
			rows: ['a', 'b', 'z'].map((lineId) => ({
				rowId: `${lineId}~1`,
				lineId,
				variantId: `v_${lineId}`,
				quantity: 1,
				check: 'good',
				reason: null,
				comment: '',
				photoAssetIds: [],
				outcome: null,
				checkedBy: null,
				checkedAt: null,
			})),
			printedAt: null,
			printedBy: null,
			invoiceId: 'inv_1',
			createdAt: '2026-12-22T00:00:00.000Z',
			createdBy: null,
			updatedAt: '2026-12-22T00:00:00.000Z',
			revision: 0,
		} as StockOutNote;
		const [view] = await setup({ order, notes: [kept] }).service.list('ord_1', undefined);
		expect(view?.locationName).toBe('loc_gone');
		expect(view?.rows.map((r) => [r.title, r.sku, r.unitPriceINR, r.amountINR])).toEqual([
			['মেরুন', 'SKU-a', 2100, 2100],
			['SKU-b', 'SKU-b', 2100, 2100],
			['z', '', 0, 0],
		]);
	});

	it('lets a failure to save a note it brings in step through', async () => {
		const open = {
			...(await (async () => {
				const first = setup();
				await first.service.sync('ord_1', null);
				return first.notes[0] as StockOutNote;
			})()),
		};
		const moved = setup({
			notes: [open],
			order: makeOrder({ status: 'processing', shipsFromLocationId: 'loc_mad' }),
		});
		moved.save.mockRejectedValueOnce(new Error('disk full'));
		await expect(moved.service.sync('ord_1', null)).rejects.toThrow('disk full');
	});
});

describe('the stock-out note as people see it', () => {
	const cantGo = (over: Record<string, unknown> = {}) => mark({ check: 'cant_go', reason: 'damaged', ...over });

	it('is made only by someone who works at a place of the order; anyone else reads it as it stands (OS-23)', async () => {
		const looker = setup({ scope: { all: false, ids: ['loc_mad'] } });
		expect(await looker.service.list('ord_1', OWNER)).toEqual([]);
		expect(looker.insert).not.toHaveBeenCalled();
		const works = setup({ scope: { all: false, ids: ['loc_bar'] } });
		expect((await works.service.list('ord_1', OWNER)).map((note) => note.mine)).toEqual([true]);
		const cancelled = { ...(works.notes[0] as StockOutNote), id: 'sn_old', status: 'cancelled' as const };
		const reads = setup({ notes: [...works.notes, cancelled], scope: { all: false, ids: ['loc_mad'] } });
		expect((await reads.service.list('ord_1', OWNER)).map((note) => [note.id, note.mine])).toEqual([
			[works.notes[0]?.id, false],
		]);
		expect(reads.save).not.toHaveBeenCalled();
	});

	it('lists a made-to-order piece as being made, with no spare to send instead (OS-02)', async () => {
		const order = makeOrder({
			lines: [
				saree('m', 'v_c', { madeToOrder: true }),
				saree('n', 'v_n', { madeToOrder: true }),
				saree('o', null as never, { madeToOrder: true }),
			],
		});
		const { service, notes } = setup({ order, stockless: ['p_n', 'p_o'] });
		const [view] = await service.list('ord_1', OWNER);
		// Without a stock record of its own the row names the variant, or the product.
		expect(view?.rows.map((row) => [row.variantId, row.madeToOrder, row.spare])).toEqual([
			['v_c', true, 0],
			['v_n', true, 0],
			['p_o', true, 0],
		]);
		await expect(
			service.check('ord_1', notes[0]?.id as string, 'm~1', cantGo({ outcome: 'swap' }), OWNER),
		).rejects.toMatchObject({ message: 'stock_out_swap_made_to_order' });
	});

	it('counts cloth sold by the metre in metres', async () => {
		const { service } = setup({
			metre: ['p_b'],
			order: makeOrder({ lines: [saree('a', 'v_a'), saree('b', 'v_b')] }),
		});
		expect((await service.list('ord_1', OWNER))[0]?.rows.map((row) => row.unit)).toEqual(['piece', 'metre']);
	});

	it('says what will be left for the buyer once this last note is decided', async () => {
		const balance = {
			goodsINR: 10_500,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 10_500,
			paidINR: 10_500,
			dueINR: 0,
			paidAheadINR: 0,
		};
		const order = makeOrder({
			balance,
			lines: [
				saree('a', 'v_a', { quantity: 3, lineTotalINR: 6300, lineTotalPaid: 6300 }),
				saree('b', 'v_b'),
				saree('c', 'v_c'),
			],
		});
		// One of the three was left out on an earlier note of this place.
		Object.assign(order.lines[0] as object, { leftOut: [{ quantity: 1, reason: 'stained', comment: '' }] });
		const { service, notes } = setup({ order });
		await service.sync('ord_1', null);
		const id = notes[0]?.id as string;
		await service.check('ord_1', id, 'a~1', cantGo(), OWNER);
		await service.check('ord_1', id, 'b~1', cantGo({ reason: 'missing', revision: 1 }), OWNER);
		const [view] = await service.list('ord_1', OWNER);
		expect(view?.preview).toMatchObject({ paidINR: 10_500, leftINR: 6300, heldAs: { damaged: 1, missing: 1 } });
	});

	it('refuses another one of the same with no free piece left at this place (OS-12)', async () => {
		const { service, notes } = setup({
			order: makeOrder({ lines: [saree('a', 'v_a'), saree('c', 'v_c', { quantity: 2 })] }),
		});
		await service.sync('ord_1', null);
		const id = notes[0]?.id as string;
		const swap = (rowId: string, revision: number) =>
			service.check('ord_1', id, rowId, cantGo({ outcome: 'swap', revision }), OWNER);
		// Nothing of `a` on record here; one free piece of `c`, for one of its two.
		await expect(swap('a~1', 0)).rejects.toMatchObject({ message: 'stock_out_swap_no_spare' });
		await expect(swap('c~1', 0)).resolves.toMatchObject({ revision: 1 });
		await expect(swap('c~2', 1)).rejects.toMatchObject({ message: 'stock_out_swap_no_spare' });
	});

	it('is not marked while a payment dispute holds the order (A-46)', async () => {
		const open = setup();
		await open.service.sync('ord_1', null);
		const order = makeOrder({
			disputeHolds: [{ disputeId: 'dsp_1', caseId: 'PP-D-1', state: 'open', since: '2026-12-22T00:00:00.000Z' }],
		});
		const held = setup({ notes: open.notes, order });
		await expect(
			held.service.check('ord_1', open.notes[0]?.id as string, 'a~1', mark({ check: 'good' }), OWNER),
		).rejects.toMatchObject({ message: 'order_held_by_dispute' });
		expect(held.save).not.toHaveBeenCalled();
	});
});

describe('the printed stock-out note (picture 21)', () => {
	const seller = { name: 'Saha Textile', lines: ['Barasat warehouse', '14 Jessore Road, Barasat, 700124'] } as never;
	const note = (rows: StockOutNote['rows']): StockOutNote =>
		({
			id: 'sn_1',
			number: 'SN/26-27/000001',
			orderId: 'ord_1',
			orderNumber: 'ST-2612-257560',
			locationId: 'loc_bar',
			status: 'open',
			rows,
			printedAt: null,
			printedBy: null,
			invoiceId: null,
			createdAt: '2026-12-21T19:10:00.000Z',
			createdBy: null,
			updatedAt: '2026-12-21T19:10:00.000Z',
			revision: 0,
		}) as StockOutNote;
	const row = (rowId: string, lineId: string, over: Partial<StockOutNote['rows'][number]> = {}) => ({
		rowId,
		lineId,
		variantId: 'v',
		quantity: 1,
		check: 'unchecked' as const,
		reason: null,
		comment: '',
		photoAssetIds: [],
		outcome: null,
		checkedBy: null,
		checkedAt: null,
		...over,
	});

	it('lists each piece with its boxes, the place and the date in India, and what is wrong once marked', () => {
		const order = {
			...makeOrder({ lines: [saree('a', 'v_a', { attributes: { colour: 'Maroon' } }), saree('c', 'v_c')] }),
			addresses: {
				delivery: {
					fullName: 'Ananya Sen',
					line1: '22 Lake Terrace',
					city: 'Kolkata',
					postalCode: '700029',
					state: 'West Bengal',
					country: 'IN',
				},
			},
		} as Order;
		const data = stockOutNoteData(
			order,
			note([
				row('a~1', 'a', { check: 'good' }),
				row('c~1', 'c', { check: 'cant_go', reason: 'damaged', comment: 'Tear near border' }),
				row('x~1', 'x', { quantity: 2, check: 'cant_go', reason: 'missing' }),
			]),
			'Barasat warehouse',
			seller,
		);
		expect(data).toMatchObject({
			doc: 'stockOutNote',
			number: 'SN/26-27/000001',
			date: '22 Dec 2026',
			values: {
				noteNo: 'SN/26-27/000001',
				orderNo: 'ST-2612-257560',
				takeFrom: 'Barasat warehouse',
				pieces: '4 pieces',
			},
			parties: { shipTo: { lines: ['Ananya Sen', '22 Lake Terrace, Kolkata, 700029', 'West Bengal'] } },
			signatures: { checkedPackedBy: '' },
		});
		expect(data.rows?.map((r) => r.cells)).toEqual([
			{ good: 'yes', cantGo: '', index: '1', item: 'Maroon Handloom Tant Saree · Maroon', qty: '1', wrong: '' },
			{
				good: '',
				cantGo: 'yes',
				index: '2',
				item: 'Cream Kalamkari Print Saree',
				qty: '1',
				wrong: 'Damaged or torn: Tear near border',
			},
			{ good: '', cantGo: 'yes', index: '3', item: 'x', qty: '2', wrong: 'Missing from the shelf' },
		]);
	});

	it('prints one piece in words, and no Ship to without a delivery address', () => {
		const order = makeOrder({ lines: [saree('b', 'v_b')] });
		Object.assign(order.lines[0] as object, { title: { bn: 'টিল' } });
		const data = stockOutNoteData(order, note([row('b~1', 'b')]), 'Madhyamgram shop', seller);
		expect(data.values['pieces']).toBe('1 piece');
		const nameless = makeOrder({ lines: [saree('b', 'v_b')] });
		Object.assign(nameless.lines[0] as object, { title: {} });
		const stateless = {
			...nameless,
			addresses: {
				delivery: { fullName: 'Ritu Agarwal', line1: '5 Alipore Road', city: 'Kolkata', country: 'IN' },
			},
		} as Order;
		const plain = stockOutNoteData(stateless, note([row('b~1', 'b')]), 'Barasat warehouse', seller);
		expect(plain.rows?.[0]?.cells['item']).toBe('SKU-b');
		expect(plain.parties).toEqual({
			shipTo: { heading: 'Ship to', lines: ['Ritu Agarwal', '5 Alipore Road, Kolkata'] },
		});
		expect(data.parties).toEqual({});
		expect(data.rows?.[0]?.cells['item']).toBe('টিল');
	});
});

describe('the stock-out note routes', () => {
	it('lists, marks and prints through the service', async () => {
		const notes = {
			list: vi.fn(async () => []),
			check: vi.fn(async () => ({ id: 'sn_1' })),
			print: vi.fn(async () => ({ number: 'SN/26-27/000001', pdf: new Uint8Array([1]) })),
		};
		const invoicing = {
			invoice: vi.fn(async () => ({ invoice: { id: 'ti_7' } })),
			close: vi.fn(async () => ({ nothingToSend: true })),
		};
		const controller = new StockOutNotesController(notes as never, invoicing as never);
		expect(await controller.invoice('ord_1', 'sn_1', { revision: 3, moneyLeft: 'hold' }, OWNER)).toEqual({
			invoice: { id: 'ti_7' },
		});
		expect(invoicing.invoice).toHaveBeenCalledWith('ord_1', 'sn_1', { revision: 3, moneyLeft: 'hold' }, OWNER);
		expect(await controller.close('ord_1', 'sn_1', { revision: 3 }, OWNER)).toEqual({ nothingToSend: true });
		expect(invoicing.close).toHaveBeenCalledWith('ord_1', 'sn_1', { revision: 3 }, OWNER);
		expect(await controller.list('ord_1', OWNER)).toEqual([]);
		expect(await controller.check('ord_1', 'sn_1', 'a~1', mark({ check: 'good' }), OWNER)).toEqual({ id: 'sn_1' });
		const headers: Record<string, string> = {};
		const reply = { header: vi.fn((k: string, v: string) => ((headers[k] = v), reply)), send: vi.fn() };
		await controller.pdf('ord_1', 'sn_1', reply as never, OWNER);
		expect(headers['Content-Disposition']).toBe('inline; filename="SN-26-27-000001 stock-out note.pdf"');
		expect(reply.send).toHaveBeenCalled();
	});
});
