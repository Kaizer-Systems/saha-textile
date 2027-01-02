import { BadRequestException, ConflictException } from '@nestjs/common';
import {
	type Category,
	type LaunchReport,
	type Product,
	type ProductVariant,
	ShopEvent,
	type ShopEventWrite,
} from '@saha-textile/contracts';
import {
	dayAfter,
	firstMomentAfter,
	istDay,
	type PaidSaleLine,
	type ShopEventRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminEventsController } from '../src/events/admin-events.controller';
import { EventCatalog } from '../src/events/event-catalog';
import { EVENT_SWEEP_MS, EventClock } from '../src/events/event-clock';
import { EventMessageJob } from '../src/events/event-message.job';
import { EVENT_TEMPLATE_KEYS, EventMessenger } from '../src/events/event-messenger';
import { EventsAdminService } from '../src/events/events-admin.service';
import { EventsPublicController } from '../src/events/events-public.controller';
import { EventsPublicService } from '../src/events/events-public.service';
import { SaleAwareVariantRepository } from '../src/events/sale-aware-variant.repository';
import {
	descendants,
	publishedSales,
	SALE_BOOK_MAX_AGE_MS,
	SALE_PRICE_BOOK_TOPIC,
	SalePriceBook,
} from '../src/events/sale-price-book';
import type { ChangeSignals } from '../src/infra/cluster/change-signals';
import { StartupTasks } from '../src/infra/cluster/startup-tasks';
import { LanguageStore } from '../src/languages/language-store';
import { clusterHarness } from './cluster-harness';
import { MemoryLeases, MemorySignals } from './cluster-memory-ports';
import { dateRulesCopy } from './date-rules-copy';
import { STEP } from './steps';

const config = LanguageStore.fixed(['en', 'bn']);
const HOUR = 3_600_000;

const category = (id: string, parentId: string | null = null): Category =>
	({
		id,
		name: { en: id },
		slug: id,
		parentId,
		path: parentId ? [parentId, id] : [id],
		ancestors: parentId ? [parentId] : [],
		depth: parentId ? 1 : 0,
	}) as never;

const product = (id: string, categoryIds: string[], status = 'live'): Product =>
	({
		id,
		sku: id.toUpperCase(),
		title: { en: `Saree ${id}` },
		categoryIds,
		tags: [],
		status,
		lifecycle: { liveAt: null, disabledAt: null },
	}) as never;

const variant = (
	productId: string,
	sku: string,
	priceINR: number,
	salePriceINR: number | null = null,
): ProductVariant => ({ id: `v_${sku}`, productId, sku, priceINR, salePriceINR, compareAtPriceINR: null }) as never;

class MemoryEvents implements ShopEventRepository {
	readonly rows = new Map<string, ShopEvent>();
	async findById(id: string) {
		return this.rows.get(id) ?? null;
	}
	async list() {
		const items = [...this.rows.values()];
		return { items, total: items.length, page: 1, pageSize: 20 };
	}
	async listPublished() {
		return [...this.rows.values()].filter((row) => row.status === 'scheduled' || row.status === 'live');
	}
	/** For the tests only: puts an event as given. */
	async save(event: ShopEvent) {
		this.rows.set(event.id, ShopEvent.parse(event));
		return this.rows.get(event.id) as ShopEvent;
	}
	async create(event: ShopEvent) {
		return this.save(event);
	}
	async transition(
		id: string,
		from: ShopEvent['status'] | readonly ShopEvent['status'][],
		patch: Partial<ShopEvent>,
		revision?: number,
	) {
		const row = this.rows.get(id);
		if (!row || ![from].flat().includes(row.status)) return null;
		if (revision !== undefined && row.revision !== revision) return null;
		return this.save({ ...row, ...patch, revision: row.revision + 1 });
	}
	async markMessageSent(id: string, at: string) {
		const row = this.rows.get(id);
		if (row && !row.messageSentAt) await this.save({ ...row, messageSentAt: at });
	}
	async noteLaunched(id: string, productId: string) {
		const row = this.rows.get(id);
		if (!row?.launchList || row.status !== 'live' || row.launchReport) return false;
		const { liveProductIds } = row.launchList;
		if (liveProductIds.includes(productId)) return false;
		await this.save({ ...row, launchList: { ...row.launchList, liveProductIds: [...liveProductIds, productId] } });
		return true;
	}
	async noteLaunch(id: string, report: LaunchReport) {
		const row = this.rows.get(id);
		if (!row || row.launchReport) return false;
		await this.save({ ...row, launchReport: report });
		return true;
	}
	async remove(id: string) {
		return this.rows.get(id)?.status === 'draft' && this.rows.delete(id);
	}
	readonly previews = new Map<string, { id: string; expiresAt: string }>();
	async setPreview(id: string, tokenHash: string, expiresAt: string) {
		for (const [hash, row] of this.previews) if (row.id === id) this.previews.delete(hash);
		this.previews.set(tokenHash, { id, expiresAt });
	}
	async findByPreview(tokenHash: string, now: string) {
		const row = this.previews.get(tokenHash);
		return row && row.expiresAt > now ? (this.rows.get(row.id) ?? null) : null;
	}
}

/** Two cottons of ₹2,000 at ₹1,600 in the sale, on a paid order. */
const soldInSale = ({
	lineTotalINR = 3_200,
	...over
}: Partial<PaidSaleLine> & { lineTotalINR?: number }): PaidSaleLine => ({
	orderId: 'o1',
	lineId: 'l1',
	productId: 'p3',
	title: 'p3',
	sku: 'P3-A',
	soldBy: 'piece',
	quantity: 2,
	sold: { quantity: over.quantity ?? 2, totalINR: lineTotalINR },
	regularUnitINR: 2_000,
	saleUnitINR: 1_600,
	set: null,
	...over,
});

function harness() {
	const now = Date.now();
	const tree = [category('cat_saree'), category('cat_silk', 'cat_saree'), category('cat_cotton')];
	const products = new Map<string, Product>([
		['p1', product('p1', ['cat_silk'])],
		['p2', product('p2', ['cat_saree', 'cat_cotton'])],
		['p3', product('p3', ['cat_cotton'])],
		['d1', product('d1', ['cat_new'], 'draft')],
		['d2', product('d2', ['cat_new'], 'draft')],
	]);
	const variants = [
		variant('p1', 'P1-A', 5_000),
		variant('p1', 'P1-B', 6_000, 5_500),
		variant('p2', 'P2-A', 10_000),
		variant('p3', 'P3-A', 2_000),
	];
	const productRepo = {
		findById: async (id: string) => products.get(id) ?? null,
		list: async (filter: { ids?: string[]; categoryIds?: string[]; tagIds?: string[]; page: number }) => {
			const items = [...products.values()].filter(
				(row) =>
					filter.ids?.includes(row.id) ||
					row.categoryIds.some((id) => filter.categoryIds?.includes(id)) ||
					row.tags.some((id) => filter.tagIds?.includes(id)),
			);
			return { items: filter.page === 1 ? items : [], total: items.length, page: filter.page, pageSize: 500 };
		},
		save: vi.fn(async (row: Product) => {
			products.set(row.id, row);
			return row;
		}),
	};
	const categoryRepo = { tree: async () => [...tree, category('cat_new')] };
	const variantRepo = {
		findById: async () => null,
		findBySku: async (sku: string) => variants.find((row) => row.sku === sku) ?? null,
		findByOptionSelectionHash: async () => null,
		listForProduct: async (id: string) => variants.filter((row) => row.productId === id),
		listForProducts: async (ids: readonly string[]) => variants.filter((row) => ids.includes(row.productId)),
		list: async () => ({ items: variants, total: variants.length, page: 1, pageSize: 50 }),
		save: vi.fn(async (row: ProductVariant) => row),
		saveMany: vi.fn(async (rows: readonly ProductVariant[]) => [...rows]),
		deleteById: vi.fn(async () => undefined),
		deleteForProduct: vi.fn(async () => undefined),
	};
	const placements = {
		listForCategory: async (id: string) =>
			id === 'cat_new' ? [{ id: 'plc_new', categoryId: id, status: 'draft' }] : [],
		save: vi.fn(async (row: unknown) => row),
	};
	const events = new MemoryEvents();
	const book = new SalePriceBook(events, productRepo as never, categoryRepo as never);
	const builder = {
		gapsFor: vi.fn(async (row: Product) => (row.id === 'd2' ? [{ field: 'description', locale: 'bn' }] : [])),
		goLive: vi.fn(async (id: string, _actor: string | null, inStep?: () => Promise<void>) => {
			if (id === 'd2') return { live: false, gaps: [{ field: 'description', locale: 'bn' }] };
			await inStep?.();
			products.set(id, { ...(products.get(id) as Product), status: 'live' });
			return { live: true, gaps: [] };
		}),
	};
	const catalogService = {
		searchNow: vi.fn(async (_productIds: readonly string[]) => undefined),
		askForSearch: vi.fn(async (_productIds: readonly string[]) => undefined),
	};
	const orders = {
		listPaidLinesInSale: vi.fn(async (_saleEventId: string) => [soldInSale({})]),
	};
	const catalog = new EventCatalog(
		productRepo as never,
		variantRepo as never,
		categoryRepo as never,
		placements as never,
		events,
		builder as never,
	);
	const clock = new EventClock(
		events,
		book,
		productRepo as never,
		catalog,
		builder as never,
		catalogService as never,
		orders as never,
		null,
	);
	/** Settings › Date rules' planning horizon, which a test may shorten. */
	const horizon = { now: {} as { horizonMonths?: number } };
	const messenger = { count: vi.fn(async () => 7), announce: vi.fn(async () => 7), test: vi.fn(async () => true) };
	const admin = new EventsAdminService(
		events,
		config,
		catalog,
		clock,
		messenger as never,
		dateRulesCopy(horizon),
		null,
	);
	/** Save on the event as it now stands, as a form just opened does. */
	const save = async (id: string, body: ShopEventWrite) =>
		admin.update(id, { ...body, revision: (await admin.detail(id)).revision }, null);
	return {
		now,
		horizon,
		save,
		events,
		book,
		variantRepo,
		admin,
		clock,
		builder,
		catalogService,
		placements,
		messenger,
		products,
		catalog,
		productRepo,
		categoryRepo,
		orders,
		variants,
	};
}

const saleBody = (startsAt: number, endsAt: number) => ({
	type: 'sale' as const,
	name: 'Puja Sale',
	title: { en: 'Puja Sale', bn: 'পুজোর সেল' },
	message: { en: 'Up to 30% off', bn: '৩০% পর্যন্ত ছাড়' },
	startsAt: new Date(startsAt).toISOString(),
	endsAt: new Date(endsAt).toISOString(),
	linkHref: '/collections/saree',
	showCountdown: true,
	showPopup: true,
	popupAssetIds: [] as string[],
	imageVersions: {} as Record<string, string>,
	popupImageSide: 'right' as const,
	nowLiveDays: 3,
	launch: { categoryIds: [], tagIds: [], productIds: [], heldProductIds: [] },
	sale: {
		categories: [
			{
				categoryId: 'cat_saree',
				rule: { kind: 'percent' as const, value: 20, skuPrices: {} },
				exceptions: [{ productId: 'p2', mode: 'held' as const, rule: null }],
			},
			{ categoryId: 'cat_cotton', rule: { kind: 'amount' as const, value: 400, skuPrices: {} }, exceptions: [] },
		],
		tags: [],
		products: [],
		includeSets: false,
	},
});

describe('descendants', () => {
	it('puts every category under its ancestors', () => {
		const below = descendants([category('a'), category('b', 'a')]);
		expect([...(below.get('a') ?? [])]).toEqual(['a', 'b']);
		expect([...(below.get('b') ?? [])]).toEqual(['b']);
	});
});

describe('sale prices', () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});

	it('applies only between start and end, and never on admin reads or saves', async () => {
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 5 * HOUR), 'admin_1');
		await h.events.save({ ...created, status: 'scheduled' });
		await h.book.refresh();
		const repo = new SaleAwareVariantRepository(h.variantRepo as never, h.book);
		const before = await repo.listForProduct('p1', 'public');
		expect(before.map((row) => row.salePriceINR)).toEqual([null, 5_500]);

		const during = new Date(h.now + 2 * HOUR);
		const row = h.book.overlay(variant('p1', 'P1-A', 5_000), during);
		expect(row.salePriceINR).toBe(4_000);
		// A % off rule follows the normal selling price, here the admin's own 5,500.
		expect(h.book.priceFor(variant('p1', 'P1-B', 6_000, 5_500), during)?.saleINR).toBe(4_400);
		expect(h.book.endsAtFor('p1', during)).toBe(new Date(h.now + 5 * HOUR).toISOString());
		expect(h.book.overlay(variant('p1', 'P1-A', 5_000), new Date(h.now + 6 * HOUR)).salePriceINR).toBeNull();
		expect((await repo.listForProduct('p1', 'admin'))[0]?.salePriceINR).toBeNull();
		await repo.save(row);
		expect(h.variantRepo.save).toHaveBeenCalledWith(row, undefined);
	});

	it('keeps the sale price through the whole of 11:59 pm, and the page counts down to midnight', async () => {
		const midnight = Date.parse(firstMomentAfter(dayAfter(istDay(new Date(h.now)))));
		const created = await h.admin.create(saleBody(midnight - 5 * HOUR, midnight - 60_000), 'admin_1');
		await h.events.save({ ...created, status: 'live' });
		await h.book.refresh();
		const priceAt = (at: number) => h.book.priceFor(variant('p1', 'P1-A', 5_000), new Date(at))?.saleINR ?? null;
		expect([midnight - 60_000, midnight - 1, midnight].map(priceAt)).toEqual([4_000, 4_000, null]);
		expect(h.book.endsAtFor('p1', new Date(midnight - HOUR))).toBe(new Date(midnight).toISOString());
		await h.clock.sweep(new Date(midnight - 1));
		expect(h.events.rows.get(created.id)?.status).toBe('live');
		await h.clock.sweep(new Date(midnight));
		expect(h.events.rows.get(created.id)?.status).toBe('ended');
	});

	it('holds a product back and gives the lower price across categories', async () => {
		const body = saleBody(h.now - HOUR, h.now + HOUR);
		body.sale.categories[0]!.exceptions = [];
		const created = await h.admin.create(body, null);
		await h.events.save({ ...created, status: 'live' });
		await h.book.refresh();
		// p2 sits in both: 20% off 10,000 is 8,000; ₹ 400 off is 9,600. The lower wins.
		expect(h.book.priceFor(variant('p2', 'P2-A', 10_000))?.saleINR).toBe(8_000);
		const held = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
		await h.events.save({ ...held, status: 'live' });
		h.events.rows.delete(created.id);
		await h.book.refresh();
		expect(h.book.priceFor(variant('p2', 'P2-A', 10_000))).toBeNull();
	});

	it('are the same for the worker, which works them out from the products in hand', async () => {
		const tagged = h.products.get('p3') as Product;
		h.products.set('p3', { ...tagged, tags: ['tag_puja'] });
		const groups = saleBody(h.now - HOUR, h.now + HOUR);
		const byName = saleBody(h.now, h.now + 3 * HOUR);
		const rule = (value: number) => ({ kind: 'percent' as const, value, skuPrices: {} });
		const sales = [
			groups.sale,
			{
				...byName.sale,
				categories: [],
				tags: [{ tagId: 'tag_puja', rule: rule(50), exceptions: [] }],
				products: [{ productId: 'p1', rule: rule(30) }],
			},
		];
		for (const [at, { startsAt, endsAt }] of [groups, byName].entries()) {
			const created = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
			await h.events.save({ ...created, startsAt, endsAt, sale: sales[at] as ShopEvent['sale'], status: 'live' });
		}
		// Neither a launch nor a sale without its days lowers a price.
		const other = await h.admin.create(groups, null);
		await h.events.save({ ...other, type: 'launch', status: 'live' });
		await h.book.refresh();
		const rows = [
			variant('p1', 'P1-A', 5_000),
			variant('p1', 'P1-B', 6_000, 5_500),
			variant('p2', 'P2-A', 10_000),
			variant('p3', 'P3-A', 2_000),
			variant('p_other', 'OTHER', 700),
		];
		const over = (await publishedSales(h.events, await h.categoryRepo.tree()))([...h.products.values()]);
		const pricesAt = (hours: number) => {
			const now = new Date(h.now + hours * HOUR);
			const shown = rows.map((row) => h.book.overlay(row, now));
			expect(rows.map((row) => over.overlay(row, now))).toEqual(shown);
			return shown.map((row) => row.salePriceINR);
		};
		expect([-2, -0.5, 0.5, 2, 4].map(pricesAt)).toEqual([
			[null, 5_500, null, null, null],
			[4_000, 4_400, null, 1_600, null],
			[3_500, 3_850, null, 1_000, null],
			[3_500, 3_850, null, 1_000, null],
			[null, 5_500, null, null, null],
		]);
		expect(over.overlay(rows[0] as ProductVariant).salePriceINR).toBe(3_500);
	});
});

describe('the event form and Publish', () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});

	it('refuses a rule that can never apply on Save', async () => {
		const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
		body.sale.categories[0]!.rule = { kind: 'percent', value: 0, skuPrices: {} };
		await expect(h.admin.create(body, null)).rejects.toBeInstanceOf(BadRequestException);
	});

	it('lists what stops Publish, then publishes and messages once', async () => {
		const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
		const created = await h.admin.create({ ...body, message: { en: 'Up to 30% off' } }, null);
		const refused = await h.admin.publish(created.id, null);
		expect(refused.published).toBe(false);
		expect(refused.problems.map((row) => row.target)).toEqual(['message:bn']);

		await h.save(created.id, body);
		const review = await h.admin.review(created.id);
		expect(review.recipients).toBe(7);
		expect(review.prices.find((row) => row.sku === 'P2-A')).toMatchObject({ source: 'held', saleINR: null });
		expect(review.prices.find((row) => row.sku === 'P3-A')).toMatchObject({ source: 'category', saleINR: 1_600 });

		const published = await h.admin.publish(created.id, 'admin_1');
		expect(published).toMatchObject({ published: true, event: { status: 'scheduled', messageSentAt: null } });
		expect(published.event?.messageQueuedAt).not.toBeNull();
		// Publish answers without sending; the timed job sends.
		expect(h.messenger.announce).not.toHaveBeenCalled();
		const job = new EventMessageJob(h.events, h.messenger as never);
		expect(await job.send(new AbortController().signal)).toBe('Puja Sale: 7 messages');
		expect((await h.admin.detail(created.id)).messageSentAt).not.toBeNull();

		await h.admin.unpublish(created.id, null);
		await h.admin.publish(created.id, null);
		expect(await job.send(new AbortController().signal)).toBeUndefined();
		expect(h.messenger.announce).toHaveBeenCalledTimes(1);
	});

	it('refuses a second sale on the same products over the same time', async () => {
		const first = await h.admin.create(saleBody(h.now + HOUR, h.now + 3 * HOUR), null);
		await h.admin.publish(first.id, null);
		const second = await h.admin.create(saleBody(h.now + 2 * HOUR, h.now + 4 * HOUR), null);
		const result = await h.admin.publish(second.id, null);
		expect(result.published).toBe(false);
		expect(new Set(result.problems.map((row) => row.code))).toEqual(new Set(['overlap']));
	});

	it('deletes drafts only', async () => {
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		await h.admin.publish(created.id, null);
		await expect(h.admin.remove(created.id, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'event_not_a_draft' }] },
		});
	});
});

describe('the clock', () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});

	it('asks also for a product that joins the sale while it starts', async () => {
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		await h.events.save({ ...created, status: 'scheduled' });
		h.catalogService.askForSearch.mockImplementationOnce(async () => {
			h.products.set('p9', product('p9', ['cat_cotton']));
		});
		await h.clock.sweep(new Date(h.now + HOUR));
		expect(h.catalogService.askForSearch.mock.calls).toEqual([[['p1', 'p3']], [['p9']]]);
		expect(h.catalogService.searchNow).toHaveBeenCalledWith(['p9', 'p1', 'p3']);
	});

	it('reads the products picked for a launch a page at a time, and keeps them in the order picked', async () => {
		const ids = Array.from({ length: 250 }, (_, at) => `gone_${at}`);
		const launch = await h.admin.create(
			{
				...saleBody(h.now + HOUR, h.now + 2 * HOUR),
				type: 'launch',
				launch: { categoryIds: [], tagIds: [], productIds: ['d2', ...ids, 'd1', 'p1'], heldProductIds: [] },
			},
			null,
		);
		await h.events.save({ ...launch, status: 'scheduled' });
		const list = vi.spyOn(h.productRepo, 'list');
		await h.clock.start((await h.events.findById(launch.id)) as ShopEvent, new Date(h.now + HOUR));
		expect(list.mock.calls.flatMap(([filter]) => (filter.ids ? [filter.ids.length] : []))).toEqual([200, 53]);
		expect(h.events.rows.get(launch.id)?.launchList).toMatchObject({
			productIds: ['d2', 'd1'],
			skippedProductIds: ['p1'],
		});
	});

	it('starts a sale once, re-reads search, then ends it with a record', async () => {
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		await h.events.save({ ...created, status: 'scheduled' });
		await h.book.refresh();
		await Promise.all([h.clock.sweep(new Date(h.now + HOUR)), h.clock.sweep(new Date(h.now + HOUR))]);
		expect(h.events.rows.get(created.id)?.status).toBe('live');
		expect(h.catalogService.searchNow).toHaveBeenCalledTimes(1);

		await h.clock.sweep(new Date(h.now + 2 * HOUR));
		const ended = h.events.rows.get(created.id);
		expect(ended?.status).toBe('ended');
		expect(ended?.sale).toEqual({ categories: [], tags: [], products: [], includeSets: false });
		expect(ended?.saleRecord).toMatchObject({ orders: 1, unitsSold: 2, revenueINR: 3_200, discountINR: 800 });
	});

	it('records cloth by the metre: its price is for a metre, its quantity in tenths of one', async () => {
		// ₹200 a metre, 20% off: ₹160. A cut of 2.3 m is ₹368 and one of 1.5 m ₹240, so ₹608 of the ₹760 it was worth.
		h.products.set('p3', { ...(h.products.get('p3') as Product), soldBy: 'metre' });
		h.variants.splice(0, h.variants.length, variant('p3', 'P3-A', 200));
		const cloth = { soldBy: 'metre', regularUnitINR: 200, saleUnitINR: 160 } as const;
		h.orders.listPaidLinesInSale.mockResolvedValue([
			soldInSale({ ...cloth, quantity: 23, lineTotalINR: 368 }),
			soldInSale({ ...cloth, orderId: 'o2', quantity: 15, lineTotalINR: 240 }),
		]);
		const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
		const rule = { kind: 'percent' as const, value: 20, skuPrices: {} };
		const sale = { ...body.sale, categories: [{ categoryId: 'cat_cotton', rule, exceptions: [] }] };
		const created = await h.admin.create({ ...body, sale }, null);
		await h.events.save({ ...created, status: 'scheduled' });
		await h.book.refresh();
		await h.clock.sweep(new Date(h.now + HOUR));
		await h.clock.sweep(new Date(h.now + 2 * HOUR));
		const record = h.events.rows.get(created.id)?.saleRecord;
		expect(h.orders.listPaidLinesInSale).toHaveBeenCalledWith(created.id);
		// Two cuts, not 38 tenths of a metre.
		expect(record).toMatchObject({ orders: 2, unitsSold: 2, revenueINR: 608, discountINR: 152 });
		expect(record?.rows).toMatchObject([{ sku: 'P3-A', normalINR: 200, saleINR: 160, revenueINR: 608 }]);
	});

	it('puts a launch live item by item and lists the one that is not ready', async () => {
		const created = await h.admin.create(
			{
				...saleBody(h.now + HOUR, h.now + 2 * HOUR),
				type: 'launch',
				endsAt: null,
				launch: { categoryIds: ['cat_new'], tagIds: [], productIds: ['p1'], heldProductIds: [] },
			},
			null,
		);
		await h.events.save({ ...created, status: 'scheduled' });
		await h.clock.sweep(new Date(h.now + HOUR));
		const report = h.events.rows.get(created.id)?.launchReport;
		expect(report).toMatchObject({
			liveProductIds: ['d1'],
			liveCategoryIds: ['cat_new'],
			skippedProductIds: ['p1'],
			failed: [{ productId: 'd2' }],
		});
		expect(h.events.rows.get(created.id)?.status).toBe('live');
	});

	it('tries a launch product once when it is picked alone, in a category and tagged', async () => {
		h.products.set('d2', { ...(h.products.get('d2') as Product), tags: ['ptag_puja'] });
		const created = await h.admin.create(
			{
				...saleBody(h.now + HOUR, h.now + 2 * HOUR),
				type: 'launch',
				endsAt: null,
				launch: { categoryIds: ['cat_new'], tagIds: ['ptag_puja'], productIds: ['d2'], heldProductIds: [] },
			},
			null,
		);
		await h.events.save({ ...created, status: 'scheduled' });
		await h.clock.sweep(new Date(h.now + HOUR));
		const report = h.events.rows.get(created.id)?.launchReport;
		expect(report?.failed).toEqual([{ productId: 'd2', gaps: [{ field: 'description', locale: 'bn' }] }]);
		expect(report?.liveProductIds).toEqual(['d1']);
		expect(h.builder.goLive.mock.calls.map(([id]) => id)).toEqual(['d2', 'd1']);
	});

	it('cancels a running sale and restores prices at once', async () => {
		const created = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
		await h.events.save({ ...created, status: 'live' });
		await h.book.refresh();
		expect(h.book.priceFor(variant('p3', 'P3-A', 2_000))?.saleINR).toBe(1_600);
		const cancelled = await h.admin.cancel(created.id, null);
		expect(cancelled.status).toBe('cancelled');
		expect(h.book.priceFor(variant('p3', 'P3-A', 2_000))).toBeNull();
	});
});

describe('what the shop reads', () => {
	it('lists published events with the server clock', async () => {
		const h = harness();
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		await h.admin.publish(created.id, null);
		const shop = new EventsPublicService(h.events, null, null);
		const at = new Date(h.now);
		const result = await shop.list('bn', at);
		expect(result.serverNow).toBe(at.toISOString());
		expect(result.items).toHaveLength(1);
		expect(result.items[0]).toMatchObject({ title: 'পুজোর সেল', phase: 'upcoming', popupImages: [] });
	});

	it('shows a draft through its 30-minute preview link, and nothing once the link is old or wrong', async () => {
		const h = harness();
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		const link = await h.admin.previewLink(created.id);
		expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		// Only the link's hash is kept.
		expect([...h.events.previews.keys()][0]).not.toBe(link.token);
		const shop = new EventsPublicService(h.events, null, null);
		const shown = await shop.preview(link.token, 'en', new Date(h.now));
		expect(shown.items).toHaveLength(1);
		expect(shown.items[0]).toMatchObject({ id: created.id, phase: 'upcoming', title: 'Puja Sale' });
		// The draft stays a draft and stays off the shop's normal list.
		expect((await h.events.findById(created.id))?.status).toBe('draft');
		expect((await shop.list('en', new Date(h.now))).items).toHaveLength(0);
		expect((await shop.preview(link.token, 'en', new Date(h.now + 31 * 60_000))).items).toHaveLength(0);
		expect((await shop.preview('x'.repeat(43), 'en', new Date(h.now))).items).toHaveLength(0);
		// A new link replaces the old one.
		await h.admin.previewLink(created.id);
		expect((await shop.preview(link.token, 'en', new Date(h.now))).items).toHaveLength(0);
	});
});

describe('the message', () => {
	it('keeps only the blog article markup', async () => {
		const h = harness();
		const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
		const created = await h.admin.create(
			{
				...body,
				message: {
					en: '<p onclick="steal()">Up to <strong>30%</strong> off<script>alert(1)</script></p>',
					bn: '<p>৩০% পর্যন্ত ছাড়</p>',
				},
			},
			null,
		);
		expect(created.message['en']).toBe('<p>Up to <strong>30%</strong> off</p>');
		expect(created.message['bn']).toBe('<p>৩০% পর্যন্ত ছাড়</p>');
	});
});

const launchBody = (
	h: ReturnType<typeof harness>,
	launch = {
		categoryIds: ['cat_new'],
		tagIds: [] as string[],
		productIds: ['p1'],
		heldProductIds: [] as string[],
	},
) => ({
	...saleBody(h.now + HOUR, h.now + 2 * HOUR),
	type: 'launch' as const,
	endsAt: null,
	launch,
});

const audit = () => ({ append: vi.fn(async (_entry: { action: string }) => undefined) });

/** R1-09: whatever is written over an event while its message goes out, or while a launch puts its items live. */
describe('an event changed while something long runs on it', () => {
	const people = ['a', 'b', 'c'].map((id) => ({
		record: { id: `mc_${id}` },
		destination: `${id}@example.com`,
		customer: null,
	}));
	/** The real messenger over three people; `during` runs inside the first email. */
	function sending(h: ReturnType<typeof harness>, during: () => Promise<unknown>) {
		const sent: string[] = [];
		const send = vi.fn(async ({ destination }: { destination: string }) => {
			sent.push(destination);
			if (sent.length === 1) await during();
			return { status: 'sent' };
		});
		const consents = {
			recipients: async function* (channel: string) {
				if (channel === 'email') yield* people;
			},
			stopLink: () => 'https://shop.example/en/offers',
		};
		const messenger = new EventMessenger(config, consents as never, { send } as never);
		const admin = new EventsAdminService(h.events, config, h.catalog, h.clock, messenger, dateRulesCopy(), null);
		return { admin, sent, job: new EventMessageJob(h.events, messenger) };
	}
	const signal = () => new AbortController().signal;

	it('stays cancelled when it is cancelled while the emails go out, and the emails not sent yet stop', async () => {
		const h = harness();
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		const { admin, sent, job } = sending(h, () => h.admin.cancel(created.id, null));
		expect((await admin.publish(created.id, null)).published).toBe(true);
		expect(await job.send(signal())).toBe('Puja Sale: 1 messages, then stopped');
		expect(await h.admin.detail(created.id)).toMatchObject({ status: 'cancelled', messageSentAt: null });
		expect((await h.admin.detail(created.id)).cancelledAt).not.toBeNull();
		expect(sent).toEqual(['a@example.com']);
		// At its start time nothing starts, and no later run goes on with the emails.
		await h.clock.sweep(new Date(h.now + HOUR));
		expect((await h.admin.detail(created.id)).status).toBe('cancelled');
		expect(h.book.priceFor(variant('p3', 'P3-A', 2_000), new Date(h.now + HOUR + 1))).toBeNull();
		expect(await job.send(signal())).toBeUndefined();
		expect(sent).toHaveLength(1);
	});

	it('keeps a correction made while the emails go out', async () => {
		const h = harness();
		const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
		const created = await h.admin.create(body, null);
		const corrected = structuredClone(body);
		corrected.sale.categories[0]!.rule.value = 2;
		const { admin, sent, job } = sending(h, () => h.save(created.id, corrected));
		await admin.publish(created.id, null);
		expect(await job.send(signal())).toBe('Puja Sale: 3 messages');
		const now = await h.admin.detail(created.id);
		expect(now.sale.categories[0]?.rule.value).toBe(2);
		expect(now.messageSentAt).not.toBeNull();
		expect(sent).toHaveLength(3);
	});

	it('goes on where a stopped run left, and leaves an event that fails to the next run', async () => {
		const h = harness();
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		const stop = new AbortController();
		const { admin, sent, job } = sending(h, async () => stop.abort());
		await admin.publish(created.id, null);
		// The copy running it goes away after the first email: the event still waits for its message.
		expect(await job.send(stop.signal)).toBe('Puja Sale: 1 messages, then stopped');
		expect((await h.admin.detail(created.id)).messageSentAt).toBeNull();
		expect(await job.send(stop.signal)).toBeUndefined();
		vi.spyOn(h.events, 'findById').mockRejectedValueOnce(new Error('down'));
		expect(await job.send(signal())).toBe('Puja Sale: stopped by a fault, goes on in the next run');
		vi.spyOn(h.events, 'findById').mockRejectedValueOnce('down');
		await job.send(signal());
		// The next run asks for every message again; the first person's carries the key it was sent under.
		expect(await job.send(signal())).toBe('Puja Sale: 3 messages');
		expect((await h.admin.detail(created.id)).messageSentAt).not.toBeNull();
		expect(sent).toEqual(['a@example.com', 'a@example.com', 'b@example.com', 'c@example.com']);
	});

	it('refuses a save from an older copy in words, and takes one of two made at once', async () => {
		const h = harness();
		const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
		const { id, revision } = await h.admin.create(body, null);
		const saves = await Promise.allSettled(
			['Asha', 'Bimal'].map((name) => h.admin.update(id, { ...body, name, revision }, null)),
		);
		expect(saves.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		await expect(h.admin.update(id, { ...body, revision }, null)).rejects.toBeInstanceOf(ConflictException);
		await expect(h.admin.update(id, { ...body, revision }, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'stale_revision', path: 'revision' }] },
		});
	});

	it('puts nothing more live once a launch is cancelled, and its report leaves it cancelled', async () => {
		const h = harness();
		for (const id of ['d3', 'd4']) h.products.set(id, product(id, [], 'draft'));
		const launch = await h.admin.create(
			launchBody(h, { categoryIds: [], tagIds: [], productIds: ['d1', 'd3', 'd4'], heldProductIds: [] }),
			null,
		);
		await h.events.save({ ...launch, status: 'scheduled' });
		const real = h.builder.goLive.getMockImplementation() as typeof h.builder.goLive;
		h.builder.goLive.mockImplementationOnce(real);
		h.builder.goLive.mockImplementationOnce(async (id, actor, inStep) => {
			await h.admin.cancel(launch.id, null);
			return real(id, actor, inStep);
		});
		await h.clock.sweep(new Date(h.now + HOUR));
		expect(await h.admin.detail(launch.id)).toMatchObject({
			status: 'cancelled',
			launchReport: { liveProductIds: ['d1'], skippedProductIds: [], failed: [] },
		});
		expect(h.builder.goLive).toHaveBeenCalledTimes(2);
		expect(['d1', 'd3', 'd4'].map((id) => h.products.get(id)?.status)).toEqual(['live', 'draft', 'draft']);
	});

	it('does not start or end an event by a time that was moved, and cancels a sale the clock just started', async () => {
		const h = harness();
		const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
		const created = await h.admin.create(body, null);
		await h.admin.publish(created.id, null);
		const read = await h.admin.detail(created.id);
		await h.save(created.id, saleBody(h.now + 3 * HOUR, h.now + 4 * HOUR));
		await h.clock.start(read, new Date(h.now + HOUR));
		const scheduled = await h.admin.detail(created.id);
		expect(scheduled.status).toBe('scheduled');
		// Cancel read it as scheduled; the clock started it before the write.
		await h.clock.sweep(new Date(h.now + 3 * HOUR));
		vi.spyOn(h.events, 'findById').mockResolvedValueOnce(scheduled);
		expect((await h.admin.cancel(created.id, null)).status).toBe('cancelled');
	});

	it('is the timed job event-message, and says in the audit log what went', async () => {
		const h = harness();
		const cluster = clusterHarness();
		const log = audit();
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		await h.admin.publish(created.id, null);
		const job = new EventMessageJob(h.events, h.messenger as never, cluster.jobs, log as never);
		job.onModuleInit();
		new EventMessageJob(h.events, h.messenger as never).onModuleInit();
		expect(cluster.jobs.registered()).toEqual(['event-message']);
		expect(await cluster.jobs.poll('event-message')).toBe('ran');
		expect(cluster.runs.rows).toEqual([
			expect.objectContaining({ job: 'event-message', detail: 'Puja Sale: 7 messages' }),
		]);
		expect(log.append).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'event.sale.message', metadata: { messages: 7, finished: true } }),
			expect.anything(),
		);
	});
});

describe('the admin and shop controllers', () => {
	it('hands every admin route to the service, and the test message to the signed-in admin', async () => {
		const service = new Proxy({} as Record<string, unknown>, {
			get: (target, key: string) => (target[key] ??= vi.fn(async (...args: unknown[]) => ({ key, args }))),
		});
		const admins = { findById: vi.fn(async () => ({ email: 'owner@sahatextile.com' })) };
		const controller = new AdminEventsController(service as never, admins as never, {} as never);
		const principal = { userId: 'admin_1' } as never;
		const body = saleBody(Date.now() + HOUR, Date.now() + 2 * HOUR);
		expect(await controller.list({ page: 1, pageSize: 20, direction: 'desc' })).toMatchObject({ key: 'list' });
		expect(await controller.categoryProducts('cat_saree')).toMatchObject({ key: 'categoryProducts' });
		expect(await controller.detail('evt_1')).toMatchObject({ key: 'detail' });
		expect(await controller.review('evt_1')).toMatchObject({ key: 'review' });
		expect(await controller.create(body, principal)).toMatchObject({ args: [body, 'admin_1'] });
		expect(await controller.create(body, undefined)).toMatchObject({ args: [body, null] });
		expect(await controller.publish('evt_1', principal)).toMatchObject({ key: 'publish' });
		expect(await controller.unpublish('evt_1', principal)).toMatchObject({ key: 'unpublish' });
		expect(await controller.cancel('evt_1', principal)).toMatchObject({ key: 'cancel' });
		expect(await controller.endNow('evt_1', principal)).toMatchObject({ key: 'endNow' });
		expect(await controller.preview('evt_1')).toMatchObject({ key: 'previewLink' });
		expect(await controller.update('evt_1', { ...body, revision: 0 }, principal)).toMatchObject({ key: 'update' });
		expect(await controller.remove('evt_1', principal)).toMatchObject({ key: 'remove' });
		expect(await controller.test('evt_1', principal)).toMatchObject({ args: ['evt_1', 'owner@sahatextile.com'] });
		admins.findById.mockResolvedValueOnce(null as never);
		expect(await controller.test('evt_1', principal)).toMatchObject({ args: ['evt_1', null] });
		expect(await controller.test('evt_1', undefined)).toMatchObject({ args: ['evt_1', null] });
	});

	it('reads published events and previews for the shop', async () => {
		const shop = { list: vi.fn(async () => 'list'), preview: vi.fn(async () => 'preview') };
		const controller = new EventsPublicController(shop as never);
		expect(await controller.list({ locale: 'bn' })).toBe('list');
		expect(await controller.preview({ token: 'x'.repeat(43), locale: 'en' })).toBe('preview');
		expect(shop.preview).toHaveBeenCalledWith('x'.repeat(43), 'en');
	});
});

describe('the event message', () => {
	const event = (patch: Partial<ShopEvent> = {}) =>
		ShopEvent.parse({
			id: 'evt_1',
			type: 'sale',
			name: 'Puja Sale',
			title: { en: 'Puja Sale', bn: 'পুজোর সেল' },
			message: { en: '<p>Up to 30% off</p>' },
			startsAt: '2027-09-20T04:30:00.000Z',
			endsAt: '2027-09-27T18:29:00.000Z',
			linkHref: '/collections/sarees',
			...patch,
		});
	const person = (id: string, destination: string, preferredLocale: string | null = null, guest = false) => ({
		record: { id: `mc_${id}` },
		destination,
		customer: guest ? null : { id, preferredLocale },
	});

	/** The consent store's recipients by channel; the cookie box is never read for messages. */
	function messenger(withConsents = true, withNotifications = true, sms: unknown[] = [], status = 'sent') {
		const lists: Record<string, unknown[]> = {
			email: [
				person('c1', 'a@example.com', 'bn'),
				person('c3', 'c@example.com', 'fr'),
				person('g1', 'guest@example.com', null, true),
			],
			sms,
		};
		const consents = {
			recipients: vi.fn(async function* (channel: string) {
				yield* lists[channel] ?? [];
			}),
			stopLink: vi.fn(
				(record: { id: string }, channel: string, _to: string, locale: string) =>
					`https://shop.example/${locale}/offers?stop=${record.id}-${channel}`,
			),
		};
		const notifications = {
			send: vi.fn(async ({ destination }: { destination: string }) => {
				if (destination === 'c@example.com') throw new Error('provider down');
				return { status };
			}),
		};
		const sender = new EventMessenger(
			config,
			withConsents ? (consents as never) : null,
			withNotifications ? (notifications as never) : null,
			{ media: { shopOrigin: 'https://shop.example/' } } as never,
		);
		return { sender, consents, notifications };
	}

	it('counts each person the message reaches by email or SMS once', async () => {
		const { sender } = messenger(true, true, [person('c1', '+919876543210'), person('c9', '+919800000000')]);
		expect(await sender.count()).toBe(4);
		expect(await messenger(false).sender.count()).toBe(0);
	});

	it('sends each person the email in their language with their own Unsubscribe link, past a failure', async () => {
		vi.useFakeTimers({ now: new Date('2026-12-23T17:00:00.000Z'), toFake: ['Date'] }); // 22:30 India time
		try {
			const { sender, notifications } = messenger(true, true, [person('c1', '+919876543210')]);
			expect(await sender.announce(event())).toBe(2);
			expect(notifications.send).toHaveBeenCalledTimes(3);
			expect(notifications.send).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({
					channel: 'email',
					// A sale goes out as the sale announcement (its own SMS row; the shared event email).
					templateKey: 'sale_announcement',
					category: 'marketing',
					destination: 'a@example.com',
					userId: 'c1',
					idempotencyKey: 'event:evt_1:email:mc_c1',
					// What the registered template reads: plain words, the days in the person's language, whole addresses.
					variables: {
						title: 'পুজোর সেল',
						message: 'Up to 30% off',
						when_line: '20–27 সেপ্টেম্বর 2027',
						link: 'https://shop.example/bn/collections/sarees',
						unsubscribe_url: 'https://shop.example/bn/offers?stop=mc_c1-email',
					},
				}),
			);
			// A language the shop doesn't have falls back to English; a guest has no account and reads English.
			expect(notifications.send).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					destination: 'c@example.com',
					variables: expect.objectContaining({ title: 'Puja Sale' }),
				}),
			);
			expect(notifications.send).toHaveBeenNthCalledWith(
				3,
				expect.objectContaining({ destination: 'guest@example.com', userId: undefined }),
			);
			expect(await messenger(true, false).sender.announce(event())).toBe(0);
			expect(await messenger(false).sender.announce(event())).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('counts only the messages that went', async () => {
		for (const status of ['failed', 'suppressed_no_consent', 'queued']) {
			const { sender, notifications } = messenger(true, true, [], status);
			expect(await sender.announce(event())).toBe(0);
			expect(notifications.send).toHaveBeenCalledTimes(3);
		}
	});

	it('sends one person’s offer SMS (when its window opens) with the event link and the person’s stop link', async () => {
		// Publish only batches the SMS (held-offer-sms.test.ts); the job sends each through this when it is due.
		const { sender, notifications } = messenger(true, true);
		await sender.sendSms(event({ type: 'launch' }), person('c1', '+12125550123', 'bn') as never);
		expect(notifications.send).toHaveBeenCalledWith({
			channel: 'sms',
			category: 'marketing',
			templateKey: 'new_launch_announcement',
			destination: '+12125550123',
			userId: 'c1',
			idempotencyKey: 'event:evt_1:sms:mc_c1',
			variables: {
				link: 'https://shop.example/bn/collections/sarees',
				stop_url: 'https://shop.example/bn/offers?stop=mc_c1-sms',
			},
		});
	});

	it('sends the test in every language, with empty times and the home page when unset', async () => {
		const { sender, notifications } = messenger();
		const bare = event({ type: 'launch', startsAt: null, endsAt: null, linkHref: null, title: {}, message: {} });
		expect(await sender.test(bare, 'owner@sahatextile.com')).toBe(true);
		expect(notifications.send).toHaveBeenCalledTimes(2);
		expect(notifications.send).toHaveBeenLastCalledWith(
			expect.objectContaining({
				// A launch (a new collection) goes out as the new-collection announcement.
				templateKey: 'new_launch_announcement',
				category: 'transactional',
				variables: {
					title: '',
					message: '',
					when_line: '',
					link: 'https://shop.example/bn/',
					unsubscribe_url: 'https://shop.example/bn/offers',
				},
			}),
		);
		expect(await messenger(true, false).sender.test(event(), 'owner@sahatextile.com')).toBe(false);
		// One that did not go in one language is not a test that went.
		const refused = messenger();
		refused.notifications.send.mockResolvedValueOnce({ status: 'failed' });
		expect(await refused.sender.test(event(), 'owner@sahatextile.com')).toBe(false);
		expect(refused.notifications.send).toHaveBeenCalledTimes(2);
		// Every kind of event has its message: the rows Settings › Notifications lists.
		expect(EVENT_TEMPLATE_KEYS).toEqual({ sale: 'sale_announcement', launch: 'new_launch_announcement' });
	});
});

describe('shop reads of variants during a sale', () => {
	it('lays the sale price over every public read and passes admin reads and writes straight through', async () => {
		const h = harness();
		const created = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
		await h.events.save({ ...created, status: 'live' });
		await h.book.refresh();
		const inner = {
			...h.variantRepo,
			findById: vi.fn(async (id: string) => h.variants.find((row) => row.id === id) ?? null),
			listInStep: vi.fn(async (id: string) => h.variants.filter((row) => row.productId === id)),
		};
		const repo = new SaleAwareVariantRepository(inner as never, h.book);
		expect((await repo.findById('v_P3-A', 'public'))?.salePriceINR).toBe(1_600);
		expect((await repo.findById('v_P3-A', 'admin'))?.salePriceINR).toBeNull();
		expect(await repo.findById('missing', 'public')).toBeNull();
		expect((await repo.findBySku('P3-A', 'public'))?.salePriceINR).toBe(1_600);
		expect(await repo.findBySku('missing', 'public')).toBeNull();
		expect(await repo.findByOptionSelectionHash('p3', 'hash')).toBeNull();
		expect((await repo.listForProducts(['p3'], 'public'))[0]?.salePriceINR).toBe(1_600);
		expect((await repo.listInStep('p3', STEP))[0]?.salePriceINR).toBeNull();
		expect(inner.listInStep).toHaveBeenCalledWith('p3', STEP);
		const page = await repo.list({ audience: 'public' } as never);
		expect(page.items.find((row) => row.sku === 'P3-A')?.salePriceINR).toBe(1_600);
		await repo.saveMany([]);
		await repo.deleteById('v_P3-A');
		expect(h.variantRepo.saveMany).toHaveBeenCalled();
		expect(h.variantRepo.deleteById).toHaveBeenCalledWith('v_P3-A', undefined);
		await repo.deleteForProduct('p3');
		expect(h.variantRepo.deleteForProduct).toHaveBeenCalledWith('p3', undefined);
	});
});

describe('the sale price book', () => {
	it('reads again behind the first price past its age, and keeps the last good book when a read fails', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const h = harness();
			await h.book.refresh();
			const created = await h.events.save(
				ShopEvent.parse({
					...(await h.admin.create(saleBody(Date.now() - HOUR, Date.now() + HOUR), null)),
					status: 'live',
				}),
			);
			const listed = vi.spyOn(h.events, 'listPublished');
			// The admin's own save already told this copy; a sale written behind its back waits for the book's age.
			await h.book.refresh();
			await h.events.save({ ...created, sale: { ...created.sale, products: [] } });
			expect(h.book.priceFor(variant('p3', 'P3-A', 2_000))?.saleINR).toBe(1_600);
			const reads = listed.mock.calls.length;
			expect(h.book.priceFor(variant('p3', 'P3-A', 2_000))?.saleINR).toBe(1_600);
			expect(listed.mock.calls.length).toBe(reads);
			vi.setSystemTime(Date.now() + SALE_BOOK_MAX_AGE_MS);
			h.book.priceFor(variant('p3', 'P3-A', 2_000));
			await vi.waitFor(() => expect(listed.mock.calls.length).toBe(reads + 1));
		} finally {
			vi.useRealTimers();
		}
		const h = harness();
		const created = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
		await h.events.save({ ...created, status: 'live' });
		await h.book.refresh();
		vi.spyOn(h.events, 'listPublished').mockRejectedValueOnce(new Error('down'));
		vi.spyOn(h.events, 'listPublished').mockRejectedValueOnce('down');
		await h.book.refresh();
		await h.book.refresh();
		expect(h.book.priceFor(variant('p3', 'P3-A', 2_000))?.saleINR).toBe(1_600);
	});

	it('is read again in every API copy when one copy changes a sale (N-11)', async () => {
		const h = harness();
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		const book = (signals: ChangeSignals) =>
			new SalePriceBook(h.events, h.productRepo as never, h.categoryRepo as never, signals);
		const [here, there] = [book(a.signals), book(b.signals)];
		a.signals.start();
		b.signals.start();
		try {
			await Promise.all([here.refresh(), there.refresh()]);
			expect(there.priceFor(variant('p3', 'P3-A', 2_000))).toBeNull();
			const created = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
			await h.events.save({ ...created, status: 'live' });
			await here.changed();
			expect(here.priceFor(variant('p3', 'P3-A', 2_000))?.saleINR).toBe(1_600);
			expect(a.records.versionsOf.get(SALE_PRICE_BOOK_TOPIC)).toBe(1);
			// Copy B never saw the save: the change record makes it read the book again at once.
			await vi.waitFor(() => expect(there.priceFor(variant('p3', 'P3-A', 2_000))?.saleINR).toBe(1_600));
		} finally {
			await Promise.all([a.signals.stop(), b.signals.stop()]);
		}
	});

	it('reads every page of a category, uses the lowest of two sales, and knows a product with none', async () => {
		const h = harness();
		const list = h.productRepo.list;
		h.productRepo.list = vi.fn(async (filter: { categoryIds?: string[]; page: number }) => {
			const page = await list({ ...filter, page: 1 });
			return { ...page, items: filter.page === 1 ? page.items.slice(0, 1) : page.items.slice(1), total: 1_000 };
		}) as never;
		const first = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
		await h.events.save({ ...first, status: 'live' });
		const second = await h.admin.create(
			{
				...saleBody(h.now - HOUR, h.now + 2 * HOUR),
				sale: {
					categories: [],
					tags: [],
					products: [{ productId: 'p3', rule: { kind: 'fixed', value: 1_000, skuPrices: {} } }],
					includeSets: false,
				},
			},
			null,
		);
		await h.events.save({ ...second, status: 'live' });
		await h.book.refresh();
		expect(h.book.priceFor(variant('p3', 'P3-A', 2_000))).toMatchObject({ saleINR: 1_000, eventId: second.id });
		expect(h.book.priceFor(variant('p1', 'P1-A', 5_000))?.saleINR).toBe(4_000);
		expect(h.book.endsAtFor('p3')).toBe(new Date(h.now + HOUR).toISOString());
		expect(h.book.endsAtFor('nothing')).toBeNull();
		// A product held back everywhere has no entry.
		expect(h.book.productsIn(first.id)).not.toContain('p2');
	});

	it('gives a set the rules of running sales only when their sets switch is on', async () => {
		const h = harness();
		const rule = { kind: 'percent' as const, value: 10, skuPrices: {} };
		const off = await h.admin.create(
			{
				...saleBody(h.now - HOUR, h.now + HOUR),
				sale: { categories: [], tags: [], products: [{ productId: 'p3', rule }], includeSets: false },
			},
			null,
		);
		await h.events.save({ ...off, status: 'live' });
		await h.book.refresh();
		expect(h.book.setRules('p3')).toEqual([]);
		expect(h.book.endsAtFor('p3', new Date(h.now), { isSet: true })).toBeNull();
		const on = await h.admin.create(
			{
				...saleBody(h.now - HOUR, h.now + HOUR),
				sale: { categories: [], tags: [], products: [{ productId: 'p3', rule }], includeSets: true },
			},
			null,
		);
		await h.events.save({ ...on, status: 'live' });
		await h.book.refresh();
		expect(h.book.setRules('p3')).toEqual([{ ...rule, eventId: on.id }]);
		expect(h.book.endsAtFor('p3', new Date(h.now), { isSet: true })).toBe(new Date(h.now + HOUR).toISOString());
		expect(h.book.setRules('p3', new Date(h.now + 2 * HOUR))).toEqual([]);
	});

	it('maps a category with no stored path to itself', () => {
		expect([...(descendants([{ id: 'solo', path: [] } as never]).get('solo') ?? [])]).toEqual(['solo']);
	});
});

describe('the event catalogue', () => {
	it('lists a launch with its readiness, a category’s products, and unknown items', async () => {
		const h = harness();
		h.products.set('t1', { ...product('t1', ['cat_new'], 'draft'), title: {} } as never);
		h.products.set('x1', product('x1', ['cat_new'], 'discontinued'));
		const created = await h.admin.create(
			launchBody(h, { categoryIds: ['cat_new'], tagIds: [], productIds: ['p1', 'gone'], heldProductIds: ['d1'] }),
			null,
		);
		const review = await h.admin.review(created.id);
		expect(review.items.map((row) => [row.productId, row.held, row.gaps.length])).toEqual([
			['d1', true, 0],
			['d2', false, 1],
			['t1', false, 0],
			['p1', false, 0],
		]);
		expect(review.items.find((row) => row.productId === 't1')?.title).toBe('T1');
		expect(review.problems.map((row) => row.code)).toEqual(expect.arrayContaining(['unknown_item', 'not_ready']));
		expect(await h.catalog.inCategories([])).toEqual([]);
		const products = await h.catalog.categoryProducts('cat_saree');
		expect(products.products.find((row) => row.productId === 'p1')?.skus).toEqual([
			{ sku: 'P1-A', normalINR: 5_000 },
			{ sku: 'P1-B', normalINR: 5_500 },
		]);
		expect(await h.admin.categoryProducts('cat_cotton')).toMatchObject({ categoryId: 'cat_cotton' });
		const sale = await h.admin.create(
			{
				...saleBody(h.now + HOUR, h.now + 2 * HOUR),
				sale: {
					categories: [
						{ categoryId: 'cat_gone', rule: { kind: 'percent', value: 10, skuPrices: {} }, exceptions: [] },
					],
					tags: [],
					products: [],
					includeSets: false,
				},
			},
			null,
		);
		expect(await h.catalog.unknownItems(sale)).toEqual([expect.objectContaining({ target: 'cat_gone' })]);
	});

	it('ignores other events that cannot clash, and leaves live placements alone', async () => {
		const h = harness();
		const mine = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		const later = await h.admin.create(saleBody(h.now + 3 * HOUR, h.now + 4 * HOUR), null);
		await h.events.save({ ...later, status: 'scheduled' });
		const launch = await h.admin.create(launchBody(h), null);
		await h.events.save({ ...launch, status: 'scheduled' });
		await h.events.save({ ...mine, status: 'scheduled' });
		expect(await h.catalog.overlaps(mine, ['p1', 'p3'])).toEqual([]);
		expect(await h.catalog.overlaps(launch, ['p1'])).toEqual([]);
		expect(await h.catalog.overlaps({ ...mine, endsAt: null }, ['p1'])).toEqual([]);
		h.placements.listForCategory = (async () => [
			{ id: 'plc_live', categoryId: 'cat_new', status: 'live' },
		]) as never;
		expect(await h.catalog.liveCategories(['cat_new'])).toEqual([]);
	});

	it('marks a SKU whose rule cannot apply as refused', async () => {
		const h = harness();
		const created = await h.admin.create(
			{
				...saleBody(h.now + HOUR, h.now + 2 * HOUR),
				sale: {
					includeSets: false,
					categories: [],
					tags: [],
					products: [{ productId: 'p3', rule: { kind: 'fixed', value: 5_000, skuPrices: {} } }],
				},
			},
			null,
		);
		const review = await h.admin.review(created.id);
		expect(review.prices).toEqual([
			expect.objectContaining({ sku: 'P3-A', saleINR: null, refused: true, source: 'product' }),
		]);
	});
});

describe('the admin service edges', () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});

	it('lists, refuses an unknown event, and records every change in the audit log', async () => {
		const log = audit();
		const admin = new EventsAdminService(
			h.events,
			config,
			h.catalog,
			h.clock,
			h.messenger as never,
			dateRulesCopy(),
			log as never,
		);
		const created = await admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), 'admin_1');
		expect((await admin.list({ page: 1, pageSize: 20, direction: 'desc' })).items).toHaveLength(1);
		await expect(admin.detail('nope')).rejects.toMatchObject({
			response: { issues: [{ code: 'event_not_found' }] },
		});
		await admin.remove(created.id, 'admin_1');
		expect(log.append.mock.calls.map(([entry]) => entry.action)).toEqual([
			'event.sale.create',
			'event.sale.delete',
		]);
	});

	it('keeps a scheduled event publishable on save, and moves a running sale’s end only forward', async () => {
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		await h.admin.publish(created.id, null);
		const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
		await expect(h.save(created.id, { ...body, title: { en: 'Puja Sale' } })).rejects.toBeInstanceOf(
			BadRequestException,
		);
		const poke = vi.spyOn(h.clock, 'poke');
		expect((await h.save(created.id, body)).status).toBe('scheduled');
		expect(poke).toHaveBeenCalled();

		await h.events.save({ ...(await h.admin.detail(created.id)), status: 'live' });
		await expect(h.save(created.id, { ...body, endsAt: null })).rejects.toBeInstanceOf(BadRequestException);
		await expect(
			h.save(created.id, { ...body, endsAt: new Date(h.now - HOUR).toISOString() }),
		).rejects.toBeInstanceOf(BadRequestException);
		const moved = await h.save(created.id, { ...body, endsAt: new Date(h.now + 5 * HOUR).toISOString() });
		expect(moved.endsAt).toBe(new Date(h.now + 5 * HOUR).toISOString());

		await h.events.save({ ...moved, status: 'ended' });
		await expect(h.save(created.id, body)).rejects.toMatchObject({
			response: { issues: [{ code: 'event_is_over' }] },
		});
		await expect(h.save(created.id, { ...body, name: ' ' })).rejects.toBeInstanceOf(BadRequestException);
	});

	describe('the times of an event (date rules, Q16)', () => {
		const DAY = 24 * HOUR;
		const times = (startsAt: number, endsAt: number) => saleBody(h.now + startsAt, h.now + endsAt);
		const codesOf = async (id: string) =>
			(await h.admin.publish(id, null)).problems.map(({ code, target }) => `${code}:${target}`);
		/** What a refused save says: which time, and why. */
		const saidOf = (saving: Promise<unknown>) =>
			saving.then(
				() => 'saved',
				(error: BadRequestException) =>
					(error.getResponse() as { issues: { code: string; path: string }[] }).issues.map(
						({ code, path }) => `${code}:${path}`,
					),
			);
		const published = async (startsAt: number, endsAt: number) => {
			const { id } = await h.admin.create(times(startsAt, endsAt), null);
			expect(await codesOf(id)).toEqual([]);
			return id;
		};

		it('lets a draft hold any time, and judges both when it is published', async () => {
			const { id } = await h.admin.create(times(-3 * DAY, -2 * DAY), null);
			expect(await codesOf(id)).toEqual(['start_passed:startsAt', 'end_passed:endsAt']);
			// An end before its start is no draft either: the save refuses it, as before.
			expect(await saidOf(h.save(id, times(2 * DAY, DAY)))).toEqual(['end_before_start:end_before_start,endsAt']);
			await h.save(id, times(DAY, 900 * DAY));
			const [far] = (await h.admin.publish(id, null)).problems;
			expect(far).toMatchObject({ code: 'too_far_ahead', target: 'endsAt' });
			expect(far?.detail).toMatch(/^\d{4}-\d{2}-\d{2}/);
		});

		it('publishes a start picked as now some minutes ago, and none older than an hour', async () => {
			const { id } = await h.admin.create(times(-2 * HOUR, DAY), null);
			expect(await codesOf(id)).toEqual(['start_passed:startsAt']);
			await h.save(id, times(-0.5 * HOUR, DAY));
			expect(await codesOf(id)).toEqual([]);
		});

		it('refuses a changed time of a published event in the calendar’s words, and leaves an unchanged one', async () => {
			const id = await published(100 * DAY, 200 * DAY);
			expect(await saidOf(h.save(id, times(-DAY, 200 * DAY)))).toEqual(['date_before_now:startsAt']);
			expect(await saidOf(h.save(id, times(100 * DAY, 900 * DAY)))).toEqual(['date_beyond_horizon:endsAt']);

			h.horizon.now = { horizonMonths: 1 };
			expect(await saidOf(h.save(id, { ...times(100 * DAY, 200 * DAY), name: 'Winter Sale' }))).toBe('saved');
			expect(await saidOf(h.save(id, times(100 * DAY, 201 * DAY)))).toEqual(['date_beyond_horizon:endsAt']);
			expect(await saidOf(h.save(id, times(2 * DAY, 3 * DAY)))).toBe('saved');
		});

		it('moves the end of a running sale within the same limits', async () => {
			const id = await published(HOUR, DAY);
			// It has been running for two days.
			const since = { startsAt: new Date(h.now - 2 * DAY).toISOString(), status: 'live' as const };
			await h.events.save({ ...(await h.admin.detail(id)), ...since });
			expect(await saidOf(h.save(id, times(-2 * DAY, -DAY)))).toEqual(['date_before_now:endsAt']);
			expect(await saidOf(h.save(id, times(-2 * DAY, 900 * DAY)))).toEqual(['date_beyond_horizon:endsAt']);
			expect(await saidOf(h.save(id, times(-2 * DAY, 2 * DAY)))).toBe('saved');
		});
	});

	it('keeps a launch without an end, and refuses Publish while a product is not ready', async () => {
		const created = await h.admin.create(launchBody(h), null);
		expect(created.endsAt).toBeNull();
		const saved = await h.save(created.id, {
			...launchBody(h),
			endsAt: new Date(h.now + 9 * HOUR).toISOString(),
		});
		expect(saved.endsAt).toBeNull();
		const result = await h.admin.publish(created.id, null);
		expect(result.problems.map((row) => row.code)).toEqual(['not_ready']);
	});

	it('names every product that is not ready when a scheduled launch is saved, each on its own', async () => {
		// One with both names, one whose Bengali name is missing and one with no name at all.
		h.products.set('d1', { ...product('d1', [], 'draft'), title: { en: 'Red saree', bn: 'লাল শাড়ি' } } as never);
		h.products.set('d3', { ...product('d3', [], 'draft'), title: { en: 'Blue saree' } } as never);
		h.products.set('d4', { ...product('d4', [], 'draft'), title: {} } as never);
		const body = launchBody(h, {
			categoryIds: [],
			tagIds: [],
			productIds: ['p1', 'd1', 'd3', 'd4'],
			heldProductIds: [],
		});
		const created = await h.admin.create(body, null);
		await h.events.save({ ...created, status: 'scheduled' });
		h.builder.gapsFor.mockResolvedValue([{ field: 'description', locale: 'bn' }]);
		const line = (target: string, message: string) => ({ path: ['not_ready', target], message, code: 'not_ready' });
		await expect(h.save(created.id, body)).rejects.toMatchObject({
			response: {
				message: 'event_refused',
				// The names the office uses on every list: the English one, and the SKU where there is none.
				issues: [line('d1', 'Red saree'), line('d3', 'Blue saree'), line('d4', 'D4')],
			},
		});
	});

	it('loses Publish and Unpublish races gracefully', async () => {
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		// Two people press Publish at once: one publishes, the other is told it is published.
		const both = await Promise.all([h.admin.publish(created.id, null), h.admin.publish(created.id, null)]);
		expect(both.map((one) => one.published).sort()).toEqual([false, true]);
		expect(both.find((one) => !one.published)?.problems).toEqual([expect.objectContaining({ code: 'not_draft' })]);
		await h.admin.unpublish(created.id, null);
		await expect(h.admin.unpublish(created.id, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'event_not_waiting' }] },
		});
		// Edited while Publish was checking it: checked again as it is now; edited every time, refused in words.
		const lost = vi.spyOn(h.events, 'transition').mockResolvedValueOnce(null);
		expect(await h.admin.publish(created.id, null)).toMatchObject({ published: true });
		await h.admin.unpublish(created.id, null);
		lost.mockResolvedValue(null);
		await expect(h.admin.publish(created.id, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'stale_revision' }] },
		});
	});

	it('cancels a launch without taking items back, ends a running sale now, and refuses both otherwise', async () => {
		const launch = await h.admin.create(launchBody(h), null);
		await expect(h.admin.cancel(launch.id, null)).rejects.toBeInstanceOf(BadRequestException);
		await h.events.save({ ...launch, status: 'scheduled' });
		expect((await h.admin.cancel(launch.id, null)).status).toBe('cancelled');

		const sale = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
		await expect(h.admin.endNow(sale.id, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'sale_not_running' }] },
		});
		await expect(h.admin.endNow(launch.id, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'sale_not_running' }] },
		});
		await h.events.save({ ...sale, status: 'live' });
		await h.book.refresh();
		const ended = await h.admin.endNow(sale.id, null);
		expect(ended.status).toBe('ended');
		expect(ended.saleRecord).not.toBeNull();
	});

	it('sends a test only to an admin with an email', async () => {
		const created = await h.admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), null);
		await expect(h.admin.sendTest(created.id, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'no_email_for_test' }] },
		});
		expect(await h.admin.sendTest(created.id, 'owner@sahatextile.com')).toEqual({ sent: true });
		expect(h.messenger.test).toHaveBeenCalledWith(
			expect.objectContaining({ id: created.id }),
			'owner@sahatextile.com',
		);
		h.messenger.test.mockResolvedValueOnce(false);
		expect(await h.admin.sendTest(created.id, 'owner@sahatextile.com')).toEqual({ sent: false });
	});
});

describe('the clock edges', () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});

	it('is the timed job event-clock in one copy a minute, and reads the sale prices as a start-up task', async () => {
		const cluster = clusterHarness();
		const tasks = new StartupTasks(
			new MemoryLeases(),
			new MemorySignals(),
			'copy-a',
			{ startupTasks: true },
			cluster.draining,
		);
		const clock = new EventClock(
			h.events,
			h.book,
			h.productRepo as never,
			h.catalog,
			h.builder as never,
			h.catalogService as never,
			null,
			null,
			cluster.jobs,
			tasks,
		);
		clock.onModuleInit();
		// Without the registry (a script) there is nothing to register with.
		h.clock.onModuleInit();
		expect(cluster.jobs.registered()).toEqual(['event-clock']);
		const read = vi.spyOn(h.book, 'refresh');
		await expect(tasks.runAll()).resolves.toEqual([{ name: 'sale-price-book', outcome: 'done', detail: '' }]);
		expect(read).toHaveBeenCalledTimes(1);
		const tick = vi.spyOn(clock, 'tick').mockResolvedValueOnce('1 started or ended');
		expect(await cluster.jobs.poll('event-clock')).toBe('ran');
		expect(tick).toHaveBeenCalledWith(expect.any(AbortSignal));
		expect(cluster.runs.rows).toEqual([
			expect.objectContaining({ job: 'event-clock', detail: '1 started or ended' }),
		]);
		const lease = cluster.leases.rows.get('event-clock');
		expect(lease?.nextRunAt?.getTime()).toBe((lease?.acquiredAt?.getTime() ?? 0) + EVENT_SWEEP_MS);
	});

	it('logs a failed pass, and waits inside its run for a start that falls before the next run', async () => {
		vi.spyOn(h.events, 'listPublished').mockRejectedValueOnce(new Error('down'));
		await h.clock.sweep();
		vi.spyOn(h.events, 'listPublished').mockRejectedValueOnce('down');
		expect(await h.clock.tick(new AbortController().signal)).toBeUndefined();
		const soon = await h.admin.create(saleBody(Date.now() + 200, Date.now() + HOUR), null);
		await h.events.save({ ...soon, status: 'scheduled' });
		const far = await h.admin.create(saleBody(Date.now() + 2 * EVENT_SWEEP_MS, Date.now() + HOUR), null);
		await h.events.save({ ...far, status: 'scheduled' });
		expect(await h.clock.tick(new AbortController().signal)).toBe('1 started or ended');
		expect(h.events.rows.get(soon.id)?.status).toBe('live');
		expect(h.events.rows.get(far.id)?.status).toBe('scheduled');
		// A run told to stop waits for nothing.
		const stopped = new AbortController();
		stopped.abort();
		const later = await h.admin.create(saleBody(Date.now() + 100, Date.now() + HOUR), null);
		await h.events.save({ ...later, status: 'scheduled' });
		expect(await h.clock.tick(stopped.signal)).toBeUndefined();
		expect(h.events.rows.get(later.id)?.status).toBe('scheduled');
		// A moment already due that the pass could not act on is left to the next run, not waited on.
		h.events.rows.delete(later.id);
		const due = await h.admin.create(saleBody(Date.now() - 1_000, Date.now() + HOUR), null);
		await h.events.save({ ...due, status: 'scheduled' });
		vi.spyOn(h.events, 'transition').mockResolvedValue(null);
		expect(await h.clock.tick(new AbortController().signal)).toBe('1 started or ended');
		h.events.rows.clear();
		expect(await h.clock.tick(new AbortController().signal)).toBeUndefined();
	});

	it('runs a step once when two servers race, skips missing products, and lists a crashed item', async () => {
		const launch = await h.admin.create(
			launchBody(h, { categoryIds: ['cat_new'], tagIds: [], productIds: ['gone', 'x1'], heldProductIds: [] }),
			null,
		);
		h.products.set('x1', product('x1', [], 'discontinued'));
		await h.events.save({ ...launch, status: 'scheduled' });
		vi.spyOn(h.events, 'transition').mockResolvedValueOnce(null);
		await h.clock.start(launch, new Date(h.now + HOUR));
		expect(h.events.rows.get(launch.id)?.status).toBe('scheduled');
		h.builder.goLive.mockRejectedValueOnce(new Error('boom'));
		h.builder.goLive.mockRejectedValueOnce('boom');
		await h.clock.start(launch, new Date(h.now + HOUR));
		const report = h.events.rows.get(launch.id)?.launchReport;
		expect(report?.failed.map((row) => row.productId)).toEqual(['d1', 'd2']);
		expect(report?.failed[0]?.gaps).toEqual([{ field: 'error', locale: null }]);

		const sale = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
		await h.events.save({ ...sale, status: 'live' });
		vi.spyOn(h.events, 'transition').mockResolvedValueOnce(null);
		await h.clock.end(sale, new Date(h.now + HOUR));
		expect(h.events.rows.get(sale.id)?.status).toBe('live');
	});

	it('goes on with a launch left half done, and leaves what went live or came off since its start', async () => {
		const at = (ms: number) => new Date(ms).toISOString();
		const [before, since] = [at(h.now - 48 * HOUR), at(h.now - HOUR / 2)];
		const put = (id: string, status: Product['status'], lifecycle: Partial<Product['lifecycle']> = {}) => {
			const made = product(id, [], status);
			h.products.set(id, { ...made, lifecycle: { ...made.lifecycle, ...lifecycle } });
		};
		put('launched', 'live', { liveAt: since });
		put('launched-then-off', 'disabled', { liveAt: before, disabledAt: since });
		put('waiting', 'draft', { liveAt: before, disabledAt: before });
		put('elsewhere', 'draft');
		put('live-by-hand', 'live', { liveAt: before });
		put('live-then-draft', 'draft', { liveAt: since });
		put('off-by-hand', 'disabled', { disabledAt: since });
		put('at-this-moment', 'draft');
		put('ended', 'discontinued');
		const productIds = [...h.products.keys()].filter((id) => !/^[pd]\d$/.test(id));
		const launch = await h.admin.create(launchBody(h), null);
		await h.events.save({
			...launch,
			status: 'live',
			startsAt: at(h.now - HOUR),
			startedAt: at(h.now - HOUR),
			launchList: {
				liveCategoryIds: ['cat_new'],
				productIds: [...productIds, 'gone'],
				liveProductIds: ['launched', 'launched-then-off'],
				skippedProductIds: ['p1'],
			},
		});
		const real = h.builder.goLive.getMockImplementation() as typeof h.builder.goLive;
		h.builder.goLive.mockImplementationOnce(real);
		// Another server puts the next one live first; somebody presses Go Live on the one after it.
		h.builder.goLive.mockImplementationOnce(async (id, actor, inStep) => {
			await h.events.noteLaunched(launch.id, id);
			return real(id, actor, inStep);
		});
		h.builder.goLive.mockImplementationOnce(async () => ({ live: true, gaps: [] }));
		await h.clock.sweep(new Date(h.now));
		expect(h.builder.goLive.mock.calls.map(([id]) => id)).toEqual(['waiting', 'elsewhere', 'at-this-moment']);
		expect(h.events.rows.get(launch.id)?.launchReport).toEqual({
			liveProductIds: ['launched', 'launched-then-off', 'waiting', 'elsewhere'],
			liveCategoryIds: ['cat_new'],
			skippedProductIds: ['p1', 'live-by-hand', 'at-this-moment'],
			failed: [],
		});
		await h.clock.sweep(new Date(h.now));
		expect(h.builder.goLive).toHaveBeenCalledTimes(3);
	});

	it('writes one line about a launch two servers went through', async () => {
		const log = audit();
		const clock = new EventClock(
			h.events,
			h.book,
			h.productRepo as never,
			h.catalog,
			h.builder as never,
			h.catalogService as never,
			null,
			log as never,
		);
		const launch = await h.admin.create(launchBody(h), null);
		await h.events.save({ ...launch, status: 'scheduled' });
		// The other server noted the report while this one was at its last product.
		vi.spyOn(h.events, 'noteLaunch').mockResolvedValueOnce(false);
		await clock.start(await h.admin.detail(launch.id), new Date(h.now + HOUR));
		expect(log.append.mock.calls.map(([entry]) => entry.action)).toEqual(['event.launch.start']);
	});

	it('leaves nothing behind for a launch that went away while its items went live', async () => {
		const log = audit();
		const clock = new EventClock(
			h.events,
			h.book,
			h.productRepo as never,
			h.catalog,
			h.builder as never,
			h.catalogService as never,
			null,
			log as never,
		);
		const launch = await h.admin.create(launchBody(h), null);
		await h.events.save({ ...launch, status: 'scheduled' });
		vi.spyOn(h.events, 'noteLaunched').mockImplementationOnce(async (id) => {
			h.events.rows.delete(id);
			return false;
		});
		await clock.start(await h.admin.detail(launch.id), new Date(h.now + HOUR));
		expect(log.append.mock.calls.map(([entry]) => entry.action)).toEqual(['event.launch.start']);
	});

	it('writes the edit log in the step of the change itself, in the office and by the clock', async () => {
		const context = { step: 1 };
		const steps: TransactionManagerPort = { withTransaction: (work) => work(context as never) };
		const opened = vi.spyOn(steps, 'withTransaction');
		const log = audit();
		const clock = new EventClock(
			h.events,
			h.book,
			h.productRepo as never,
			h.catalog,
			h.builder as never,
			h.catalogService as never,
			null,
			log as never,
			null,
			null,
			steps,
		);
		const admin = new EventsAdminService(
			h.events,
			config,
			h.catalog,
			clock,
			h.messenger as never,
			dateRulesCopy(),
			log as never,
			null,
			null,
			steps,
		);
		const sale = await admin.create(saleBody(h.now + HOUR, h.now + 2 * HOUR), 'admin_1');
		await h.events.save({ ...sale, status: 'scheduled' });
		await clock.start(await admin.detail(sale.id), new Date(h.now + HOUR));
		await admin.cancel(sale.id, 'admin_1');
		const launch = await admin.create(launchBody(h), 'admin_1');
		await h.events.save({ ...launch, status: 'scheduled' });
		await admin.cancel(launch.id, 'admin_1');
		expect(log.append.mock.calls.map(([entry]) => entry.action)).toEqual([
			'event.sale.create',
			'event.sale.start',
			// The clock's line, with how many products it reached, and the line of who asked.
			'event.sale.cancel',
			'event.sale.cancel',
			'event.launch.create',
			'event.launch.cancel',
		]);
		for (const call of log.append.mock.calls) expect(call).toEqual([expect.anything(), context]);
		// One each; a new sale and a new launch ask twice: the step of the form's key, which the event's own joins.
		expect(opened).toHaveBeenCalledTimes(7);
	});

	it('writes a record without order data, and audits the steps it runs', async () => {
		const log = audit();
		const clock = new EventClock(
			h.events,
			h.book,
			h.productRepo as never,
			h.catalog,
			h.builder as never,
			h.catalogService as never,
			null,
			log as never,
		);
		const sale = await h.admin.create(saleBody(h.now - HOUR, h.now + HOUR), null);
		await h.events.save({ ...sale, status: 'scheduled' });
		await clock.start(sale, new Date(h.now));
		await clock.end((await h.events.findById(sale.id)) as ShopEvent, new Date(h.now + HOUR));
		expect(h.events.rows.get(sale.id)?.saleRecord).toMatchObject({ orders: 0, unitsSold: 0 });
		expect(log.append.mock.calls.map(([entry]) => entry.action)).toEqual(['event.sale.start', 'event.sale.end']);
	});
});

describe('the shop’s event pictures', () => {
	it('sends the popup picture when shown, and nothing for a deleted one or without storage', async () => {
		const h = harness();
		const created = await h.admin.create(
			{ ...saleBody(h.now + HOUR, h.now + 2 * HOUR), popupAssetIds: ['asset_1'] },
			null,
		);
		await h.admin.publish(created.id, null);
		const asset = { id: 'asset_1', deletedAt: null, renditions: [], alt: {}, width: 1200, height: 1600 };
		const media = { findById: vi.fn(async () => asset) };
		const storage = { getUrl: vi.fn((key: string) => `https://cdn.example.com/${key}`) };
		const shop = new EventsPublicService(h.events, media as never, storage as never);
		const shown = await shop.list('en', new Date(h.now));
		expect(media.findById).toHaveBeenCalledWith('asset_1');
		expect(shown.items[0]).toHaveProperty('popupImages');
		media.findById.mockResolvedValueOnce({ ...asset, deletedAt: '2026-11-01T00:00:00.000Z' } as never);
		expect((await shop.list('en', new Date(h.now))).items[0]?.popupImages).toEqual([]);
		media.findById.mockResolvedValueOnce(null as never);
		expect((await shop.list('en', new Date(h.now))).items[0]?.popupImages).toEqual([]);
		expect(
			(await new EventsPublicService(h.events, media as never, null).list('en', new Date(h.now))).items[0]
				?.popupImages,
		).toEqual([]);
		await h.events.save({ ...(await h.admin.detail(created.id)), showPopup: false });
		expect((await new EventsPublicService(h.events).list('en', new Date(h.now))).items[0]?.popupImages).toEqual([]);
		const link = await h.admin.previewLink(created.id);
		expect((await shop.preview(link.token, 'en', new Date(h.now))).items).toHaveLength(1);
		await h.events.save({ ...(await h.admin.detail(created.id)), showPopup: true });
		expect((await shop.preview(link.token, 'en', new Date(h.now))).items).toHaveLength(1);
		await h.events.save({ ...(await h.admin.detail(created.id)), endsAt: new Date(h.now - 1).toISOString() });
		expect((await shop.preview(link.token, 'en', new Date(h.now))).items).toHaveLength(0);
	});
});

describe('the remaining event branches', () => {
	it('skips categories missing from the tree, reads every page, and lists products picked twice once', async () => {
		const h = harness();
		h.products.set('g1', product('g1', ['cat_ghost']));
		const list = h.productRepo.list;
		h.productRepo.list = vi.fn(async (filter: { categoryIds?: string[]; page: number }) => {
			const page = await list({ ...filter, page: 1 });
			return {
				...page,
				items: filter.page <= page.items.length ? [page.items[filter.page - 1]] : [],
				total: 1_000,
			};
		}) as never;
		const sale = await h.admin.create(
			{
				...saleBody(h.now + HOUR, h.now + 2 * HOUR),
				sale: {
					includeSets: false,
					categories: [
						{
							categoryId: 'cat_ghost',
							rule: { kind: 'percent', value: 10, skuPrices: {} },
							exceptions: [],
						},
					],
					tags: [],
					products: [],
				},
			},
			null,
		);
		h.variants.push(variant('g1', 'G1-A', 3_000));
		expect(await h.catalog.salePrices(sale)).toEqual([
			expect.objectContaining({ productId: 'g1', saleINR: null, source: 'held', refused: false }),
		]);
		await h.events.save({ ...sale, status: 'live', startsAt: new Date(h.now - HOUR).toISOString() });
		await h.book.refresh();
		expect(h.book.priceFor(variant('g1', 'G1-A', 3_000))).toBeNull();

		const launch = await h.admin.create(
			launchBody(h, { categoryIds: ['cat_new'], tagIds: [], productIds: ['d1'], heldProductIds: [] }),
			null,
		);
		expect((await h.catalog.launchTargets(launch)).map((row) => row.product.id)).toEqual(['d1', 'd2']);
		h.placements.listForCategory = (async () => [
			{ id: 'plc_a', categoryId: 'cat_new', status: 'draft' },
			{ id: 'plc_b', categoryId: 'cat_new', status: 'draft' },
		]) as never;
		expect(await h.catalog.liveCategories(['cat_new'])).toEqual(['cat_new']);
		await h.events.save({ ...launch, status: 'scheduled' });
		await h.clock.start(launch, new Date(h.now + HOUR));
		expect(h.events.rows.get(launch.id)?.launchReport?.liveProductIds).toEqual(['d1']);
	});

	it('finds no clash with a sale on other products, and keeps the better of two prices', async () => {
		const h = harness();
		const other = await h.admin.create(
			{
				...saleBody(h.now + HOUR, h.now + 2 * HOUR),
				sale: {
					includeSets: false,
					categories: [],
					tags: [],
					products: [
						{ productId: 'p1', rule: { kind: 'percent', value: 50, skuPrices: {} } },
						{ productId: 'p3', rule: { kind: 'fixed', value: 9_000, skuPrices: {} } },
					],
				},
			},
			null,
		);
		await h.events.save({ ...other, status: 'live', startsAt: new Date(h.now - HOUR).toISOString() });
		const mine = await h.admin.create(saleBody(h.now - HOUR / 2, h.now + 2 * HOUR), null);
		expect((await h.catalog.overlaps(mine, ['p3'])).map((row) => row.target)).toEqual(['p3']);
		expect(await h.catalog.overlaps(mine, ['p2'])).toEqual([]);
		await h.events.save({ ...mine, status: 'live' });
		await h.book.refresh();
		// p1: 50% off in one sale beats 20% off in the other; p3's fixed 9,000 can't apply, so 1,600 stays.
		expect(h.book.priceFor(variant('p1', 'P1-A', 5_000))?.saleINR).toBe(2_500);
		expect(h.book.priceFor(variant('p3', 'P3-A', 2_000))?.saleINR).toBe(1_600);
		expect(h.book.productsIn(other.id)).toEqual(expect.arrayContaining(['p1', 'p3']));
		expect(h.book.productsIn(other.id)).not.toContain('p2');
	});

	it('reviews a published event without problems', async () => {
		const h = harness();
		{
			const later = await h.admin.create(saleBody(Date.now() + 30_000, Date.now() + HOUR), null);
			await h.events.save({ ...later, status: 'scheduled' });
			await h.clock.sweep();
			const review = await h.admin.review(later.id);
			expect(review.problems).toEqual([]);
		}
	});

	it('leaves out a published sale already past its end, and resolves a picture through storage', async () => {
		const h = harness();
		const created = await h.admin.create(
			{ ...saleBody(h.now + HOUR, h.now + 2 * HOUR), popupAssetIds: ['asset_1'] },
			null,
		);
		await h.admin.publish(created.id, null);
		const asset = {
			id: 'asset_1',
			visibility: 'public',
			width: 1200,
			height: 1600,
			dominantColor: null,
			thumbHash: null,
			deletedAt: null,
			text: { alt: { en: 'Red silk saree' } },
			derivatives: [{ role: 'banner', storageKey: 'banner/a.webp', width: 1200, height: 1600, format: 'webp' }],
		};
		const shop = new EventsPublicService(
			h.events,
			{ findById: async () => asset } as never,
			{
				getUrl: (key: string) => `https://cdn.example.com/${key}`,
			} as never,
		);
		const shown = await shop.list('en', new Date(h.now));
		expect(shown.items[0]?.popupImages[0]?.roles['banner']?.[0]?.url).toBe('https://cdn.example.com/banner/a.webp');
		expect((await shop.list('en', new Date(h.now + 3 * HOUR))).items).toEqual([]);
	});
});

/** A sale, a launch and their screens by tag (owner, 2026-12-25: a tag counts as a category does). */
describe('items chosen by tag', () => {
	const bySlow = { tagId: 'ptag_slow', rule: { kind: 'percent' as const, value: 10, skuPrices: {} }, exceptions: [] };
	const retag = (h: ReturnType<typeof harness>, id: string, tags: string[]) =>
		h.products.set(id, { ...(h.products.get(id) as Product), tags });

	it('prices what carries the tag now: one that gets it joins the running sale, one that loses it leaves', async () => {
		const h = harness();
		retag(h, 'p3', ['ptag_slow']);
		const body = {
			...saleBody(h.now - HOUR, h.now + HOUR),
			sale: { categories: [], tags: [bySlow], products: [], includeSets: false },
		};
		const made = await h.admin.create(body, null);
		await h.events.save({ ...made, status: 'live' });
		const prices = async () => {
			await h.book.refresh();
			return h.variants.map((row) => h.book.priceFor(row, new Date(h.now))?.saleINR ?? null);
		};
		expect(await prices()).toEqual([null, null, null, 1_800]);
		retag(h, 'p2', ['ptag_other', 'ptag_slow']);
		expect(await prices()).toEqual([null, null, 9_000, 1_800]);
		retag(h, 'p3', []);
		expect(await prices()).toEqual([null, null, 9_000, null]);
		expect((await h.admin.tagProducts('ptag_slow')).products.map((row) => row.sku)).toEqual(['P2']);
	});

	it('names in Review the line that gives the price, where a category and a tag both reach the product', async () => {
		const h = harness();
		retag(h, 'p3', ['ptag_slow']);
		const review = async (value: number) => {
			const body = saleBody(h.now + HOUR, h.now + 2 * HOUR);
			const tags = [{ ...bySlow, rule: { ...bySlow.rule, value } }];
			const { id } = await h.admin.create({ ...body, sale: { ...body.sale, tags } }, null);
			const row = (await h.admin.review(id)).prices.find((price) => price.sku === 'P3-A');
			return [row?.saleINR, row?.source, row?.categoryId, row?.tagId];
		};
		// The category takes ₹ 400 off ₹ 2,000.
		expect(await review(10)).toEqual([1_600, 'category', 'cat_cotton', null]);
		expect(await review(30)).toEqual([1_400, 'tag', null, 'ptag_slow']);
	});

	it('puts the tagged drafts live at the launch’s start, a held one left out', async () => {
		const h = harness();
		retag(h, 'd1', ['ptag_new']);
		retag(h, 'd2', ['ptag_new']);
		const launch = { categoryIds: [], tagIds: ['ptag_new'], productIds: [], heldProductIds: ['d2'] };
		const made = await h.admin.create(launchBody(h, launch), null);
		expect((await h.admin.review(made.id)).items.map((row) => [row.productId, row.tagId, row.held])).toEqual([
			['d1', 'ptag_new', false],
			['d2', 'ptag_new', true],
		]);
		const armed = await h.events.save({ ...made, status: 'scheduled' });
		await h.clock.start(armed, new Date(h.now + HOUR));
		retag(h, 'p1', ['ptag_new']);
		expect((await h.admin.detail(made.id)).launchReport?.liveProductIds).toEqual(['d1']);
	});
});

describe('the sale price book’s membership', () => {
	it('names only the products each sale touches, past a category missing from the tree', async () => {
		const h = harness();
		const rule = { kind: 'percent' as const, value: 10, skuPrices: {} };
		const first = await h.admin.create(
			{
				...saleBody(h.now - HOUR, h.now + HOUR),
				sale: {
					includeSets: false,
					categories: [
						{ categoryId: 'cat_silk', rule, exceptions: [] },
						{ categoryId: 'cat_ghost', rule, exceptions: [] },
					],
					tags: [],
					products: [],
				},
			},
			null,
		);
		const second = await h.admin.create(
			{
				...saleBody(h.now - HOUR, h.now + HOUR),
				sale: { categories: [], tags: [], products: [{ productId: 'p3', rule }], includeSets: false },
			},
			null,
		);
		await h.events.save({ ...first, status: 'live' });
		await h.events.save({ ...second, status: 'live' });
		await h.book.refresh();
		expect(h.book.productsIn(first.id)).toEqual(['p1']);
		expect(h.book.productsIn(second.id)).toEqual(['p3']);
	});
});

describe('several popup pictures', () => {
	it('sends them in order, skipping one that is missing, with the chosen side', async () => {
		const h = harness();
		const created = await h.admin.create(
			{
				...saleBody(h.now + HOUR, h.now + 2 * HOUR),
				popupAssetIds: ['a1', 'gone', 'a2'],
				imageVersions: { a2: 'phone_banner_4x5.crop', elsewhere: 'x.y' },
				popupImageSide: 'left',
			},
			null,
		);
		await h.admin.publish(created.id, null);
		const asset = (id: string) => ({
			id,
			visibility: 'public',
			width: 1200,
			height: 1600,
			dominantColor: null,
			thumbHash: null,
			deletedAt: null,
			text: { alt: {} },
			derivatives: [
				{ role: 'banner', storageKey: `${id}.webp`, width: 1200, height: 1600, format: 'image/webp' },
			],
		});
		const media = { findById: vi.fn(async (id: string) => (id === 'gone' ? null : asset(id))) };
		const shop = new EventsPublicService(
			h.events,
			media as never,
			{ getUrl: (key: string) => `https://cdn/${key}` } as never,
		);
		const [shown] = (await shop.list('en', new Date(h.now))).items;
		expect(shown?.popupImages.map((image) => image.assetId)).toEqual(['a1', 'a2']);
		expect(shown?.popupImageSide).toBe('left');
		expect((await h.admin.detail(created.id)).popupAssetIds).toEqual(['a1', 'gone', 'a2']);
		// Only its own pictures keep a stored version (R4-1, media step 4d).
		expect((await h.admin.detail(created.id)).imageVersions).toEqual({ a2: 'phone_banner_4x5.crop' });
	});
});
