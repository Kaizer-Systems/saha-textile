import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	MongoProductRepository,
	MongoProductTagRepository,
	MongoProductVariantRepository,
	MongoReviewRepository,
	MongoSearchOutboxRepository,
	MongoShopEventRepository,
	MongoTransactionManager,
	ProductModel,
	ProductVariantModel,
	ReviewModel,
	SearchOutboxModel,
	SearchRequestListModel,
	SearchTermModel,
	ShopEventModel,
	SiteSettingModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminCategoryWrite,
	Product,
	ProductVariant,
	type SaleRule,
	ShopEvent,
	ShopEventUpdate,
} from '@saha-textile/contracts';
import type { SearchEntry, StockMovementPort, TransactionContext } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogService } from '../src/catalog/catalog.service';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { ProductTagsService } from '../src/catalog/product-tags.service';
import { SearchTermsService } from '../src/catalog/search-terms.service';
import { StorefrontSettingsService } from '../src/catalog/storefront-settings.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { EventClock } from '../src/events/event-clock';
import { EventsAdminService } from '../src/events/events-admin.service';
import { STOCK_MOVEMENT } from '../src/infra/tokens';
import { LanguageStore } from '../src/languages/language-store';
import { ReviewsService } from '../src/media/reviews.service';
import { listingDocument } from '../src/search/listing-document';
import type { MeilisearchSearch } from '../src/search/meilisearch-search';
import { drainSearchQueue, nightlySearchCheck, prepareSearchIndex } from '../src/search/search-release';
import { composeBundleStockSync } from '../src/worker/bundle-stock-sync';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';

/**
 * What a product's search entry copies from elsewhere follows its source, on the whole API and a real replica set. The
 * worker's own passes run here; only the search server is a stand-in, which keeps the last document it was sent. The API
 * itself has no search server here, as if it stopped right after each save: what reaches search was asked for in the
 * step of the change.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/search-follows-replica-set.test.ts
 */
const DATABASE = 'saha_textile_search_follows_test';
const DAY_MS = 86_400_000;
const off = (value: number): SaleRule => ({ kind: 'percent', value, skuPrices: {} });
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

type Document = ReturnType<typeof listingDocument>;

/** One search server, as the worker knows it: what it was sent last for each product, and the synonyms it has. */
function searchServer() {
	const documents = new Map<string, Document>();
	const synonyms = vi.fn(
		async (_words: Readonly<Record<string, readonly string[]>>, _copies?: string[]) => undefined,
	);
	const write = (entries: readonly SearchEntry[]) => {
		for (const entry of entries) documents.set(entry.product.id, listingDocument(entry, ['en', 'bn']));
	};
	const server = {
		documents,
		synonyms,
		index: 'products_test',
		copies: [{ name: 'one' }],
		copyNames: ['one'],
		copyStates: async () => ({ one: 'missing' }),
		applyChanges: async (entries: readonly SearchEntry[], removed: readonly string[]) => {
			write(entries);
			for (const id of removed) documents.delete(id);
		},
		updateSynonyms: synonyms,
		rebuildCopies: async (pages: AsyncIterable<readonly SearchEntry[]>, copies: string[]) => {
			documents.clear();
			for await (const page of pages) write(page);
			return copies;
		},
		buildRecord: async () => null,
		indexedIds: async function* () {
			yield [...documents.keys()];
		},
		indexedAmong: async (ids: readonly string[]) => ids.filter((id) => documents.has(id)),
	};
	return { ...server, search: server as unknown as MeilisearchSearch };
}

describe.skipIf(!canRun())('a search entry follows what it copies', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let server: ReturnType<typeof searchServer>;
	const events = new MongoShopEventRepository();
	const products = new MongoProductRepository();
	const stockSync = composeBundleStockSync();

	/**
	 * The worker's pass over the queue, as its timed job runs it: the sets' stock first, then search. The API tried once
	 * itself, right after the save, and found no search server; the time of the next try has come.
	 */
	const workerPass = async () => {
		await stockSync();
		await SearchOutboxModel.updateMany({ doneAt: null }, { $set: { nextAttemptAt: new Date() } });
		return drainSearchQueue(server.search);
	};
	const priceInSearch = (id: string) => server.documents.get(id)?.minINR;
	const wordsInSearch = (id: string) => server.documents.get(id)?.searchTerms;
	/** The products waiting for the worker. */
	const waiting = async () =>
		(await SearchOutboxModel.find({ doneAt: null }).sort({ _id: 1 }).lean()).map((row) => row._id);

	const sale = (id: string, over: object = {}) =>
		ShopEvent.parse({
			id,
			type: 'sale',
			name: id,
			title: { en: id, bn: id },
			status: 'live',
			startsAt: inDays(-1),
			endsAt: inDays(1),
			sale: { categories: [], tags: [], products: [{ productId: 'p_saree', rule: off(20) }], includeSets: false },
			...over,
		});
	/** One piece sold: what a stock movement asks of search is written in its own step. */
	const sellOne = (id: string, context?: TransactionContext) =>
		app.get<StockMovementPort>(STOCK_MOVEMENT, { strict: false }).move(
			{
				variantId: `v_${id}`,
				productId: id,
				quantityDelta: -1,
				heldDelta: 0,
				source: 'order_placed',
				reasonCode: null,
				note: null,
				referenceType: 'order',
				referenceId: 'o_1',
				referenceNumber: null,
				actorUserId: OWNER_ID,
				approverUserId: null,
				at: new Date().toISOString(),
			},
			context,
		);

	beforeAll(async () => {
		// Where the tests run may have a search server (CI's has): this API is told of none.
		for (const name of ['MEILISEARCH_HOST', 'MEILISEARCH_HOSTS']) vi.stubEnv(name, '');
		app = await bootOn(DATABASE);
		vi.unstubAllEnvs();
		// Settings › Languages writes its first rows when it is first read: before the tests, not inside a refused save.
		await service(app, LanguageStore).refresh();
		for (const [id, priceINR] of [
			['p_saree', 2_000],
			['p_shawl', 1_500],
		] as const) {
			await products.save(
				Product.parse({
					id,
					type: 'simple',
					sku: `SKU-${id}`,
					title: { en: id },
					slug: id.replaceAll('_', '-'),
					basePriceINR: priceINR,
					status: 'live',
				}),
			);
			await new MongoProductVariantRepository().save(
				ProductVariant.parse({
					id: `v_${id}`,
					productId: id,
					sku: `SKU-${id}`,
					status: 'live',
					optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
					optionSelectionHash: 'base',
					isBaseVariant: true,
					priceINR,
					stock: { tracked: true, quantity: 50, held: 0 },
				}),
			);
		}
	}, 120_000);

	beforeEach(async () => {
		await Promise.all([
			ShopEventModel.deleteMany({}),
			SearchOutboxModel.deleteMany({}),
			SearchRequestListModel.deleteMany({}),
			SearchTermModel.deleteMany({}),
			SiteSettingModel.deleteMany({}),
			ReviewModel.deleteMany({}),
		]);
		await ProductModel.updateMany({}, { $set: { tags: [] } });
		server = searchServer();
		await prepareSearchIndex(server.search, { release: false });
	});

	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	describe('the price of a running sale, written by the worker', () => {
		it('stays when a piece is sold, after the nightly check and after a rebuild, and goes when the sale is over', async () => {
			expect([priceInSearch('p_saree'), priceInSearch('p_shawl')]).toEqual([2_000, 1_500]);
			await events.create(sale('evt_puja'));
			await sellOne('p_saree');
			await sellOne('p_shawl');
			await workerPass();
			expect([priceInSearch('p_saree'), priceInSearch('p_shawl')]).toEqual([1_600, 1_500]);

			// Every product changed in the last day is sent again by the nightly check.
			await nightlySearchCheck(server.search);
			expect(await waiting()).toEqual(['p_saree', 'p_shawl']);
			server.documents.clear();
			await workerPass();
			expect(priceInSearch('p_saree')).toBe(1_600);

			await prepareSearchIndex(server.search, { release: false });
			expect(priceInSearch('p_saree')).toBe(1_600);

			await ShopEventModel.updateOne({ _id: 'evt_puja' }, { $set: { endsAt: new Date(Date.now() - 1_000) } });
			await sellOne('p_saree');
			await workerPass();
			expect(priceInSearch('p_saree')).toBe(2_000);
		});

		it('is asked for with the start and with the end, each in its own step', async () => {
			const due = await events.create(sale('evt_due', { status: 'scheduled' }));
			await oneWithItsLine('event.sale.start', () => service(app, EventClock).start(due));
			expect(await waiting()).toEqual(['p_saree']);
			await workerPass();
			expect(priceInSearch('p_saree')).toBe(1_600);

			const running = (await events.findById('evt_due')) as ShopEvent;
			const over = new Date(Date.now() - 1_000).toISOString();
			await ShopEventModel.updateOne({ _id: 'evt_due' }, { $set: { endsAt: new Date(over) } });
			await oneWithItsLine('event.sale.end', () => service(app, EventClock).end({ ...running, endsAt: over }));
			expect(await waiting()).toEqual(['p_saree']);
			await workerPass();
			expect(priceInSearch('p_saree')).toBe(2_000);
		});

		it('goes when the sale is cancelled', async () => {
			await events.create(sale('evt_called_off'));
			await sellOne('p_saree');
			await workerPass();
			expect(priceInSearch('p_saree')).toBe(1_600);
			await service(app, EventsAdminService).cancel('evt_called_off', OWNER_ID);
			expect(await waiting()).toEqual(['p_saree']);
			await workerPass();
			expect(priceInSearch('p_saree')).toBe(2_000);
		});

		it('follows a change of the running sale: the products it had, and the ones it has now', async () => {
			const event = await events.create(sale('evt_changed'));
			await sellOne('p_saree');
			await workerPass();
			const moved = ShopEventUpdate.parse({
				...event,
				sale: { ...event.sale, products: [{ productId: 'p_shawl', rule: off(10) }] },
			});
			await oneWithItsLine('event.sale.save', () =>
				service(app, EventsAdminService).update('evt_changed', moved, OWNER_ID),
			);
			expect(await waiting()).toEqual(['p_saree', 'p_shawl']);
			await workerPass();
			expect([priceInSearch('p_saree'), priceInSearch('p_shawl')]).toEqual([2_000, 1_350]);
		});

		it('follows a tag that puts a product in the sale, and one that takes it out', async () => {
			await new MongoProductTagRepository().save(
				{ id: 'tag_puja', name: 'Puja', description: '', revision: 0 },
				null,
			);
			const tagged = { categories: [], tags: [{ tagId: 'tag_puja', rule: off(10), exceptions: [] }] };
			await events.create(sale('evt_tagged', { sale: { ...tagged, products: [], includeSets: false } }));
			const change = (putOn: string[], takeOff: string[]) =>
				service(app, ProductTagsService).change({ ids: ['p_shawl'], putOn, takeOff, dryRun: false }, OWNER_ID);
			await oneWithItsLine('catalog.product_tag.bulk', () => change(['tag_puja'], []));
			expect(await waiting()).toEqual(['p_shawl']);
			await workerPass();
			expect(priceInSearch('p_shawl')).toBe(1_350);
			await change([], ['tag_puja']);
			await workerPass();
			expect(priceInSearch('p_shawl')).toBe(1_500);
		});
	});

	describe('a sale over more products than a step writes rows for', () => {
		const COUNT = 620;
		const ids = Array.from({ length: COUNT }, (_, at) => `p_many_${String(at).padStart(3, '0')}`);
		const stats = () => new MongoSearchOutboxRepository().stats();
		/** Work that starts outside any step when it is let go, as another request does, and is waited for. */
		const besides = <T>(work: () => Promise<T>) => {
			let start = (): void => undefined;
			const done = new Promise<void>((free) => (start = free)).then(work);
			return () => {
				start();
				return done;
			};
		};
		const saleOverAll = () =>
			events.create(
				sale('evt_all', {
					status: 'scheduled',
					sale: {
						categories: [],
						tags: [],
						products: ids.map((productId) => ({ productId, rule: off(20) })),
						includeSets: false,
					},
				}),
			);
		/** An order of one piece, placed in a step of its own. */
		const order = (id: string) => new MongoTransactionManager().withTransaction((context) => sellOne(id, context));
		const realOrder = MongoSearchOutboxRepository.prototype.requestStockMoved;
		/** How often the sale's step and the orders' steps ran: more than once each is a step that had to try again. */
		const runs = () => ({
			sale: vi.spyOn(service(app, CatalogService), 'askForSearch'),
			orders: vi.spyOn(MongoSearchOutboxRepository.prototype, 'requestStockMoved'),
		});
		const isLive = async () => expect((await events.findById('evt_all'))?.status).toBe('live');
		const [first, second] = ids as [string, string];

		beforeAll(async () => {
			const variants = new MongoProductVariantRepository();
			for (let from = 0; from < COUNT; from += 100)
				await Promise.all(
					ids.slice(from, from + 100).map(async (id) => {
						await products.save(
							Product.parse({
								id,
								type: 'simple',
								sku: `SKU-${id}`,
								title: { en: id },
								slug: id.replaceAll('_', '-'),
								basePriceINR: 1_000,
								status: 'live',
							}),
						);
						await variants.save(
							ProductVariant.parse({
								id: `v_${id}`,
								productId: id,
								sku: `SKU-${id}`,
								status: 'live',
								optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
								optionSelectionHash: 'base',
								isBaseVariant: true,
								priceINR: 1_000,
								stock: { tracked: true, quantity: 50, held: 0 },
							}),
						);
					}),
				);
		}, 120_000);

		afterAll(async () => {
			await ProductModel.deleteMany({ _id: { $in: ids } });
			await ProductVariantModel.deleteMany({ productId: { $in: ids } });
		});

		it('starts at the first try while orders take pieces of them, and the orders go through at theirs', async () => {
			const due = await saleOverAll();
			const { sale: started, orders } = runs();
			const twoOrders = besides(() => Promise.all([order(first), order(second)]));
			started.mockImplementationOnce(async (productIds) => {
				await CatalogService.prototype.askForSearch.call(service(app, CatalogService), productIds);
				// Every product is asked for and the sale's step is still open when the orders come in.
				await twoOrders();
			});
			await service(app, EventClock).start(due);
			await isLive();
			expect([started.mock.calls.length, orders.mock.calls.length]).toEqual([1, 2]);
			// The first few hundred were tried at once, all of them wait in the list: the operations page counts both.
			expect(await waiting()).toEqual(ids.slice(0, 200));
			expect(await stats()).toMatchObject({ waiting: COUNT + 200, oldestWaitingAt: expect.any(Date) });

			// One pass of the worker writes every price, also when two run at once.
			const passes = await Promise.all([workerPass(), workerPass()]);
			expect(passes.map(({ failed }) => failed)).toEqual([0, 0]);
			expect(ids.filter((id) => priceInSearch(id) !== 800)).toEqual([]);
			expect(await stats()).toMatchObject({ waiting: 0 });
		});

		it('starts while an order of one of them is still open, and neither has to try again', async () => {
			const due = await saleOverAll();
			const { sale: started, orders } = runs();
			let starting: Promise<void> | undefined;
			const start = besides(async () => {
				starting = service(app, EventClock).start(due);
				await vi.waitFor(isLive, 20_000);
			});
			orders.mockImplementationOnce(async function (this: MongoSearchOutboxRepository, ...asked) {
				await realOrder.apply(this, asked);
				await start();
			});
			await order(first);
			await starting;
			expect([started.mock.calls.length, orders.mock.calls.length]).toEqual([1, 1]);
			await workerPass();
			expect([priceInSearch(first), priceInSearch(ids.at(-1) as string)]).toEqual([800, 800]);
		});
	});

	describe('the search words', () => {
		const words = () => service(app, SearchTermsService);
		const puja = {
			name: { en: 'Puja', bn: 'পুজো' },
			spellings: { en: ['pujo'], bn: [] },
			categoryIds: [],
			productIds: ['p_shawl'],
			status: 'live' as const,
			revision: 0,
		};

		it('are saved, switched off and deleted together with the request for their products', async () => {
			const { done } = await oneWithItsLine('catalog.search_term.save', () => words().save(null, puja, OWNER_ID));
			expect(await waiting()).toEqual(['p_shawl']);
			await workerPass();
			expect(wordsInSearch('p_shawl')).toContain('puja');

			await oneWithItsLine('catalog.search_term.status', () => words().setStatus([done.id], 'draft', OWNER_ID));
			expect(await waiting()).toEqual(['p_shawl']);
			await workerPass();
			expect(wordsInSearch('p_shawl')).toBe('');

			await words().setStatus([done.id], 'live', OWNER_ID);
			await workerPass();
			expect(wordsInSearch('p_shawl')).toContain('puja');
			await oneWithItsLine('catalog.search_term.delete', () => words().remove(done.id, OWNER_ID));
			expect(await waiting()).toEqual(['p_shawl']);
			await workerPass();
			expect(wordsInSearch('p_shawl')).toBe('');
		});

		it('are refused under a name another word has, and nothing is asked for', async () => {
			await words().save(null, puja, OWNER_ID);
			await workerPass();
			await expect(words().save(null, puja, OWNER_ID)).rejects.toMatchObject({ status: 409 });
			expect(await waiting()).toEqual([]);
		});

		it('of the shop’s order ask for every product with the setting', async () => {
			const name = { en: 'Sarees', bn: 'শাড়ি' };
			const { id } = await service(app, TaxonomyService).saveCategory(
				null,
				AdminCategoryWrite.parse({
					...{ name, slug: 'sarees', parentId: null, alsoUnder: [] },
					...{ description: {}, seoTitle: {}, seoDescription: {} },
				}),
				OWNER_ID,
			);
			await workerPass();
			expect(await waiting()).toEqual([]);
			const page = service(app, StorefrontSettingsService);
			const save = async (showFirstCategoryIds: string[]) => {
				const { updatedAt, ...now } = await page.view();
				const search = { showFirstCategoryIds };
				return page.save({ ...now, search, expectedUpdatedAt: updatedAt }, OWNER_ID);
			};
			await oneWithItsLine('storefront.settings.search', () => save([id]));
			expect(await waiting()).toEqual(['p_saree', 'p_shawl']);
			// A Save that leaves the order as it is asks for none.
			await workerPass();
			await save([id]);
			expect(await waiting()).toEqual([]);
		});

		it('are sent to search again as synonyms by the nightly check', async () => {
			await words().save(null, puja, OWNER_ID);
			server.synonyms.mockClear();
			await nightlySearchCheck(server.search);
			expect(server.synonyms).toHaveBeenCalledTimes(1);
			expect(server.synonyms.mock.calls[0]?.[0]).toMatchObject({ pujo: expect.arrayContaining(['puja']) });
		});
	});

	it('takes the rating of a review with the step that approves it', async () => {
		await new MongoReviewRepository().create({
			id: 'rev_1',
			productId: 'p_saree',
			userId: 'cus_1',
			orderId: 'o_1',
			rating: 4,
			title: 'Lovely',
			body: 'Soft and light',
			imageAssetIds: [],
			status: 'pending',
			moderatedByUserId: null,
			moderatedAt: null,
			moderationNote: null,
		});
		const decide = (decision: 'approve' | 'reject', note: string | null = null) =>
			oneWithItsLine(`review.${decision}`, () =>
				service(app, ReviewsService).moderate(OWNER_ID, 'rev_1', { decision, note }),
			);
		expect((await decide('approve')).line).toMatchObject({
			actorUserId: OWNER_ID,
			entityType: 'review',
			entityId: 'rev_1',
			diffs: [{ field: 'status', before: 'pending', after: 'approved' }],
			metadata: { productId: 'p_saree', orderId: 'o_1', rating: 4 },
		});
		expect(await waiting()).toEqual(['p_saree']);
		await workerPass();
		expect(server.documents.get('p_saree')?.rating).toBe(4);
		expect((await decide('reject', 'Another piece')).line).toMatchObject({
			diffs: [
				{ field: 'status', before: 'approved', after: 'rejected' },
				{ field: 'note', before: null, after: 'Another piece' },
			],
		});
		await workerPass();
		expect(server.documents.get('p_saree')?.rating).toBe(0);
	});

	describe('a launch whose server stopped part-way', () => {
		const goLiveLines = (ids: string[]) =>
			AuditLogModel.find({ action: 'catalog.product.go-live', entityId: { $in: ids } })
				.sort({ entityId: 1 })
				.lean()
				.then((lines) => lines.map((line) => line.entityId));
		const statusOf = async (id: string) => (await products.findById(id, 'admin'))?.status;
		const launchOf = async (id: string) => await events.findById(id);
		/** Three drafts, each ready for the shop: whether one is, is another test's. */
		const threeDrafts = async (name: string) => {
			const ids = [1, 2, 3].map((n) => `p_${name}_${n}`);
			for (const id of ids)
				await products.save(
					Product.parse({
						id,
						type: 'simple',
						sku: `SKU-${id}`,
						title: { en: id },
						slug: id.replaceAll('_', '-'),
						basePriceINR: 900,
						status: 'draft',
					}),
				);
			const builder = service(app, ProductBuilderService);
			vi.spyOn(builder, 'gapsFor').mockResolvedValue([]);
			const goLive = vi.spyOn(builder, 'goLive');
			return { ids, goLive, real: ProductBuilderService.prototype.goLive.bind(builder) };
		};
		/** A launch that began, put its first product live and stopped there. */
		const stoppedAfterOne = async (id: string, ids: string[]) => {
			await service(app, ProductBuilderService).goLive(ids[0] as string, null);
			const launchList = {
				liveCategoryIds: [],
				productIds: ids,
				liveProductIds: [ids[0]],
				skippedProductIds: [],
			};
			await events.create(
				ShopEvent.parse({
					id,
					type: 'launch',
					name: id,
					status: 'live',
					startsAt: inDays(-1),
					startedAt: inDays(-1),
					launch: { categoryIds: [], tagIds: [], productIds: ids, heldProductIds: [] },
					launchList,
				}),
			);
		};

		it('puts nothing live once it is cancelled while the clock goes on with it; what was live stays', async () => {
			const { ids, goLive, real } = await threeDrafts('cut');
			await stoppedAfterOne('evt_cut', ids);
			// The second product is checked and ready when the cancel comes in.
			goLive.mockImplementationOnce(async (...asked) => {
				await service(app, EventsAdminService).cancel('evt_cut', OWNER_ID);
				return real(...asked);
			});
			await service(app, EventClock).sweep();
			expect(await Promise.all(ids.map(statusOf))).toEqual(['live', 'draft', 'draft']);
			expect(await launchOf('evt_cut')).toMatchObject({
				status: 'cancelled',
				launchList: { liveProductIds: [ids[0]] },
				launchReport: { liveProductIds: [ids[0]], failed: [] },
			});
			await service(app, EventClock).sweep();
			expect(await Promise.all(ids.map(statusOf))).toEqual(['live', 'draft', 'draft']);
			await ProductModel.deleteMany({ _id: { $in: ids } });
		});

		it('knows after a cancel at any moment exactly which products it put live', async () => {
			for (const round of [1, 2, 3, 4]) {
				const { ids } = await threeDrafts(`race${round}`);
				const id = `evt_race${round}`;
				await stoppedAfterOne(id, ids);
				const clock = service(app, EventClock);
				await Promise.all([
					clock.sweep(),
					clock.sweep(),
					new Promise((later) => setTimeout(later, round * 15)).then(() =>
						service(app, EventsAdminService).cancel(id, OWNER_ID),
					),
				]);
				const after = await Promise.all(ids.map(statusOf));
				const put = (await launchOf(id))?.launchList?.liveProductIds ?? [];
				expect(ids.filter((_, i) => after[i] === 'live')).toEqual(ids.filter((one) => put.includes(one)));
				await clock.sweep();
				expect(await Promise.all(ids.map(statusOf))).toEqual(after);
				expect(await goLiveLines(ids)).toEqual(ids.filter((_, i) => after[i] === 'live'));
				expect((await launchOf(id))?.status).toBe('cancelled');
				await ProductModel.deleteMany({ _id: { $in: ids } });
			}
		});

		it('goes on with the rest: each product goes live once, on two servers at once too', async () => {
			const { ids, goLive, real } = await threeDrafts('new');
			goLive.mockImplementationOnce(real).mockImplementationOnce(real);
			// The server stops while it puts the third live: that call never comes back.
			goLive.mockImplementationOnce(() => new Promise(() => undefined));
			const launch = { categoryIds: [], tagIds: [], productIds: ids, heldProductIds: [] };
			const due = await events.create(
				ShopEvent.parse({
					id: 'evt_new',
					type: 'launch',
					name: 'New',
					status: 'scheduled',
					startsAt: inDays(-1),
					launch,
				}),
			);
			const clock = service(app, EventClock);
			void clock.start(due);
			await vi.waitFor(() => expect(goLive).toHaveBeenCalledTimes(3), 20_000);
			expect(await events.findById('evt_new')).toMatchObject({
				status: 'live',
				launchList: { productIds: ids },
				launchReport: null,
			});
			expect(await Promise.all(ids.map(statusOf))).toEqual(['live', 'live', 'draft']);

			// Somebody takes the first off the shop before the clock comes round: it stays off.
			const first = (await products.findById('p_new_1', 'admin')) as Product;
			await service(app, CatalogService).takeOff(first, OWNER_ID);
			await Promise.all([clock.sweep(), clock.sweep()]);
			expect(await Promise.all(ids.map(statusOf))).toEqual(['disabled', 'live', 'live']);
			const report = { liveProductIds: ids, liveCategoryIds: [], skippedProductIds: [], failed: [] };
			expect((await events.findById('evt_new'))?.launchReport).toEqual(report);
			await clock.sweep();
			expect(await goLiveLines(ids)).toEqual(ids);
			const lines = await AuditLogModel.find({ entityId: 'evt_new' }).sort({ createdAt: 1 }).lean();
			expect(lines.map((line) => [line.action, line.metadata])).toEqual([
				['event.launch.start', { products: 3 }],
				['event.launch.report', { live: 3, failed: 0, skipped: 0 }],
			]);
			await ProductModel.deleteMany({ _id: { $in: ids } });
		});

		it('starts whole or not at all: its list, its categories and its line', async () => {
			const due = await events.create(
				ShopEvent.parse({
					id: 'evt_whole',
					type: 'launch',
					name: 'Whole',
					status: 'scheduled',
					startsAt: inDays(-1),
				}),
			);
			await oneWithItsLine('event.launch.start', () => service(app, EventClock).start(due));
			expect(await events.findById('evt_whole')).toMatchObject({
				status: 'live',
				launchReport: expect.anything(),
			});
		});
	});
});
