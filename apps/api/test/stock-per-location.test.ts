import type { Location, LocationWrite, AdminUserLocations } from '@saha-textile/contracts';
import type { LocationRepository } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BackInStockMovement } from '../src/infra/back-in-stock-movement';
import { LocationStockMovement } from '../src/infra/location-stock-movement';
import { LocationsService } from '../src/locations/locations.service';
import { StockController, StockCountsController } from '../src/purchasing/stock.controller';
import { StockService } from '../src/purchasing/stock.service';
import { StockWriter, type StockChange } from '../src/purchasing/stock-writer';
import { AGARTALA, MAIN, purchasePlaces } from './purchase-places-memory';

/**
 * Stock per location, who sees which location and stock for the website (brief "Locations, refunds and money from
 * abroad" §2–3, decisions 3, 4 Option A and 5, approved 2026-12-07). Everything in memory.
 */

const OFFICE: Location = { ...MAIN, id: 'loc_office', name: 'Office', shortCode: 'OFF', warehouse: false };
const CLOSED: Location = { ...MAIN, id: 'loc_closed', name: 'Closed', shortCode: 'CLS', active: false };

const fact = (variantId: string, over: Record<string, unknown> = {}) => ({
	variantId,
	productId: `prd_${variantId}`,
	sku: variantId.toUpperCase(),
	barcode: null,
	title: { en: `Saree ${variantId}` },
	optionsLabel: '',
	galleryAssetId: null,
	productType: 'simple',
	productStatus: 'live',
	soldBy: 'piece',
	madeToOrder: false,
	tracked: true,
	hsnCode: '5007',
	categoryIds: [],
	categoryName: 'Sarees',
	sellingPriceINR: 1000,
	mrpINR: null,
	onHand: 8,
	held: 0,
	reserved: 0,
	lowStockLevel: 2,
	variantCount: 1,
	...over,
});
const layer = (id: string, variantId: string, remaining: number, cost: number, locationId?: string) => ({
	id,
	variantId,
	receivedAt: '2026-01-10T00:00:00.000Z',
	sourceType: 'purchase_invoice',
	sourceNumber: `PE/${id}`,
	purchaseInvoiceId: null,
	sourceLineId: null,
	quantityReceived: remaining,
	quantityRemaining: remaining,
	unitCostINR: cost,
	inputTaxRatePct: 5,
	...(locationId ? { locationId } : {}),
});
// var_1: 3 at Agartala (one held), 5 at the main warehouse; var_2 was never split (all the default location's).
const split = [
	{ variantId: 'var_1', locationId: 'loc_aga', onHand: 3, held: 1, reserved: 0 },
	{ variantId: 'var_1', locationId: 'loc_main', onHand: 5, held: 0, reserved: 0 },
];
const layers = [
	layer('lay_aga', 'var_1', 3, 100, 'loc_aga'),
	layer('lay_main', 'var_1', 5, 300, 'loc_main'),
	layer('lay_old', 'var_1', 0, 50),
];

function writerOf(locations: Location[] | null = [MAIN, AGARTALA], rows: Array<Record<string, unknown>> = split) {
	const holdsSaved: Record<string, unknown>[] = [];
	const writer = new StockWriter(
		{
			items: async (ids: string[]) => new Map(ids.map((id) => [id, fact(id)])),
			openLayers: async () => layers,
			layersOf: async () => layers,
		} as never,
		{
			locationStock: async () => rows,
			consumeLayer: async () => undefined,
			move: async () => ({ onHandAfter: 8, heldAfter: 1 }),
		} as never,
		{ createLayer: async () => undefined } as never,
		{
			findById: async () => null,
			save: async (hold: Record<string, unknown>) => void holdsSaved.push(hold),
		} as never,
		null,
		null,
		locations ? ({ list: async () => locations } as never) : null,
	);
	return { writer, holdsSaved };
}

const change = (over: Partial<StockChange> = {}): StockChange => ({
	variantId: 'var_1',
	action: 'hold',
	quantity: 1,
	reasonCode: null,
	holdReason: 'photoshoot',
	holdId: null,
	note: 'For the catalogue shoot.',
	referenceType: 'stock_adjustment',
	referenceId: 'adj_1',
	referenceNumber: null,
	actor: 'adm_1',
	approver: null,
	source: 'manual_adjustment',
	...over,
});

describe('the stock writer reads one location’s share', () => {
	it('keeps to a location; the default one also holds what was never split', async () => {
		const { writer } = writerOf();
		expect(await writer.at('loc_main')).toEqual({ locationId: 'loc_main', orUnplaced: true });
		const main = await writer.splitAt(
			[fact('var_1'), fact('var_2', { onHand: 4, held: 1, reserved: 1 })] as never,
			await writer.at('loc_main'),
		);
		expect(main.get('var_1')).toEqual({ onHand: 5, held: 0, reserved: 0 });
		expect(main.get('var_2')).toEqual({ onHand: 4, held: 1, reserved: 1 });
		const aga = await writer.splitAt([fact('var_1'), fact('var_2')] as never, await writer.at('loc_aga'));
		expect(aga.get('var_1')).toEqual({ onHand: 3, held: 1, reserved: 0 });
		expect(aga.get('var_2')).toEqual({ onHand: 0, held: 0, reserved: 0 });
	});

	it('holds pieces where they are; without the locations kept, the hold has no place', async () => {
		const placed = writerOf();
		await placed.writer.apply(change({ locationId: 'loc_aga' }), {});
		expect(placed.holdsSaved[0]).toMatchObject({ locationId: 'loc_aga', reason: 'photoshoot' });
		const bare = writerOf(null);
		await bare.writer.apply(change(), {});
		expect(bare.holdsSaved[0]).not.toHaveProperty('locationId');
	});
});

describe('the stock screens’ locations', () => {
	const fenced = () =>
		purchasePlaces({
			locations: [MAIN, AGARTALA, OFFICE, CLOSED],
			scope: { all: false, ids: ['loc_aga', 'loc_office'], current: 'loc_aga' },
		});

	it('lists every active location that holds stock, marked where the reader works', async () => {
		expect(await fenced().forStock(undefined)).toEqual([
			{ id: 'loc_main', name: 'Main warehouse', shortCode: 'MAIN', inReach: false, isDefault: true },
			{ id: 'loc_aga', name: 'Agartala store', shortCode: 'AGA', inReach: true, isDefault: false },
		]);
	});

	it('says whose stock All Stock shows and what the reader may do there', async () => {
		expect(await fenced().stockView(null, undefined)).toEqual({
			at: null,
			inReach: true,
			everywhere: false,
			reach: ['loc_aga'],
			home: 'loc_main',
		});
		expect(await fenced().stockView('loc_main', undefined)).toMatchObject({
			at: { locationId: 'loc_main', orUnplaced: true },
			inReach: false,
		});
		expect(await fenced().stockView('loc_aga', undefined)).toMatchObject({
			at: { locationId: 'loc_aga', orUnplaced: false },
			inReach: true,
		});
		await expect(fenced().stockView('loc_office', undefined)).rejects.toMatchObject({
			response: { message: 'location_unknown' },
		});
		const nowhere = purchasePlaces({ locations: [MAIN], scope: { all: false, ids: [] } });
		expect(await nowhere.stockView(null, undefined)).toMatchObject({ inReach: false, everywhere: false });
		expect(await purchasePlaces({ locations: [MAIN, AGARTALA] }).stockView(null, undefined)).toMatchObject({
			everywhere: true,
		});
	});
});

describe('All Stock per location (§2–3)', () => {
	const owner = { userId: 'adm_1', permissions: ['stock.index', 'stock.cost'] } as never;
	const manager = { userId: 'adm_2', permissions: ['stock.index', 'stock.cost'] } as never;

	function service(o: {
		scope?: { all: boolean; ids: string[] };
		places?: boolean;
		use?: boolean;
		holds?: Record<string, unknown>[];
		locations?: Location[];
		split?: Array<Record<string, unknown>>;
	}) {
		const calls: Record<string, unknown[]> = {};
		const record =
			<T>(name: string, value: T) =>
			async (...args: unknown[]) => {
				calls[name] = args;
				return value;
			};
		const locations = o.locations ?? [MAIN, AGARTALA];
		const { writer } = writerOf(locations, o.split);
		const places = o.places === false ? null : purchasePlaces({ locations, scope: o.scope ?? {} });
		const stock = new StockService(
			{
				list: record('list', {
					items: [fact('var_1', { onHand: 3, held: 1 })],
					total: 1,
					counts: { low: 0, out: 0, held: 1, older180: 0 },
				}),
				totals: record('totals', { pieces: 3, metresTenths: 0, low: 0, out: 0, held: 1 }),
				soldSince: record('soldSince', new Map([['var_1', 2]])),
				items: async (ids: string[]) => new Map(ids.map((id) => [id, fact(id)])),
				openLayers: async () => layers,
				layersOf: async () => layers,
				ledger: async () => ({ items: [], total: 0 }),
				valuationAsOf: record('valuationAsOf', [{ valueINR: 1200.5 }, { valueINR: 99.5 }]),
			} as never,
			{
				open: record('holds', { items: [], total: 0, counts: { waiting_for_supplier: 2 } }),
				openForVariant: record('openForVariant', o.holds ?? []),
			} as never,
			{} as never,
			{} as never,
			{} as never,
			writer,
			{
				today: () => '2026-12-07',
				thumbnails: async () => new Map(),
				names: async () => new Map(),
				settings: async () => ({ heldReminderDays: 21 }),
			} as never,
			null,
			places,
			o.use === false ? null : ({ stockValuePaise: record('value', 30_000) } as never),
		);
		return { stock, calls };
	}

	it('shows a location the reader works at with its own figures and cost', async () => {
		const { stock, calls } = service({});
		const page = await stock.list({ filter: 'all', page: 1, pageSize: 15, locationId: 'loc_aga' }, owner);
		expect(page.scope).toEqual({ locationId: 'loc_aga', inReach: true, seesCost: true });
		expect(calls['list']?.[0]).toMatchObject({ at: { locationId: 'loc_aga', orUnplaced: false } });
		expect(calls['list']?.[0]).not.toHaveProperty('locationId');
		expect(calls['totals']).toEqual([{ locationId: 'loc_aga', orUnplaced: false }]);
		expect(calls['soldSince']?.[2]).toBe('loc_aga');
		expect(calls['holds']?.[0]).toMatchObject({ at: { locationId: 'loc_aga' } });
		expect(calls['value']).toEqual(['loc_aga', false]);
		// Only Agartala's layer: 3 pieces at ₹100.
		expect(page.items[0]).toMatchObject({ onHand: 3, held: 1, valueAtCostINR: 300 });
		expect(page.tiles).toMatchObject({ valueAtCostINR: 300, heldWaitingForSupplier: 2, outSoldLast30Days: 0 });
	});

	it('counts an item sold out where it sold, from that location’s share', async () => {
		const { stock } = service({});
		// var_1 sold at the main warehouse... which still holds 5: not out. At Agartala 3 − 1 held: not out either.
		expect(
			(await stock.list({ filter: 'all', page: 1, pageSize: 15, locationId: 'loc_main' }, owner)).tiles,
		).toMatchObject({ outSoldLast30Days: 0 });
		// A store that sold its last piece of it.
		const { stock: store } = service({
			locations: [MAIN, AGARTALA, { ...AGARTALA, id: 'loc_x', name: 'X', shortCode: 'XX' }],
			split: [...split, { variantId: 'var_1', locationId: 'loc_x', onHand: 0, held: 0, reserved: 0 }],
		});
		expect(
			(await store.list({ filter: 'all', page: 1, pageSize: 15, locationId: 'loc_x' }, owner)).tiles,
		).toMatchObject({ outSoldLast30Days: 1 });
	});

	it('shows a location outside the reader’s reach view only: quantities, no cost', async () => {
		const { stock, calls } = service({ scope: { all: false, ids: ['loc_aga'] } });
		const page = await stock.list({ filter: 'all', page: 1, pageSize: 15, locationId: 'loc_main' }, manager);
		expect(page.scope).toEqual({ locationId: 'loc_main', inReach: false, seesCost: false });
		expect(page.items[0]?.valueAtCostINR).toBeNull();
		expect(page.tiles.valueAtCostINR).toBeNull();
		expect(calls['value']).toBeUndefined();
	});

	it('on All locations shows cost only to someone who works at every location', async () => {
		const fenced = service({ scope: { all: false, ids: ['loc_aga'] } });
		expect((await fenced.stock.list({ filter: 'all', page: 1, pageSize: 15 }, manager)).scope).toEqual({
			locationId: null,
			inReach: true,
			seesCost: false,
		});
		const all = service({});
		const page = await all.stock.list({ filter: 'all', page: 1, pageSize: 15 }, owner);
		expect(page.scope).toEqual({ locationId: null, inReach: true, seesCost: true });
		expect(page.tiles.valueAtCostINR).toBe(1300);
		expect(all.calls['totals']).toEqual([]);
		expect(all.calls['soldSince']).toHaveLength(2);
		// Valued on every layer of the item, wherever it is.
		expect(page.items[0]?.valueAtCostINR).not.toBeNull();
		// Without the locations kept, the company's figures.
		expect(
			(await service({ places: false }).stock.list({ filter: 'all', page: 1, pageSize: 15 }, owner)).scope,
		).toEqual({ locationId: null, inReach: true, seesCost: true });
		// A location's value needs its cost layers read.
		const blind = service({ use: false });
		expect(
			(await blind.stock.list({ filter: 'all', page: 1, pageSize: 15, locationId: 'loc_aga' }, owner)).tiles
				.valueAtCostINR,
		).toBeNull();
	});

	it('lists the held pieces at one location, view only out of reach (part 7, §8 8.2)', async () => {
		const { stock, calls } = service({ scope: { all: false, ids: ['loc_aga'] } });
		const here = await stock.heldList({ page: 1, pageSize: 15, locationId: 'loc_aga' } as never, manager);
		expect(calls['holds']?.[0]).toMatchObject({ at: { locationId: 'loc_aga' } });
		expect(here.scope).toEqual({ locationId: 'loc_aga', inReach: true });
		const there = await stock.heldList({ page: 1, pageSize: 15, locationId: 'loc_main' } as never, manager);
		expect(there.scope).toEqual({ locationId: 'loc_main', inReach: false });
		// Every location: no location named, and the reader's reach as it is.
		const all = await service({}).stock.heldList({ page: 1, pageSize: 15 } as never, owner);
		expect(all.scope).toEqual({ locationId: null, inReach: true });
	});

	it('shows one item’s cost layers only at the reader’s own locations', async () => {
		const own = await service({}).stock.detail('var_1', { page: 1, pageSize: 20 }, owner);
		expect(own.layers?.map((row) => row.id)).toEqual(['lay_aga', 'lay_main', 'lay_old']);
		expect(own.row.valueAtCostINR).not.toBeNull();
		const fenced = await service({ scope: { all: false, ids: ['loc_aga'] } }).stock.detail(
			'var_1',
			{ page: 1, pageSize: 20 },
			manager,
		);
		expect(fenced.layers?.map((row) => row.id)).toEqual(['lay_aga']);
		expect([fenced.row.valueAtCostINR, fenced.costBreakdown]).toEqual([null, null]);
		// Layers placed before locations are the default location's.
		const home = await service({ scope: { all: false, ids: ['loc_main'] } }).stock.detail(
			'var_1',
			{ page: 1, pageSize: 20 },
			manager,
		);
		expect(home.layers?.map((row) => row.id)).toEqual(['lay_main', 'lay_old']);
	});

	it('lists the holds at one location, and the stock screens’ locations', async () => {
		const { stock, calls } = service({});
		await stock.holdsOf('var_1', 'loc_aga');
		expect(calls['openForVariant']).toEqual(['var_1', { locationId: 'loc_aga', orUnplaced: false }]);
		await stock.holdsOf('var_1');
		expect(calls['openForVariant']).toEqual(['var_1']);
		expect((await stock.placesForStock(owner)).map((place) => place.id)).toEqual(['loc_main', 'loc_aga']);
		expect(await service({ places: false }).stock.placesForStock(owner)).toEqual([]);
	});
});

describe('a change happens where its pieces are (§2)', () => {
	const owner = { userId: 'adm_1', permissions: ['stock.approve', 'stock.hold', 'stock.cost'] } as never;
	const hold = (locationId?: string) => ({
		id: 'hold_1',
		variantId: 'var_1',
		productId: 'prd_var_1',
		quantity: 1,
		reason: 'photoshoot',
		note: '',
		since: '2026-12-01T00:00:00.000Z',
		byId: null,
		status: 'open',
		closedAt: null,
		closedBy: null,
		entryId: null,
		...(locationId ? { locationId } : {}),
	});
	const write = (over: Record<string, unknown> = {}) =>
		({
			variantId: 'var_1',
			action: 'release',
			quantity: 1,
			reasonCode: null,
			holdReason: null,
			holdId: 'hold_1',
			note: '',
			photoAssetIds: [],
			requestKey: 'release-key-01',
			locationId: null,
			...over,
		}) as never;

	function service(found: Record<string, unknown> | null, places = true) {
		const { writer } = writerOf();
		return new StockService(
			{ items: async (ids: string[]) => new Map(ids.map((id) => [id, fact(id)])) } as never,
			{ findById: async () => found } as never,
			{} as never,
			{} as never,
			{} as never,
			writer,
			{} as never,
			null,
			places ? purchasePlaces({ locations: [MAIN, AGARTALA] }) : null,
		);
	}

	it('releases held pieces where the hold is, judged on that location’s stock', async () => {
		// One held at Agartala: releasing it there is fine; the main warehouse holds none.
		const there = await service(hold('loc_aga')).preview(write(), owner);
		expect([there.refusal, there.onHandAfter, there.heldAfter]).toEqual([null, 3, 0]);
		// A hold made before locations is the default location's: judged on the main warehouse's 5.
		expect((await service(hold()).preview(write(), owner)).onHandAfter).toBe(5);
		// A removal judged on Agartala's 3 pieces (one held): 3 can't come out of 2 free.
		const removal = await service(null).preview(
			write({
				action: 'remove',
				holdId: null,
				quantity: 3,
				reasonCode: 'damage',
				note: 'Torn.',
				locationId: 'loc_aga',
			}),
			owner,
		);
		expect(removal.refusal).not.toBeNull();
		// Without the locations kept, the item's own figures.
		const bare = await service(null, false).preview(
			write({ action: 'hold', holdId: null, holdReason: 'photoshoot', quantity: 8 }),
			owner,
		);
		expect([bare.refusal, bare.onHandAfter, bare.heldAfter]).toEqual([null, 8, 8]);
	});
});

describe('the stock controllers (§2–3)', () => {
	const principal = { userId: 'adm_2', permissions: ['stock.index'] } as never;

	it('answers the stock screens’ locations and one location’s holds', async () => {
		const stock = {
			placesForStock: vi.fn(async () => [{ id: 'loc_aga' }]),
			holdsOf: vi.fn(async () => []),
		};
		const controller = new StockController(stock as never, {} as never, {} as never);
		expect(await controller.stockPlaces(principal)).toEqual([{ id: 'loc_aga' }]);
		await controller.holdsOf('var_1', { locationId: 'loc_aga' });
		await controller.holdsOf('var_1', {});
		expect(stock.holdsOf.mock.calls).toEqual([
			['var_1', 'loc_aga'],
			['var_1', null],
		]);
	});

	it('starts a count at one of the starter’s locations; every location only for someone who works everywhere', async () => {
		const counts = { start: vi.fn(async () => ({ id: 'sc_1' })) };
		const body = (locationId: string | null) =>
			({
				scope: { kind: 'all', categoryIds: [], variantIds: [] },
				locationId,
				blind: true,
				counterIds: [],
				label: '',
			}) as never;
		const fenced = purchasePlaces({ locations: [MAIN, AGARTALA], scope: { all: false, ids: ['loc_aga'] } });
		const controller = new StockCountsController(counts as never, fenced);
		expect(await controller.start(body('loc_aga'), principal)).toEqual({ id: 'sc_1' });
		await expect(controller.start(body('loc_main'), principal)).rejects.toMatchObject({
			response: { message: 'location_out_of_reach' },
		});
		await expect(controller.start(body(null), principal)).rejects.toMatchObject({
			response: { message: 'location_required' },
		});
		const everywhere = new StockCountsController(counts as never, purchasePlaces({ locations: [MAIN, AGARTALA] }));
		await everywhere.start(body(null), principal);
		expect(counts.start).toHaveBeenCalledTimes(2);
	});
});

describe('stock moves and the website (§2, decision 4 Option A)', () => {
	const move = (locationId?: string | null, over: Record<string, unknown> = {}) =>
		({
			variantId: 'var_1',
			productId: 'prd_1',
			quantityDelta: 2,
			heldDelta: 0,
			source: 'purchase_invoice',
			reasonCode: null,
			note: null,
			referenceType: null,
			referenceId: null,
			referenceNumber: null,
			actorUserId: null,
			approverUserId: null,
			at: '2026-12-07T10:00:00.000Z',
			...(locationId === undefined ? {} : { locationId }),
			...over,
		}) as never;

	it('marks moves at a location that doesn’t ship online, and places unsplit stock before the first named move', async () => {
		const calls: Record<string, unknown>[] = [];
		const order: string[] = [];
		const inner = {
			move: async (input: Record<string, unknown>) => {
				order.push('move');
				calls.push(input);
				return { ledgerId: 'led', onHandAfter: 1, heldAfter: 0 };
			},
			placeUnlocatedStock: async () => (order.push('place'), { variants: 0, ledgerRows: 0, layers: 0 }),
			recountOffWebsite: vi.fn(async () => ({ variants: 1, productIds: ['prd_1'] })),
		};
		const mover = new LocationStockMovement(inner as never, { list: async () => [MAIN, AGARTALA] } as never);
		await mover.move(move('loc_aga'));
		await mover.move(move('loc_main'));
		await mover.move(move());
		await mover.move(move('loc_gone'));
		expect(order).toEqual(['place', 'move', 'move', 'move', 'move']);
		expect(calls.map((c) => [c['locationId'], c['offWebsite']])).toEqual([
			['loc_aga', true],
			['loc_main', undefined],
			['loc_main', undefined],
			['loc_gone', undefined],
		]);
		expect(await mover.recountOffWebsite(['loc_aga'])).toEqual({ variants: 1, productIds: ['prd_1'] });
		// With no warehouse at all the move stays unplaced and counts for the website.
		const bare = new LocationStockMovement(inner as never, { list: async () => [] } as never);
		await bare.move(move());
		expect(calls.at(-1)).toMatchObject({ locationId: null });
		expect(calls.at(-1)).not.toHaveProperty('offWebsite');
	});

	it('never starts Back in stock for pieces freed off the website', async () => {
		const inner = {
			move: vi.fn(async () => ({ ledgerId: 'led', onHandAfter: 2, heldAfter: 0 })),
			recountOffWebsite: vi.fn(async () => ({ variants: 0, productIds: [] })),
		};
		const products = { findById: vi.fn(), save: vi.fn() };
		const back = new BackInStockMovement(inner as never, products as never, { listForProduct: vi.fn() } as never);
		await back.move(move('loc_aga', { offWebsite: true }));
		expect(products.findById).not.toHaveBeenCalled();
		expect(inner.move).toHaveBeenCalledOnce();
		expect(await back.recountOffWebsite([])).toEqual({ variants: 0, productIds: [] });
	});
});

class MemoryLocations implements LocationRepository {
	rows = new Map<string, Location>();
	users = new Map<string, AdminUserLocations>();
	async list() {
		return [...this.rows.values()];
	}
	async get(id: string) {
		return this.rows.get(id) ?? null;
	}
	async save(l: Location) {
		this.rows.set(l.id, l);
	}
	async adminUserLocations(id: string) {
		return this.users.get(id) ?? null;
	}
	async saveAdminUserLocations(v: AdminUserLocations) {
		this.users.set(v.userId, v);
	}
	async allAdminUserLocations() {
		return [...this.users.values()];
	}
	async saveAdminUserPlaces(userId: string, places: Partial<AdminUserLocations>, options: { resetChip: boolean }) {
		const current = (await this.adminUserLocations(userId)) ?? ({ userId } as AdminUserLocations);
		await this.saveAdminUserLocations({
			...current,
			...places,
			...(options.resetChip ? { currentLocationId: null } : {}),
		} as AdminUserLocations);
	}
	async setChip(userId: string, currentLocationId: string | null) {
		const current = (await this.adminUserLocations(userId)) ?? ({ userId } as AdminUserLocations);
		await this.saveAdminUserLocations({ ...current, currentLocationId } as AdminUserLocations);
	}
}

describe('locations: the header switch and the website’s stock (§2–3)', () => {
	const roles = { findByKey: async () => null } as never;
	const assignments = { findActive: async () => null } as never;
	const company = {
		getRegistration: async (id: string) => ({ id, stateCode: '16' }),
		findRegistrationByGstin: async () => null,
	} as never;
	const shop = { get: async () => null } as never;
	const writeOf = (l: Location, over: Partial<LocationWrite> = {}): LocationWrite =>
		({ ...l, expectedUpdatedAt: null, ...over }) as LocationWrite;

	function setup(o: { split?: boolean; productIds?: string[]; outboxFails?: boolean; extras?: boolean } = {}) {
		const repo = new MemoryLocations();
		for (const l of [MAIN, AGARTALA, CLOSED]) repo.rows.set(l.id, l);
		const recount = vi.fn(async (_ids: readonly string[]) => ({
			variants: 1,
			productIds: o.productIds ?? ['prd_1'],
		}));
		const request = vi.fn(async () => {
			if (o.outboxFails) throw new Error('outbox down');
		});
		const refresh = vi.fn(async () => 1);
		const service = new LocationsService(
			repo,
			shop,
			company,
			roles,
			assignments,
			null,
			null,
			null,
			null,
			null,
			null,
			o.split === false ? null : ({ recountOffWebsite: recount } as never),
			o.extras === false ? null : ({ request } as never),
			o.extras === false ? null : ({ refreshContaining: refresh } as never),
		);
		return { repo, service, recount, request, refresh };
	}

	it('lists every active location: the reader’s to pick, the rest greyed', async () => {
		const { repo, service } = setup();
		await repo.saveAdminUserLocations({
			userId: 'adm_2',
			worksAt: ['loc_aga'],
			homeLocationId: 'loc_aga',
			currentLocationId: null,
			maySwitch: true,
			maySeeAll: false,
			updatedAt: '2026-12-07T00:00:00.000Z',
		} as AdminUserLocations);
		const chip = await service.chip({ userId: 'adm_2' });
		expect(chip.choices.map((c) => c.id)).toEqual(['loc_aga']);
		expect(chip.elsewhere).toEqual([{ id: 'loc_main', name: 'Main warehouse', shortCode: 'MAIN' }]);
	});

	it('works the website’s stock out again when a location starts or stops counting there', async () => {
		const on = setup();
		await on.service.update('loc_aga', writeOf(AGARTALA, { shipsOnline: true }), 'adm_1');
		expect(on.recount).toHaveBeenCalledWith(['loc_closed']);
		expect(on.request).toHaveBeenCalledWith(['prd_1'], expect.any(Date));
		expect(on.refresh).toHaveBeenCalledWith(['prd_1']);
		// A change that keeps it the same way (a phone number) works nothing out.
		await on.service.update('loc_aga', writeOf(AGARTALA, { shipsOnline: true, phone: '0381 222' }), null);
		expect(on.recount).toHaveBeenCalledOnce();
		// Switching the main warehouse off takes its stock off the website.
		await on.service.setActive('loc_main', false, null);
		expect(on.recount).toHaveBeenLastCalledWith(['loc_main', 'loc_closed']);

		const quiet = setup({ productIds: [] });
		await quiet.service.setActive('loc_main', false, null);
		expect(quiet.request).not.toHaveBeenCalled();
		const failing = setup({ outboxFails: true });
		await expect(failing.service.setActive('loc_main', false, null)).resolves.toMatchObject({ active: false });
		expect(failing.refresh).toHaveBeenCalled();
		const plain = setup({ extras: false });
		await expect(plain.service.setActive('loc_main', false, null)).resolves.toMatchObject({ active: false });
		const unsplit = setup({ split: false });
		await expect(unsplit.service.setActive('loc_main', false, null)).resolves.toMatchObject({ active: false });
	});
});
