import { describe, expect, it, vi } from 'vitest';

import { FoundPieces, type LeafSold, type PiecesLacking } from '../src/purchasing/found-pieces.service';

/**
 * Pieces a paper leaf sold while no place has them (date rules, version 2): what is lacking, and the adjustment they come
 * in with. The whole sale, its books and the count after it are tried on a real database in
 * `paper-leaf-sale-replica-set.test.ts`.
 */

const fact = (over: object = {}) =>
	({
		variantId: 'var_1',
		productId: 'prd_1',
		sku: 'SAR-BAN-RED',
		soldBy: 'piece',
		title: { en: 'Banarasi Saree' },
		tracked: true,
		hsnCode: '5007',
		galleryAssetId: 'media_1',
		...over,
	}) as unknown as PiecesLacking['fact'];
const LEAF: LeafSold = {
	number: 'HB/0041',
	locationId: 'loc_gar',
	booksOn: '2026-12-01',
	key: 'leaf:pb_gar:41',
	mayPostWhenClosed: true,
};
const NOW = new Date('2026-12-14T06:00:00.000Z');
const ctx = { tx: 1 } as never;

function setup(items: Record<string, { fact: PiecesLacking['fact']; free: number }> = {}) {
	const writer = {
		facts: vi.fn(async (id: string) => items[id]!.fact),
		freeInAll: vi.fn(async (of: PiecesLacking['fact'], _context?: unknown) => items[of.variantId]!.free),
		apply: vi.fn(async (change: { quantity: number }, _context: unknown) => ({
			valueINR: 3_000 * change.quantity,
			layers: [{ quantity: change.quantity, unitCostINR: 3_000, source: null }],
			locationId: 'loc_gar',
			onHandBefore: 0,
			onHandAfter: change.quantity,
		})),
	};
	const support = {
		nameOf: vi.fn(async () => 'Asha Das'),
		thumbnails: vi.fn(async () => new Map([['media_1', 'https://media.test/1.webp']])),
		record: vi.fn(),
	};
	const books = {
		number: vi.fn(async () => 'SA/26-27/000004'),
		posted: vi.fn(async () => ({ number: 'SA/26-27/000004', voucherId: 'jv_1', itcReversedINR: null })),
	};
	const requests = { save: vi.fn() };
	return {
		found: new FoundPieces(writer as never, support as never, books as never, requests as never),
		writer,
		support,
		books,
		requests,
	};
}

describe('pieces a paper leaf sold that no place has', () => {
	it('are what was sold less what is free everywhere, one item however many lines it stands on', async () => {
		const items = {
			var_1: { fact: fact(), free: 1 },
			// Kept for more orders than there are pieces: none is free, and none more is lacking for it.
			var_2: { fact: fact({ variantId: 'var_2' }), free: -2 },
			var_3: { fact: fact({ variantId: 'var_3' }), free: 5 },
			var_4: { fact: fact({ variantId: 'var_4', tracked: false }), free: 0 },
		};
		const { found, writer } = setup(items);
		const sold = [
			{ variantId: 'var_1', quantity: 1 },
			{ variantId: 'var_2', quantity: 1 },
			{ variantId: 'var_1', quantity: 2 },
			{ variantId: 'var_3', quantity: 5 },
			{ variantId: 'var_4', quantity: 1 },
		];
		expect(await found.lacking(sold, ctx)).toEqual([
			{ fact: items.var_1.fact, quantity: 2 },
			{ fact: items.var_2.fact, quantity: 1 },
		]);
		expect(writer.freeInAll.mock.calls.every(([, context]) => context === ctx)).toBe(true);
	});

	it('come in as one ordinary found adjustment for each item, on the day the books take the sale', async () => {
		const { found, writer, books, requests, support } = setup();
		const [made, plain] = await found.bringIn(
			[
				{ fact: fact(), quantity: 2 },
				{ fact: fact({ variantId: 'var_2', sku: 'SAR-OLD', title: {}, galleryAssetId: null }), quantity: 1 },
			],
			LEAF,
			'adm_asha',
			ctx,
			NOW,
		);
		// Nothing was bought, so the pieces bring no input tax; their number and voucher are of 1 December.
		expect(writer.apply.mock.calls[0]).toEqual([
			expect.objectContaining({
				action: 'add',
				quantity: 2,
				referenceNumber: 'SA/26-27/000004',
				locationId: 'loc_gar',
				on: '2026-12-01',
				inputTaxRatePct: 0,
			}),
			ctx,
		]);
		const booked = new Date('2026-11-30T18:30:00.000Z');
		expect(books.number).toHaveBeenCalledWith(ctx, booked, expect.objectContaining({ by: 'adm_asha' }));
		expect(books.posted).toHaveBeenCalledWith(
			expect.objectContaining({ valueINR: 6_000, mayPostWhenClosed: true }),
			'SA/26-27/000004',
			ctx,
			'adm_asha',
			booked,
		);
		expect(made).toMatchObject({
			title: 'Banarasi Saree',
			imageUrl: 'https://media.test/1.webp',
			note: 'Sold on paper leaf HB/0041, with none left in stock. Count this item.',
			status: 'applied',
			selfApproved: true,
			requestedAt: NOW.toISOString(),
			applied: { onHandBefore: 0, onHandAfter: 2 },
		});
		// An item with no name in English and no picture goes by its SKU.
		expect(plain).toMatchObject({ title: 'SAR-OLD', imageUrl: null });
		expect(requests.save.mock.calls.map(([, key, context]) => [key, context])).toEqual([
			['leaf:pb_gar:41:var_1', ctx],
			['leaf:pb_gar:41:var_2', ctx],
		]);
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'stock.add',
				text: expect.stringContaining('Asha Das entered paper leaf HB/0041: 2 × SAR-BAN-RED'),
			}),
			ctx,
		);
	});

	it('show no picture when the item’s own is gone', async () => {
		const { found, support } = setup();
		support.thumbnails.mockResolvedValue(new Map());
		const [made] = await found.bringIn([{ fact: fact(), quantity: 1 }], LEAF, null, ctx);
		expect(made).toMatchObject({ imageUrl: null, requestedBy: null });
	});
});
