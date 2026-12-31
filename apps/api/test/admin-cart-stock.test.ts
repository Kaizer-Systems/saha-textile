import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

/** The shop's own line pricing is tested in core-domain; here each product's priced row is set by the test. */
const rows = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock('@saha-textile/core-domain', async (original) => ({
	...(await original<typeof import('@saha-textile/core-domain')>()),
	priceCartLine: (page: { id?: string }) => {
		const line = rows.get(page.id ?? '');
		return line ? { ok: true, line } : { ok: false, reason: 'unknown_variant' };
	},
}));

import { AdminCartService } from '../src/admin-orders/admin-cart.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Part 7 (locations brief §8 and §8b, approved 7 and 11 Dec 2026): a counter's cards and lines count the store's own
 * free stock, with every other location's and what is on its way beside it; an online order's count the website's
 * stock, the stock at locations that don't ship online, and the location it would ship from; "Stock in every
 * location" lists each location's free, held and in-order pieces.
 */

const place = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	name: `${id} name`,
	active: true,
	warehouse: true,
	store: false,
	shipsOnline: true,
	stateCode: '19',
	createdAt: '2026-01-01',
	...over,
});
/** Barasat ships online (the default, made first), Madhyamgram is a store that doesn't, Agartala is in Tripura. */
const PLACES = [
	place('loc_bar', { name: 'Barasat warehouse' }),
	place('loc_mad', { name: 'Madhyamgram store', store: true, shipsOnline: false, createdAt: '2026-02-01' }),
	place('loc_aga', { name: 'Agartala store', store: true, stateCode: '16', createdAt: '2026-03-01' }),
	place('loc_old', { active: false }),
	place('loc_office', { warehouse: false }),
];
const stock = (variantId: string, locationId: string, onHand: number, held = 0, reserved = 0) => ({
	variantId,
	locationId,
	onHand,
	held,
	reserved,
});
const variant = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	sku: `SKU-${id}`,
	isBaseVariant: true,
	stock: { quantity: 10, held: 0, reserved: 0, offWebsite: 0, lowStockThreshold: null },
	...over,
});
const row = (over: Record<string, unknown> = {}) => ({
	sku: 'SAR-1',
	variationId: 'v_1',
	variantLabel: null,
	galleryIndex: null,
	basePriceINR: 1000,
	unitPriceINR: 1000,
	mrpINR: null,
	available: 9,
	buyable: true,
	soldBy: 'piece',
	shortestCutTenths: null,
	options: [],
	measurements: [],
	children: [],
	...over,
});
const page = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	bundle: null,
	freeWith: null,
	soldBy: 'piece',
	gallery: [],
	optionGroups: [],
	variants: [],
	measurements: null,
	...over,
});

interface Setup {
	split?: ReturnType<typeof stock>[] | null;
	places?: unknown[] | null;
	coming?: Record<string, number> | null;
	variants?: Record<string, unknown[]> | null;
	scope?: { all: boolean; ids: string[]; current: string | null } | null;
	reads?: Record<string, { title: string; page: unknown } | null>;
	products?: unknown[];
	facts?: (items: Array<{ productId: string }>) => unknown[];
	found?: unknown;
	items?: Map<string, { optionsLabel: string }> | null;
	/** Pieces still to come from suppliers per variant; left out, no purchase orders to read. */
	toCome?: Map<string, number>;
}

function setup(options: Setup = {}) {
	const reads: Array<[string, string]> = [];
	const catalog = {
		cartRead: async (id: string, where: string) => (reads.push([id, where]), options.reads?.[id] ?? null),
		soldRead: async (id: string) => (reads.push([id, 'sold']), options.reads?.[id] ?? null),
		cardsForIds: async () => [],
	};
	const zones = {
		factsFor: vi.fn(async (items: Array<{ productId: string; variantId: string | null }>) =>
			options.facts
				? options.facts(items)
				: items.map((item) => ({
						facts: { productId: item.productId, regularSellingINR: 1000, currentSaleINR: null },
						product: { lowStockThreshold: null },
						variant: variant(item.variantId ?? `v_${item.productId}`),
					})),
		),
		price: () => ({ price: { kind: 'priced', unitPriceINR: 800, addOns: null } }),
	};
	const currency = { convert: async () => ({ currency: 'INR', rateFromINR: 1, markupPercent: 0, amount: 0 }) };
	const items = options.products ?? [];
	const products = {
		list: vi.fn(async () => ({ items, total: items.length })),
		findById: vi.fn(async () => options.found ?? null),
	};
	const locationStock = vi.fn(async () => options.split ?? []);
	const onTheWayTo = vi.fn(async () => options.coming ?? {});
	const listForProduct = vi.fn(async (id: string) => options.variants?.[id] ?? []);
	const scope = vi.fn(async () => options.scope);
	const stillToCome = vi.fn(async () => options.toCome ?? new Map<string, number>());
	const service = new AdminCartService(
		catalog as never,
		zones as never,
		currency as never,
		{ findById: async () => null } as never,
		{ findById: async () => null } as never,
		products as never,
		(options.split === null ? null : { locationStock }) as never,
		(options.places === null ? null : { list: async () => options.places ?? PLACES }) as never,
		(options.coming === null ? null : { onTheWayTo }) as never,
		(options.variants === null ? null : { listForProduct }) as never,
		(options.items === null ? null : { items: async () => options.items ?? new Map() }) as never,
		(options.scope === null ? null : { scope }) as never,
		(options.toCome ? { stillToCome } : null) as never,
	);
	return { service, reads, locationStock, onTheWayTo, listForProduct, scope, zones, stillToCome };
}

const item = (id: string, over: Record<string, unknown> = {}, level: number | null = null) => ({
	product: { lowStockThreshold: level },
	variant: variant(id, over) as never,
});

describe('what a card counts (§8)', () => {
	it('counts nothing without items or without stock by location', async () => {
		expect((await setup().service.counts([], 'loc_mad')).size).toBe(0);
		expect((await setup({ split: null }).service.counts([item('v_1')], null)).size).toBe(0);
	});

	it('at a counter: the store’s own free stock, every other location’s beside it, what is on its way, low at its level', async () => {
		const { service, onTheWayTo } = setup({
			split: [
				stock('v_1', 'loc_mad', 3, 1, 0),
				stock('v_1', 'loc_bar', 10, 2, 3),
				stock('v_1', 'loc_aga', 1, 0, 2),
				stock('v_1', 'loc_old', 50),
				stock('v_2', 'loc_bar', 4),
			],
			coming: { v_1: 2 },
		});
		const counted = await service.counts([item('v_1', {}, 2), item('v_2')], 'loc_mad');
		expect(onTheWayTo).toHaveBeenCalledWith('loc_mad', ['v_1', 'v_2']);
		// Free here 3 − 1 = 2, at its product's level of 2: low. Barasat 10 − 2 − 3 = 5; Agartala less than none counts 0.
		expect(counted.get('v_1')).toEqual({ stock: 2, low: true, elsewhere: 5, onTheWay: 2, shipsFrom: null });
		expect(counted.get('v_2')).toEqual({ stock: 0, low: false, elsewhere: 4, onTheWay: 0, shipsFrom: null });
		// Without the transfers' store, nothing is on its way.
		const alone = await setup({ split: [stock('v_1', 'loc_mad', 9)], coming: null }).service.counts(
			[item('v_1', { stock: { quantity: 0, lowStockThreshold: 3 } })],
			'loc_mad',
		);
		expect(alone.get('v_1')).toEqual({ stock: 9, low: false, elsewhere: 0, onTheWay: 0, shipsFrom: null });
	});

	it('online: the website’s stock, the stock off the website beside it, and the shipping location (the default first)', async () => {
		const { service, onTheWayTo } = setup({
			split: [
				stock('v_1', 'loc_bar', 2),
				stock('v_1', 'loc_aga', 6),
				stock('v_1', 'loc_mad', 4, 1),
				stock('v_2', 'loc_aga', 6),
				stock('v_2', 'loc_bar', 0),
			],
		});
		const counted = await service.counts(
			[
				item('v_1', { stock: { quantity: 8, held: 0, reserved: 0, offWebsite: 0, lowStockThreshold: null } }),
				item('v_2', { stock: { quantity: 2, held: 0, reserved: 0, offWebsite: 0, lowStockThreshold: null } }),
				item('v_3', { stock: { quantity: 1, held: 1, reserved: 0, offWebsite: 0, lowStockThreshold: null } }),
			],
			null,
		);
		expect(onTheWayTo).not.toHaveBeenCalled();
		// Barasat is the default location: it ships first while it holds any free piece.
		expect(counted.get('v_1')).toEqual({
			stock: 8,
			low: false,
			elsewhere: 3,
			onTheWay: 0,
			shipsFrom: 'Barasat warehouse',
		});
		// Nothing free at Barasat: the location with the most; the shop's own level of 2 makes 2 low.
		expect(counted.get('v_2')).toMatchObject({ stock: 2, low: true, shipsFrom: 'Agartala store' });
		// Nothing to sell online: no shipping location, and nothing low.
		expect(counted.get('v_3')).toEqual({ stock: 0, low: false, elsewhere: 0, onTheWay: 0, shipsFrom: null });
		// Free at a shipping location the website doesn't count yet: still no name when the website has none.
		const sorted = await setup({
			places: [place('loc_b', { name: 'B', createdAt: '2026-02-01' }), place('loc_c', { name: 'C' })],
			split: [stock('v_1', 'loc_b', 5), stock('v_1', 'loc_c', 1)],
		}).service.counts([item('v_1')], null);
		expect(sorted.get('v_1')?.shipsFrom).toBe('C');
		// Nothing free at the default location: the shipping location with the most free goes first.
		const most = await setup({
			places: [
				place('loc_home', { name: 'Home' }),
				place('loc_x', { name: 'X', createdAt: '2026-04-01' }),
				place('loc_y', { name: 'Y', createdAt: '2026-05-01' }),
			],
			split: [stock('v_1', 'loc_x', 1), stock('v_1', 'loc_y', 5)],
		}).service.counts([item('v_1')], null);
		expect(most.get('v_1')?.shipsFrom).toBe('Y');
		expect((await setup({ places: null }).service.counts([item('v_1')], null)).get('v_1')).toMatchObject({
			elsewhere: 0,
			shipsFrom: null,
		});
	});
});

describe('a counter’s store must be in reach (§8)', () => {
	it('refuses a location that holds no stock or that the reader doesn’t work at', async () => {
		const query = (at: string) => ({ at, currency: 'INR', page: 1, pageSize: 24 }) as never;
		const staff = setup({ scope: { all: false, ids: ['loc_mad'], current: 'loc_mad' } });
		await expect(staff.service.cards(query('loc_office'))).rejects.toBeInstanceOf(BadRequestException);
		await expect(staff.service.cards(query('loc_old'))).rejects.toBeInstanceOf(BadRequestException);
		await expect(staff.service.cards(query('loc_bar'))).rejects.toBeInstanceOf(ForbiddenException);
		await expect(staff.service.cards(query('loc_mad'))).resolves.toEqual({ items: [], total: 0 });
		// Without the locations' store nothing is a location; without reach, every location is open.
		await expect(setup({ places: null }).service.cards(query('loc_mad'))).rejects.toBeInstanceOf(
			BadRequestException,
		);
		await expect(setup({ scope: null }).service.cards(query('loc_bar'))).resolves.toBeTruthy();
		await expect(
			setup({ scope: { all: true, ids: [], current: null } }).service.cards(query('loc_aga')),
		).resolves.toBeTruthy();
	});
});

describe('the cards, counted (§8)', () => {
	const products = [
		{ id: 'p_one', type: 'simple', title: { en: 'Maroon' }, categoryIds: [], soldBy: 'piece' },
		{ id: 'p_many', type: 'variable', title: { en: 'Kantha' }, categoryIds: [], soldBy: 'piece' },
		{ id: 'p_set', type: 'bundle', title: { en: 'Set' }, categoryIds: [], soldBy: 'piece' },
	];
	const facts = (items: Array<{ productId: string }>) =>
		items.map((entry) => ({
			facts: { productId: entry.productId, regularSellingINR: 1000, currentSaleINR: null },
			product: { lowStockThreshold: null },
			variant: variant(`v_${entry.productId}`, { isBaseVariant: entry.productId !== 'p_many' }),
		}));

	it('at a counter, counts each single product at the store and reads a set everywhere', async () => {
		const { service, reads } = setup({
			products,
			facts,
			split: [stock('v_p_one', 'loc_mad', 1), stock('v_p_one', 'loc_bar', 36)],
			coming: { v_p_one: 2 },
			reads: {
				p_set: {
					title: 'Set',
					page: page('p_set', { bundle: { heading: 'Set', priceINR: 3000, stock: { setsPossible: 1 } } }),
				},
			},
		});
		const { items } = await service.cards({ at: 'loc_mad', currency: 'INR', page: 1, pageSize: 24 } as never);
		expect(reads).toEqual([['p_set', 'everywhere']]);
		expect(
			items.map((card) => [card.productId, card.stock, card.variantId, card.low, card.elsewhere, card.onTheWay]),
		).toEqual([
			['p_one', 1, 'v_p_one', true, 36, 2],
			['p_many', 10, null, false, 0, 0],
			['p_set', 1, null, false, 0, 0],
		]);
	});

	it('online, counts the website’s stock and names where a piece ships from', async () => {
		const { service, reads } = setup({
			products: products.slice(0, 1),
			facts,
			split: [stock('v_p_one', 'loc_aga', 3)],
		});
		const { items } = await service.cards({ currency: 'INR', page: 1, pageSize: 24 } as never);
		expect(reads).toEqual([]);
		expect(items[0]).toMatchObject({ stock: 10, shipsFrom: 'Agartala store', variantId: 'v_p_one' });
		// Without stock by location: the website's own count, as before part 7.
		const plain = await setup({ products: products.slice(0, 1), facts, split: null }).service.cards({
			currency: 'INR',
			page: 1,
			pageSize: 24,
		} as never);
		expect(plain.items[0]).toMatchObject({ stock: 10, low: false, elsewhere: 0, onTheWay: 0, shipsFrom: null });
	});

	it('counts each variant at the counter’s store in the variant picker', async () => {
		const { service, reads } = setup({
			reads: {
				p_many: {
					title: 'Kantha',
					page: page('p_many', {
						variants: [
							{
								id: 'v_red',
								sku: 'K-R',
								buyable: true,
								selections: {},
								galleryIndex: null,
								quantity: 4,
								sellingINR: 900,
							},
						],
					}),
				},
			},
			split: [stock('v_red', 'loc_mad', 2)],
		});
		const choices = await service.variantChoices('p_many', { at: 'loc_mad', currency: 'INR' } as never);
		expect(reads).toEqual([['p_many', 'everywhere']]);
		expect(choices.items[0]).toMatchObject({ variationId: 'v_red', stock: 2 });
	});
});

describe('a counter sale’s lines, at the store (§8)', () => {
	const write = (productId: string, quantity = 1) => ({
		buyer: null,
		currency: 'INR',
		lines: [{ productId, variationId: null, quantity, addons: [] }],
	});

	it('takes only what the store holds free, a set by its whole pieces, made to order without a limit', async () => {
		rows.set('p_one', row({ variationId: 'v_1', available: 9 }));
		rows.set('p_base', row({ variationId: null, available: 9 }));
		rows.set('p_made', row({ available: null }));
		rows.set(
			'p_set',
			row({
				variationId: null,
				available: 3,
				children: [
					{ productId: 'p_piece', variantId: 'v_piece', quantity: 2, role: 'piece' },
					{ productId: 'p_free', variantId: null, quantity: 1, role: 'free' },
				],
			}),
		);
		const { service, reads, locationStock, listForProduct } = setup({
			reads: Object.fromEntries(
				['p_one', 'p_base', 'p_made', 'p_set'].map((id) => [
					id,
					{
						title: id,
						page: page(
							id,
							id === 'p_set' ? { bundle: { heading: 'Set', priceINR: 3000, levels: [] } } : {},
						),
					},
				]),
			),
			split: [
				stock('v_1', 'loc_mad', 4, 1),
				stock('v_base', 'loc_mad', 2),
				stock('v_piece', 'loc_mad', 5),
				stock('v_free_any', 'loc_mad', 7),
				stock('v_1', 'loc_bar', 30),
			],
			variants: {
				p_base: [
					{ id: 'v_base_off', isBaseVariant: false },
					{ id: 'v_base', isBaseVariant: true },
				],
				p_free: [{ id: 'v_free_any', isBaseVariant: false }],
			},
		});
		const one = await service.price(write('p_one', 5), new Date(), 'loc_mad');
		expect(reads.at(-1)).toEqual(['p_one', 'everywhere']);
		// Free at Madhyamgram 4 − 1 = 3: five is more than it holds.
		expect(one.lines[0]?.problem).toBe('limited');
		expect((await service.price(write('p_base', 2), new Date(), 'loc_mad')).lines[0]?.problem).toBeNull();
		expect(listForProduct).toHaveBeenCalledWith('p_base', 'admin');
		expect((await service.price(write('p_made', 50), new Date(), 'loc_mad')).lines[0]?.problem).toBeNull();
		// A set: 5 pieces of 2 make 2 sets; its free item (no base variant: the first) 7.
		expect((await service.price(write('p_set', 3), new Date(), 'loc_mad')).lines[0]?.problem).toBe('limited');
		expect((await service.price(write('p_set', 2), new Date(), 'loc_mad')).lines[0]?.problem).toBeNull();
		expect(locationStock).toHaveBeenLastCalledWith(['v_piece', 'v_free_any'], undefined);
		// Online the website's count stands; a line the shop can't price is left alone at the counter.
		expect((await service.price(write('p_one', 5))).lines[0]?.problem).toBeNull();
		expect(reads.at(-1)).toEqual(['p_one', 'website']);
		expect((await service.price(write('p_gone'), new Date(), 'loc_mad')).lines[0]?.problem).toBe('unavailable');
	});

	it('narrows each line of a mixed sale, a line it can’t price left alone, a set without pieces to none', async () => {
		rows.set('p_one', row({ variationId: 'v_1', available: 9 }));
		rows.set('p_empty_set', row({ variationId: null, available: 4, children: [] }));
		const { service } = setup({
			reads: {
				p_one: { title: 'One', page: page('p_one') },
				p_empty_set: {
					title: 'Set',
					page: page('p_empty_set', { bundle: { heading: 'Set', priceINR: 3000, levels: [] } }),
				},
			},
			split: [stock('v_1', 'loc_mad', 2)],
		});
		const view = await service.price(
			{
				buyer: null,
				currency: 'INR',
				lines: ['p_gone', 'p_one', 'p_empty_set'].map((productId) => ({
					productId,
					variationId: null,
					quantity: 1,
					addons: [],
				})),
			},
			new Date(),
			'loc_mad',
		);
		expect(view.lines.map((line) => line.problem)).toEqual(['unavailable', null, 'out_of_stock']);
	});

	it('says an item none of whose pieces is free anywhere is out of stock, with its price; one off sale isn’t for sale', async () => {
		rows.set('p_last', row({ variationId: 'v_1', available: 0, buyable: false }));
		rows.set('p_off', row({ variationId: 'v_2', available: 3, buyable: false }));
		rows.set('p_made', row({ available: null, buyable: false }));
		const { service } = setup({
			reads: Object.fromEntries(['p_last', 'p_off', 'p_made'].map((id) => [id, { title: id, page: page(id) }])),
			split: [],
		});
		const lines = ['p_last', 'p_off', 'p_made'].map((productId) => ({
			productId,
			variationId: null,
			quantity: 1,
			addons: [],
		}));
		const at = async (store: string | null) =>
			(await service.price({ buyer: null, currency: 'INR', lines }, new Date(), store)).lines.map((line) => [
				line.problem,
				line.lineTotalINR,
			]);
		expect(await at('loc_mad')).toEqual([
			['out_of_stock', 1000],
			['unavailable', 0],
			['unavailable', 0],
		]);
		// An online order reads the website's stock, and says what it always did.
		expect(await at(null)).toEqual([
			['unavailable', 0],
			['unavailable', 0],
			['unavailable', 0],
		]);
	});

	it('reads the items of a paper leaf as sold ones, and says so only of one that is gone', async () => {
		rows.set('p_off', row({ variationId: 'v_1', available: 0, buyable: false }));
		const { service, reads } = setup({ reads: { p_off: { title: 'Baluchari', page: page('p_off') } }, split: [] });
		const lines = ['p_off', 'p_gone'].map((productId) => ({
			productId,
			variationId: null,
			quantity: 1,
			addons: [],
		}));
		const cart = { buyer: null, currency: 'INR', lines };
		const view = await service.price(cart, new Date(), 'loc_mad', true);
		expect(reads).toEqual([
			['p_off', 'sold'],
			['p_gone', 'sold'],
		]);
		expect(view.lines.map(({ problem }) => problem)).toEqual(['out_of_stock', 'unavailable']);
		// Any other sale at the counter reads what is on sale.
		await service.price(cart, new Date(), 'loc_mad');
		expect(reads.slice(2)).toEqual([
			['p_off', 'everywhere'],
			['p_gone', 'everywhere'],
		]);
	});

	it('counts nothing at a store it can’t read, and a product without variants as none there', async () => {
		rows.set('p_one', row({ variationId: 'v_1', available: 9 }));
		rows.set('p_none', row({ variationId: null, available: 9 }));
		const reads = {
			p_one: { title: 'One', page: page('p_one') },
			p_none: { title: 'None', page: page('p_none') },
		};
		// Without stock by location, the store's limit isn't read.
		expect(
			(await setup({ reads, split: null }).service.price(write('p_one', 5), new Date(), 'loc_mad')).lines[0]
				?.problem,
		).toBeNull();
		// No variant found (and no variants' store): nothing at the store.
		const blind = setup({ reads, variants: null });
		expect((await blind.service.price(write('p_none'), new Date(), 'loc_mad')).lines[0]?.problem).toBe(
			'out_of_stock',
		);
		expect(blind.locationStock).toHaveBeenCalledWith([], undefined);
		expect(
			(await setup({ reads, variants: { p_none: [] } }).service.price(write('p_none'), new Date(), 'loc_mad'))
				.lines[0]?.problem,
		).toBe('out_of_stock');
	});
});

describe('Stock in every location (§8, read-only)', () => {
	const product = { id: 'p_k', type: 'variable', title: { en: 'Kantha' }, soldBy: 'piece' };
	const split = [
		stock('v_red', 'loc_bar', 10, 2, 3),
		stock('v_red', 'loc_mad', 1, 2, 0),
		stock('v_blue', 'loc_aga', 4),
		stock('v_red', 'loc_old', 9),
	];
	const variants = {
		p_k: [
			{ id: 'v_base', sku: 'K', isBaseVariant: true },
			{ id: 'v_red', sku: 'K-R', isBaseVariant: false },
			{ id: 'v_blue', sku: 'K-B', isBaseVariant: false },
		],
	};

	it('lists each location that holds stock with its free, held and in-order pieces, the counter’s store first', async () => {
		const { service, scope } = setup({
			found: product,
			split,
			variants,
			items: new Map([['v_red', { optionsLabel: 'Red' }]]),
			scope: { all: false, ids: ['loc_mad', 'loc_bar'], current: 'loc_bar' },
		});
		const view = await service.cardStock('p_k', 'loc_mad', undefined);
		expect(scope).toHaveBeenCalled();
		expect(view).toEqual({
			productId: 'p_k',
			title: 'Kantha',
			soldBy: 'piece',
			at: 'loc_mad',
			requestFor: 'loc_mad',
			variants: [
				{ variantId: 'v_red', sku: 'K-R', label: 'Red' },
				{ variantId: 'v_blue', sku: 'K-B', label: '' },
			],
			locations: [
				{
					id: 'loc_mad',
					name: 'Madhyamgram store',
					store: true,
					shipsOnline: false,
					otherState: null,
					inReach: true,
				},
				{
					id: 'loc_aga',
					name: 'Agartala store',
					store: true,
					shipsOnline: true,
					otherState: 'Tripura',
					inReach: false,
				},
				{
					id: 'loc_bar',
					name: 'Barasat warehouse',
					store: false,
					shipsOnline: true,
					otherState: null,
					inReach: true,
				},
			],
			stock: [
				{ variantId: 'v_red', locationId: 'loc_bar', free: 5, held: 2, inOrders: 3 },
				{ variantId: 'v_red', locationId: 'loc_mad', free: -1, held: 2, inOrders: 0 },
				{ variantId: 'v_blue', locationId: 'loc_aga', free: 4, held: 0, inOrders: 0 },
			],
			onOrder: [],
		});
	});

	it('says what is still to come from suppliers for each variant (co-hover)', async () => {
		const { service, stillToCome } = setup({ found: product, split, variants, toCome: new Map([['v_red', 12]]) });
		const view = await service.cardStock('p_k', null, undefined);
		expect(stillToCome).toHaveBeenCalledWith(['v_red', 'v_blue']);
		expect(view.onOrder).toEqual([{ variantId: 'v_red', quantity: 12 }]);
	});

	it('asks for stock for a shipping location the reader works at: the main one first, then by name', async () => {
		const header = await setup({
			found: product,
			split,
			variants,
			scope: { all: false, ids: ['loc_mad', 'loc_bar'], current: 'loc_bar' },
		}).service.cardStock('p_k', null, undefined);
		expect([header.at, header.requestFor]).toEqual([null, 'loc_bar']);
		const away = await setup({
			found: product,
			split,
			variants,
			places: [
				...PLACES.slice(1, 2),
				place('loc_zed', { name: 'Zed store', createdAt: '2026-05-01' }),
				...PLACES.slice(0, 1),
				...PLACES.slice(2),
			],
			scope: { all: false, ids: ['loc_zed', 'loc_aga'], current: 'loc_mad' },
		}).service.cardStock('p_k', null, undefined);
		expect(away.requestFor).toBe('loc_aga');
		expect(away.locations.find((l) => l.id === 'loc_bar')?.otherState).toBe('West Bengal');
		// A shop that ships no online orders is never asked for an online order's stock.
		const gone = await setup({
			found: product,
			split,
			variants,
			scope: { all: false, ids: ['loc_mad'], current: 'loc_old' },
		}).service.cardStock('p_k', null, undefined);
		expect(gone.requestFor).toBeNull();
		const nowhere = await setup({
			found: product,
			split,
			variants,
			scope: { all: false, ids: [], current: null },
		}).service.cardStock('p_k', null, undefined);
		expect(nowhere.requestFor).toBeNull();
		// A State the list doesn't know reads as its code.
		const far = await setup({
			found: product,
			split,
			variants,
			places: [...PLACES, place('loc_far', { name: 'Far store', stateCode: '99' })],
			scope: { all: true, ids: [], current: 'loc_bar' },
		}).service.cardStock('p_k', null, undefined);
		expect(far.locations.find((l) => l.id === 'loc_far')?.otherState).toBe('99');
		expect(nowhere.locations.every((l) => l.otherState === null)).toBe(true);
	});

	it('reads a product without options on its base variant, and goes on without the stores it lacks', async () => {
		const bare = await setup({
			found: { id: 'p_s', type: 'simple', title: { bn: 'শাড়ি' }, soldBy: 'metre' },
			variants: { p_s: [{ id: 'v_s', sku: 'S', isBaseVariant: true }] },
			split: null,
			items: null,
			scope: null,
		}).service.cardStock('p_s', null, undefined);
		expect(bare).toMatchObject({
			title: 'শাড়ি',
			soldBy: 'metre',
			variants: [{ variantId: 'v_s', sku: 'S', label: '' }],
			requestFor: 'loc_bar',
			stock: [],
		});
		expect(bare.locations.every((l) => l.inReach)).toBe(true);
		const untitled = await setup({
			found: { id: 'p_u', type: 'simple', title: {}, soldBy: 'piece' },
			variants: null,
		}).service.cardStock('p_u', null, undefined);
		expect(untitled).toMatchObject({ title: 'p_u', variants: [] });
	});

	it('refuses a product that is gone or a set, and a counter’s store out of reach', async () => {
		await expect(setup({ found: null }).service.cardStock('p_x', null, undefined)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		await expect(
			setup({ found: { ...product, type: 'bundle' } }).service.cardStock('p_k', null, undefined),
		).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			setup({ found: product, scope: { all: false, ids: ['loc_mad'], current: null } }).service.cardStock(
				'p_k',
				'loc_bar',
				undefined,
			),
		).rejects.toBeInstanceOf(ForbiddenException);
	});
});
