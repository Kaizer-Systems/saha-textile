import { StockMovementRefusedError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PurchaseEntryBuilder } from '../src/purchasing/purchase-entry-builder';
import { gstinTakenRefusal, stockShortHere } from '../src/purchasing/purchasing-support';
import { StockAdjustmentBooks } from '../src/purchasing/stock-adjustment-books';
import { StockApprovalsService } from '../src/purchasing/stock-approvals.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { StockWriter } from '../src/purchasing/stock-writer';
import { StockCountsController } from '../src/purchasing/stock.controller';
import { StockService } from '../src/purchasing/stock.service';
import { hsnRateTemplates } from './hsn-rates-memory';
import { AGARTALA, MAIN, purchasePlaces } from './purchase-places-memory';

/**
 * Stock where it is kept (brief "Locations, refunds and money from abroad" §2): one location's own list, the words of a
 * refusal that says how many are there, and where a count may be taken.
 */

const HERE = { locationId: 'loc_aga', onHand: 5, held: 2, reserved: 1 };
const SAREE = { sku: 'SAR-1', soldBy: 'piece' as const };
const wordsOf = (error: unknown) =>
	(error as { getResponse(): { issues: { message: string }[] } }).getResponse().issues[0]?.message;

describe('a place that can’t cover a change', () => {
	const writer = (locations: unknown[] | null) =>
		new StockWriter(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			locations && ({ list: async () => locations } as never),
		);

	it('is named in the refusal, by the writer and by the purchase documents alike', async () => {
		const refused = new StockMovementRefusedError('v1', HERE);
		const kept = writer([MAIN, AGARTALA]);
		const places = purchasePlaces({ locations: [MAIN, AGARTALA] });
		expect([await kept.placeName('loc_aga'), await places.placeName('loc_aga')]).toEqual([
			'Agartala store',
			'Agartala store',
		]);
		// Five on hand, two held and one kept for orders leave two free.
		const words = wordsOf(await kept.shortHere(refused, SAREE));
		expect(words).toBe(
			'Agartala store has 2 of SAR-1 free now: 5 on hand, 2 held and 1 kept for orders. Nothing was changed.',
		);
		expect(wordsOf(await places.shortHere(refused, SAREE))).toBe(words);
	});

	it('has no name when none is asked, none is kept, or it is gone; the shop then stands for it', async () => {
		const places = purchasePlaces({ locations: [MAIN] });
		expect([
			await writer([MAIN]).placeName(null),
			await writer(null).placeName('loc_main'),
			await writer([MAIN]).placeName('loc_gone'),
			await places.placeName(null),
			await places.placeName('loc_gone'),
		]).toEqual([null, null, null, null, null]);
		expect(wordsOf(stockShortHere({ ...SAREE, place: null, here: HERE }))).toMatch(/^The shop has 2/);
	});

	it('is not blamed for a refusal that names no place, or no item', async () => {
		const plain = new StockMovementRefusedError('v1');
		const places = purchasePlaces({ locations: [MAIN, AGARTALA] });
		expect(await writer([MAIN]).shortHere(plain, SAREE)).toBeNull();
		expect(await places.shortHere(plain, SAREE)).toBeNull();
		expect(await places.shortHere(new StockMovementRefusedError('v1', HERE), undefined)).toBeNull();
	});
});

describe('All stock of one location', () => {
	const fact = (variantId: string, over: Record<string, unknown> = {}) => ({
		variantId,
		productId: `p_${variantId}`,
		sku: variantId.toUpperCase(),
		title: { en: variantId },
		optionsLabel: '',
		galleryAssetId: null,
		categoryName: 'Sarees',
		soldBy: 'piece',
		onHand: 3,
		held: 0,
		reserved: 0,
		lowStockLevel: 1,
		madeToOrder: false,
		tracked: true,
		...over,
	});
	const layer = (id: string, variantId: string, locationId: string, quantityRemaining: number) => ({
		id,
		variantId,
		locationId,
		receivedAt: '2026-10-01T00:00:00.000Z',
		quantityRemaining,
		unitCostINR: 310,
	});
	const at = { locationId: 'loc_aga', orUnplaced: false };
	const setup = (use: unknown = { stockValuePaise: async () => 93_050 }) => {
		const holds = {
			open: vi.fn(async () => ({ items: [], total: 0, counts: {} })),
			openByReason: vi.fn(async () => [
				{ variantId: 'v2', reason: 'photoshoot', quantity: 1 },
				{ variantId: 'v2', reason: 'store_display', quantity: 1 },
				{ variantId: 'v9', reason: 'other', quantity: 4 },
			]),
		};
		const service = new StockService(
			{
				list: async () => ({
					items: [fact('v1'), fact('v2', { held: 2 })],
					total: 2,
					counts: { all: 2 },
					// A cut of fabric, a saree, and an item whose parcel left while the list was read.
					sold: [
						{ variantId: 'v3', metre: true },
						{ variantId: 'v1', metre: false },
						{ variantId: 'v4', metre: false },
					],
				}),
				totals: async () => ({ pieces: 6, metresTenths: 0, low: 0, out: 0, held: 2 }),
				soldSince: async () => new Map([['v1', 1]]),
				items: async () => new Map([['v1', fact('v1')]]),
				openLayers: async () => [layer('l1', 'v1', 'loc_aga', 3), layer('l2', 'v1', 'loc_main', 9)],
			} as never,
			holds as never,
			{} as never,
			{} as never,
			{} as never,
			new StockWriter(
				{} as never,
				{
					// None of the saree sold last month is left here.
					locationStock: async () => [
						{ variantId: 'v1', locationId: 'loc_aga', onHand: 0, held: 0, reserved: 0 },
					],
				} as never,
				{} as never,
				{} as never,
				{ list: async () => [MAIN, AGARTALA] } as never,
			),
			{ today: () => '2026-11-24', thumbnails: async () => new Map() } as never,
			null,
			{
				stockView: async () => ({
					at,
					inReach: true,
					everywhere: false,
					reach: ['loc_aga'],
					home: 'loc_main',
				}),
			} as never,
			use as never,
		);
		vi.spyOn(service, 'offShelf').mockResolvedValue({
			checking: new Map([['v2', 1]]),
			sold: new Map([
				['v1', 2],
				['v3', 25],
			]),
		});
		return { service, holds };
	};
	const reader = { userId: 'adm_1', permissions: ['stock.cost'] } as never;
	const query = { page: 1, pageSize: 20, locationId: 'loc_aga' } as never;

	it('shows its own layers, value, holds and pieces off the shelf', async () => {
		const { service, holds } = setup();
		const seen = await service.list(query, reader);
		expect(holds.openByReason).toHaveBeenCalledWith(['v2'], at);
		// Three of its own at ₹310; the nine in the main warehouse are not its.
		expect(seen.items[0]).toMatchObject({
			sku: 'V1',
			valueAtCostINR: 930,
			soldToShip: 2,
			beingChecked: 0,
			heldBy: [],
		});
		expect(seen.items[1]).toMatchObject({
			sku: 'V2',
			soldToShip: 0,
			beingChecked: 1,
			heldBy: [
				{ reason: 'photoshoot', quantity: 1 },
				{ reason: 'store_display', quantity: 1 },
			],
		});
		// Pieces to ship: a cut of fabric counts as one, the saree as its two.
		expect(seen.counts).toMatchObject({ all: 2, soldToShip: 3 });
		expect(seen.tiles).toMatchObject({ valueAtCostINR: 930.5, outSoldLast30Days: 1 });
		expect(seen.scope).toEqual({ locationId: 'loc_aga', inReach: true, seesCost: true });
	});

	it('leaves the value out where a location’s cost can’t be read', async () => {
		expect((await setup(null).service.list(query, reader)).tiles.valueAtCostINR).toBeNull();
	});
});

describe('where a count is taken', () => {
	const setup = (everywhere: boolean) => {
		const start = vi.fn(async (_body: unknown, _actor: string | null) => 'started');
		const place = vi.fn(async () => ({ id: 'loc_aga' }));
		const controller = new StockCountsController(
			{ start } as never,
			{ place, stockView: async () => ({ everywhere }) } as never,
		);
		return { controller, start, place };
	};
	const by = { userId: 'adm_1', permissions: [] } as never;

	it('is one of the starter’s locations, or every one for someone who works everywhere', async () => {
		const one = setup(false);
		expect(await one.controller.start({ locationId: 'loc_aga' } as never, by)).toBe('started');
		expect(one.place).toHaveBeenCalledWith('loc_aga', by, 'locationId');
		await expect(one.controller.start({ locationId: null } as never, by)).rejects.toMatchObject({
			response: {
				message: 'count_place_required',
				issues: [{ message: 'Pick one of your locations to count.' }],
			},
		});
		expect(one.start).toHaveBeenCalledTimes(1);
		const all = setup(true);
		expect(await all.controller.start({ locationId: null } as never, by)).toBe('started');
		expect(all.start).toHaveBeenCalledWith({ locationId: null }, 'adm_1');
	});
});

describe('a change that no longer fits when it is decided', () => {
	it('is refused with the reason: the hold it draws from has fewer pieces now', async () => {
		const apply = vi.fn();
		const service = new StockApprovalsService(
			{
				findById: async () => ({
					id: 'adj_1',
					kind: 'adjustment',
					status: 'pending',
					variantId: 'v1',
					action: 'remove',
					quantity: 2,
					holdId: 'hold_1',
					locationId: 'loc_aga',
					requestedBy: 'adm_2',
				}),
			} as never,
			{
				facts: async () => ({ ...SAREE, tracked: true }),
				holdById: async () => ({ id: 'hold_1', quantity: 1, status: 'open' }),
				placeOf: async (id: string) => id,
				stockAt: async () => HERE,
				apply,
			} as never,
			{} as never,
			{ nameOf: async () => 'Rina' } as never,
			null,
		);
		await expect(
			service.approve('adj_1', { userId: 'adm_1', permissions: ['stock.approve'] } as never),
		).rejects.toMatchObject({
			response: {
				message: 'adjust_over_hold',
				issues: [{ message: expect.stringMatching(/^Only 1.* is held there\.$/) }],
			},
		});
		expect(apply).not.toHaveBeenCalled();
	});

	it('of a count, by an item its lines don’t have, is the held pieces’ refusal', async () => {
		const shortHere = vi.fn();
		const line = {
			variantId: 'v1',
			productId: 'p1',
			...SAREE,
			atStart: 5,
			soldDuring: 0,
			expected: 5,
			counted: 4,
			difference: -1,
			valueINR: null,
			note: null,
		};
		const service = new StockCountsService(
			{
				findById: async () => ({
					id: 'sc_1',
					number: 'SC/26-27/000001',
					status: 'review',
					startedAt: '2026-11-24T04:00:00.000Z',
					locationId: null,
					lines: [line],
					version: 2,
				}),
			} as never,
			{ items: async () => new Map(), movedSince: async () => new Map(), openLayers: async () => [] } as never,
			{} as never,
			{} as never,
			{
				placeOf: async () => null,
				layersAt: async <T>(layers: readonly T[]) => [...layers],
				apply: async () => Promise.reject(new StockMovementRefusedError('v_other', HERE)),
				shortHere,
			} as never,
			{
				inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}),
				adding: async <T>(_kind: string, work: (context: unknown) => Promise<T>) => work({}),
				thumbnails: async () => new Map(),
				names: async () => new Map(),
			} as never,
		);
		await expect(service.apply('sc_1', 'adm_1', null, true)).rejects.toMatchObject({
			response: { message: 'count_below_held' },
		});
		expect(shortHere).not.toHaveBeenCalled();
	});
});

describe('small refusals and numbers', () => {
	it('a GSTIN another business has: its name, or none once it is gone', () => {
		const of = (holder: Parameters<typeof gstinTakenRefusal>[1]) =>
			wordsOf(gstinTakenRefusal('19AAACB1234F1Z5', holder));
		expect(of({ id: 'sup_1', legalName: 'Bishnupur Weavers' })).toBe(
			'Bishnupur Weavers already has GSTIN 19AAACB1234F1Z5.',
		);
		expect(of(null)).toBe('Another business already has GSTIN 19AAACB1234F1Z5.');
	});

	it('the next stock adjustment number is shown for the day asked, or today', async () => {
		const preview = vi.fn(async (_kind: string, _on: { date: Date }) => 'SA/26-27/0010');
		const books = new StockAdjustmentBooks({ preview } as never, {} as never, {} as never);
		const on = new Date('2026-11-20T06:00:00.000Z');
		expect(await books.nextNumber(on)).toBe('SA/26-27/0010');
		await books.nextNumber();
		expect(preview.mock.calls[0]).toEqual(['stockAdjustment', { date: on }]);
		expect(preview.mock.calls[1]?.[1].date).toBeInstanceOf(Date);
	});

	it('a bill for more than the books hold on one entry is refused at Save', async () => {
		const supplier = {
			id: 'sup_1',
			legalName: 'Bishnupur Weavers',
			active: true,
			taxType: 'intra_state',
			kind: 'regular',
			gstin: '19AAACB1234F1Z5',
			stateCode: '19',
			paymentTermsDays: 30,
		};
		const item = {
			variantId: 'v1',
			productId: 'p1',
			...SAREE,
			title: { en: 'Baluchari saree' },
			hsnCode: '5007',
			productStatus: 'published',
			productType: 'simple',
			tracked: true,
		};
		const builder = new PurchaseEntryBuilder(
			{ findById: async () => supplier } as never,
			{ findById: async () => null } as never,
			{ lastPurchases: async () => new Map(), findLookalike: async () => null } as never,
			{ items: async () => new Map([['v1', item]]) } as never,
			{
				settings: async () => ({ priceChangeWarnPct: 10, marginFloorPct: 0 }),
				today: () => '2026-11-24',
				thumbnails: async () => new Map(),
				attachment: async () => null,
				buyerUnderComposition: async () => false,
				requireHomeState: async () => '19',
			} as never,
			purchasePlaces(),
			{ seen: async () => ({ year: null, sameYear: null, otherYear: null }) } as never,
			hsnRateTemplates,
		);
		const bill = {
			supplierId: 'sup_1',
			purchaseOrderId: null,
			billNumber: 'BW/1',
			billDate: '2026-11-20',
			goodsReceivedOn: '2026-11-22',
			locationId: 'loc_main',
			pricesIncludeGst: false,
			freightINR: 0,
			freightGstRatePct: 0,
			roundOffINR: 0,
			printedTotalINR: null,
			billAttachmentAssetId: null,
			// ₹999.99 crore before GST: under the ₹1,000 crore the books hold, and over it with its 5%.
			lines: [{ variantId: 'v1', quantity: 100_000, unitPriceINR: 99_999, freeOnBill: false, gstRatePct: 5 }],
		};
		await expect(builder.build(bill as never, null, null)).rejects.toMatchObject({
			response: {
				message: 'bill_too_large',
				issues: [{ message: expect.stringContaining('This bill comes to more than the books hold') }],
			},
		});
	});
});
