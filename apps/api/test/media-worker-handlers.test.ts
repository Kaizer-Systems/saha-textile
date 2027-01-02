import { describe, expect, it, vi } from 'vitest';

/** Every adapter and use case the worker composes is a stand-in: nothing reaches a database, queue or bucket. */
const h = vi.hoisted(() => ({
	started: [] as Array<{ handlers: Record<string, (job: never) => Promise<unknown>> }>,
	pause: {
		media: vi.fn(async () => undefined),
		documents: vi.fn(async () => undefined),
		longDocuments: vi.fn(async () => undefined),
	},
	resume: { media: vi.fn(), documents: vi.fn(), longDocuments: vi.fn() },
	documentFailed: [] as Array<(job: unknown, error: Error) => void>,
	settings: {
		get: vi.fn(async (): Promise<unknown> => ({ themeColor: '#417394' })),
		set: vi.fn(async () => undefined),
	},
	audit: { append: vi.fn(async (_line: unknown) => undefined) },
	ledger: { release: vi.fn(async () => undefined) },
	storage: {
		getUrl: vi.fn((key: string) => `https://cdn.test/${key}`),
		listKeys: vi.fn(),
		deleteMany: vi.fn(async () => undefined),
	},
	assets: {
		listAfter: vi.fn(async () => []),
		findManyByIds: vi.fn(async () => []),
		whereUsed: vi.fn(async () => new Map()),
		listStaleForRole: vi.fn(async () => []),
		findById: vi.fn(async (): Promise<unknown> => null),
	},
	unusedUploads: vi.fn(async (_deps: object, _now: Date) => 0),
	folders: { recount: vi.fn(async (_ids: string[]) => undefined), recountWrong: vi.fn(async () => 0) },
	languagesList: vi.fn(async (): Promise<unknown[]> => []),
	locales: null as null | (() => string[]),
	jobs: { waiting: vi.fn(async () => 0), nightly: vi.fn(async () => ({ withProblems: 0, pruned: 0, warms: 0 })) },
	balances: vi.fn(async (_figure: string): Promise<unknown> => ({ checked: 1, differences: [], next: null })),
	fetchRatesIfDue: vi.fn(async (): Promise<unknown> => null),
	runInsightsRefresh: vi.fn(async (): Promise<{ orders: number; rows: number } | null> => ({ orders: 0, rows: 0 })),
	warmPage: vi.fn(async (): Promise<unknown> => ({ skipped: null, statuses: [200, 200] })),
	websiteStock: vi.fn(async () => 0),
	attributes: vi.fn(async (): Promise<{ products: number; failed: object[] }> => ({ products: 0, failed: [] })),
	setStock: vi.fn(async () => ({
		pieces: 0,
		sets: 0,
		failed: [] as Array<{ productId: string; error: string }>,
	})),
	ownCopyName: vi.fn(async (_options: { warn(message: string): void }): Promise<string | null> => null),
	stoppedAtEmailFolder: vi.fn(async (): Promise<string[]> => []),
	use: {
		processMediaAsset: vi.fn(async (deps: { brandLogo(): unknown; brandColour(): Promise<unknown> }) => {
			await deps.brandLogo();
			return deps.brandColour();
		}),
		cutSwatch: vi.fn(async (deps: { process(id: string): Promise<unknown> }, input: { assetId: string }) =>
			deps.process(input.assetId),
		),
		sweepZips: vi.fn(async (deps: { releaseHold(id: string): Promise<unknown> }) => {
			await deps.releaseHold('hold_zip');
			return 0;
		}),
		checkSpaces: vi.fn(async (deps: Record<string, (value?: unknown) => unknown>) => {
			deps['listKeys']?.('media/');
			deps['listAfter']?.('');
			deps['findManyByIds']?.([]);
			deps['whereUsed']?.([]);
			return { filesInSpaces: 3, missingCount: 1, unrecorded: { count: 2 } };
		}),
		sweepKeptFiles: vi.fn(async () => 0),
		purgeMediaTrash: vi.fn(
			async (deps: {
				publicUrl(key: string): string;
				record(action: string, metadata: object): Promise<unknown>;
			}) => {
				deps.publicUrl('media/a');
				await deps.record('media.trash.purge', {});
				return { files: 0, folders: 0 };
			},
		),
		finishDeletion: vi.fn(
			async (
				deps: { record(action: string, metadata: object, by?: string | null): Promise<unknown> },
				job: { action?: string; by?: string | null },
			) => {
				await deps.record(job.action ?? 'media.trash.purge', { files: 1 }, job.by);
				return { photos: 1, files: 40 };
			},
		),
		sweepUnfinishedUploads: vi.fn(
			async (deps: {
				release(id: string): Promise<unknown>;
				record(action: string, metadata: object): Promise<unknown>;
			}) => {
				await deps.release('hold_up');
				await deps.record('media.upload.swept', {});
				return 0;
			},
		),
	},
}));

vi.mock('@saha-textile/adapters-queue-bullmq', async (original) => ({
	...(await original<typeof import('@saha-textile/adapters-queue-bullmq')>()),
	BullMqMediaJobQueue: class {
		enqueue = vi.fn(async () => undefined);
		registerSchedules = vi.fn(async () => undefined);
		close = vi.fn(async () => undefined);
	},
	startMediaWorker: (input: (typeof h.started)[number]) => {
		h.started.push(input);
		return { close: vi.fn(async () => undefined), pause: h.pause.media, resume: h.resume.media };
	},
	clearOldDocuments: async () => ({ events: 0, jobs: 0 }),
	startDocumentWorker: () => ({
		close: vi.fn(async () => undefined),
		on: (_event: string, listener: (job: unknown, error: Error) => void) => void h.documentFailed.push(listener),
		pause: h.pause.documents,
		resume: h.resume.documents,
	}),
	startLongDocumentWorker: () => ({
		close: vi.fn(async () => undefined),
		on: (_event: string, listener: (job: unknown, error: Error) => void) => void h.documentFailed.push(listener),
		pause: h.pause.longDocuments,
		resume: h.resume.longDocuments,
	}),
}));
vi.mock('@saha-textile/adapters-pdf-chromium', () => ({
	containerMemory: () => null,
	ChromiumDocumentRenderer: class {
		close = vi.fn(async () => undefined);
	},
}));
vi.mock('@saha-textile/adapters-storage-spaces', () => ({
	SpacesStorageAdapter: class {
		getUrl = h.storage.getUrl;
		listKeys = h.storage.listKeys;
		deleteMany = h.storage.deleteMany;
	},
}));
vi.mock('@saha-textile/adapters-image-sharp', () => ({ SharpImageCodec: class {}, SharpImageAnalysis: class {} }));
vi.mock('@saha-textile/adapters-cdn-cloudflare', () => ({
	CloudflareCdnPurge: class {
		purgeUrls = vi.fn(async () => undefined);
	},
}));
vi.mock('@saha-textile/adapters-youtube', () => ({ YouTubeDataApi: class {} }));
vi.mock('@saha-textile/adapters-archive-zip', () => ({ YazlZipArchive: class {} }));
vi.mock('@saha-textile/adapters-fx', () => ({
	ExchangeRateApiFxAdapter: class {
		constructor(public options: unknown) {}
	},
}));
vi.mock('@saha-textile/adapters-db-mongo', () => {
	const plain = class {};
	return {
		// Leases and run records (droplet brief R3-A): one holder at a time, as the database decides it.
		MongoJobLeaseRepository: class {
			held = new Set<string>();
			acquire = async (name: string, holder: string) => {
				if (this.held.has(name)) return null;
				this.held.add(name);
				return {
					name,
					holder,
					token: `${name}-t`,
					acquiredAt: new Date(0),
					until: new Date(0),
					nextRunAt: null,
					mark: null,
				};
			};
			renew = async (lease: unknown) => lease;
			release = async (lease: { name: string }) => void this.held.delete(lease.name);
			read = async () => null;
		},
		MongoJobRunRepository: class {
			record = async () => undefined;
			recent = async () => [];
		},
		MongoChangeSignalRepository: class {
			versions = async () => ({});
		},
		MongoMediaWaitingWorkRepository: plain,
		MongoDatabaseRoom: plain,
		MongoFileImportRepository: plain,
		MongoFileImportRowRepository: plain,
		MongoBillParcelsRepository: plain,
		MongoBillParcelRowRepository: plain,
		MongoShipmentRepository: plain,
		MongoTaxInvoiceRepository: plain,
		MongoAuditLogRepository: class {
			append = h.audit.append;
		},
		MongoBalanceComparison: class {
			page = h.balances;
		},
		MongoCommunicationSwitchRepository: plain,
		MongoCurrencyRepository: plain,
		MongoInsightsRepository: plain,
		MongoMarketingConsentRepository: plain,
		MongoCustomerRepository: plain,
		MongoLanguageRepository: class {
			seedIfEmpty = async () => false;
			list = h.languagesList;
		},
		MongoMediaAssetRepository: class {
			listAfter = h.assets.listAfter;
			findManyByIds = h.assets.findManyByIds;
			whereUsed = h.assets.whereUsed;
			listStaleForRole = h.assets.listStaleForRole;
			findById = h.assets.findById;
		},
		MongoMediaFavouriteRepository: plain,
		MongoMediaFolderRepository: class {
			recount = h.folders.recount;
			recountWrong = h.folders.recountWrong;
		},
		MongoMediaProfileRepository: plain,
		MongoEmailPictureRepository: plain,
		MongoGiftCardDesignRepository: plain,
		MongoMediaRoleRepository: class {
			list = async () => [];
		},
		MongoShareLinkRepository: plain,
		MongoMessageOutboxRepository: plain,
		MongoNotificationSettingsRepository: plain,
		MongoNotificationTemplateRepository: plain,
		MongoOrderRepository: plain,
		MongoProductInsightSetRepository: plain,
		MongoProductRelationRepository: plain,
		MongoProductRepository: plain,
		MongoProductVariantRepository: plain,
		MongoSearchTermRepository: class {
			listLive = async () => [];
		},
		MongoSiteSettingsRepository: class {
			get = h.settings.get;
			set = h.settings.set;
		},
		MongoStockAlertRepository: plain,
		MongoStorageLedgerRepository: class {
			release = h.ledger.release;
		},
		MongoMediaZipRepository: plain,
		// The offer SMS window's records.
		MongoCountryNotOfferedRepository: plain,
		MongoCountryTimeZonesRepository: plain,
		MongoCountryHolidaysRepository: plain,
		MongoPromotionalSmsHoursRepository: plain,
		// Sets and the website's stock: nothing waits.
		MongoSearchOutboxRepository: class {
			stockMoved = async () => [];
		},
		MongoLocationRepository: class {
			websiteRecounts = async () => [];
		},
		MongoStockMovement: plain,
		MongoTransactionManager: plain,
		MongoWaitingMessageRepository: plain,
		MongoProductBundleRepository: plain,
		MongoBundlePriceMethodRepository: plain,
		MongoCategoryRepository: plain,
		MongoShopEventRepository: plain,
		photosStoppedAtEmailFolder: h.stoppedAtEmailFolder,
	};
});
vi.mock('@saha-textile/core-domain', async (original) => ({
	...(await original<typeof import('@saha-textile/core-domain')>()),
	reconcileSeededRoles: async () => [],
	brandStripLogo: async () => null,
	processMediaAsset: h.use.processMediaAsset,
	processMainPhoto: vi.fn(async (_deps: unknown, { assetId }: { assetId: string }) => `${assetId} is a main photo`),
	giveNewName: vi.fn(async (_deps: unknown, { assetId }: { assetId: string }) => `${assetId} has its new name`),
	replaceMediaAsset: vi.fn(async () => ({ status: 'replaced' })),
	cutSwatch: h.use.cutSwatch,
	dropUnusedCut: vi.fn(async () => 'dropped'),
	sweepUnusedCuts: vi.fn(async () => 1),
	buildZip: vi.fn(async () => 'ready'),
	sweepZips: h.use.sweepZips,
	checkSpaces: h.use.checkSpaces,
	sweepKeptFiles: h.use.sweepKeptFiles,
	finishDeletion: h.use.finishDeletion,
	purgeMediaTrash: h.use.purgeMediaTrash,
	sweepUnfinishedUploads: h.use.sweepUnfinishedUploads,
	measureWordSpots: vi.fn(async () => 'measured'),
}));
vi.mock('../src/search/meilisearch-search', () => ({
	MeilisearchSearch: class {
		constructor(_host: unknown, _key: unknown, _loaded: unknown, _index: unknown, locales: () => string[]) {
			h.locales = locales;
		}
	},
	noProductsLoaded: async () => [],
}));
vi.mock('../src/search/search-release', () => ({
	drainSearchQueue: async () => ({ indexed: 0, removed: 0, failed: 0 }),
	nightlySearchCheck: async () => ({ live: 0, indexed: 0, missing: 0, extra: 0, requested: 0 }),
	catchUpSearch: async () => 0,
}));
vi.mock('../src/page-builder/page-go-live.worker', () => ({ composePageBuilderJobs: () => h.jobs }));
vi.mock('../src/fx/fx-fetch', () => ({ fetchRatesIfDue: h.fetchRatesIfDue }));
vi.mock('../src/insights/insights-refresh', () => ({ runInsightsRefresh: h.runInsightsRefresh }));
vi.mock('../src/page-builder/page-warm', () => ({ warmPage: h.warmPage }));
vi.mock('../src/gift-cards/unused-uploads', () => ({ sweepUnusedUploads: h.unusedUploads }));
vi.mock('../src/worker/website-stock-sync', () => ({ composeWebsiteStockSync: () => h.websiteStock }));
vi.mock('../src/worker/attribute-follow', () => ({ composeAttributeFollow: () => h.attributes }));
vi.mock('../src/worker/bundle-stock-sync', () => ({ composeBundleStockSync: () => h.setStock }));
vi.mock('../src/infra/cluster/copy-name', async (original) => ({
	...(await original<typeof import('../src/infra/cluster/copy-name')>()),
	ownCopyName: h.ownCopyName,
}));

import { Logger } from '@nestjs/common';

import { composeMediaWorker } from '../src/worker/media-worker';

const config = (over: Record<string, unknown> = {}) =>
	({
		spaces: { key: 'k', secret: 's', bucket: 'b', region: 'r', endpoint: 'e', cdnUrl: 'c' },
		redis: { host: 'h', port: 1, db: 0 },
		cluster: { jobSpeed: 1, drainDelayMs: 0 },
		media: { workerConcurrency: 2, gcLive: false },
		notifications: { provider: 'console' },
		search: { index: 'products' },
		locales: ['en', 'bn'],
		fx: {},
		documents: {
			chromiumChannel: undefined,
			chromiumExecutable: '/usr/bin/chromium',
			noSandbox: true,
			renderTimeoutMs: 30_000,
		},
		...over,
	}) as never;

const handlers = async (input = config()) => {
	h.started.length = 0;
	await composeMediaWorker(input);
	return (h.started[0] as (typeof h.started)[number]).handlers;
};
const run = (all: Record<string, (job: never) => Promise<unknown>>, name: string, job: unknown = {}) =>
	(all[name] as (job: unknown) => Promise<unknown>)(job);

describe('the media worker’s jobs', () => {
	it('starts with the stored languages even when they cannot be read, and indexes every content language', async () => {
		h.languagesList.mockRejectedValueOnce(new Error('database down'));
		await handlers();
		expect(h.locales?.()).toContain('en');
	});

	it('processes with the Brand Kit’s colour, or none, and cuts a swatch through the same processing', async () => {
		const all = await handlers();
		expect(await run(all, 'process', { assetId: 'med_1' })).toBe('#417394');
		h.settings.get.mockResolvedValueOnce(null);
		expect(await run(all, 'reprocess', { assetId: 'med_1' })).toBeNull();
		// A product's first photo is marked by the run that makes the sizes only such a photo has.
		expect(await run(all, 'reprocess', { assetId: 'med_1', reason: 'primary' })).toBe('med_1 is a main photo');
		expect(await run(all, 'reprocess', { assetId: 'med_1', reason: 'slug' })).toBe('med_1 has its new name');
		await run(all, 'cut', { assetId: 'med_cut' });
		expect(h.use.processMediaAsset).toHaveBeenLastCalledWith(expect.anything(), {
			assetId: 'med_cut',
			reprocess: true,
		});
		expect(await run(all, 'replace', { assetId: 'med_1' })).toEqual({ status: 'replaced' });
		expect(await run(all, 'drop-cut', { assetId: 'med_cut' })).toBe('dropped');
		expect(await run(all, 'cut-sweep')).toBe(1);
		expect(await run(all, 'word-spots', { assetId: 'med_1', versionId: 'ver_1' })).toEqual({ outcome: 'measured' });
	});

	it('counts a photo’s folder again once its sizes are made, and is done without it when that fails', async () => {
		const all = await handlers();
		await run(all, 'process', { assetId: 'med_gone' });
		h.assets.findById.mockResolvedValueOnce({ folderId: null });
		await run(all, 'reprocess', { assetId: 'med_loose' });
		expect(h.folders.recount).not.toHaveBeenCalled();
		h.assets.findById.mockResolvedValue({ folderId: 'fld_1' });
		await run(all, 'replace', { assetId: 'med_1' });
		expect(h.folders.recount).toHaveBeenCalledExactlyOnceWith(['fld_1']);
		h.folders.recount.mockRejectedValueOnce(new Error('database down'));
		expect(await run(all, 'process', { assetId: 'med_1' })).toBe('#417394');
	});

	it('settles waiting Go Lives, quietly when none went, and runs the nightly page check', async () => {
		const all = await handlers();
		expect(await run(all, 'page-go-live-waiting')).toEqual({ went: 0 });
		h.jobs.waiting.mockResolvedValueOnce(2);
		expect(await run(all, 'page-go-live-waiting')).toEqual({ went: 2 });
		expect(await run(all, 'page-builder-nightly')).toEqual({ withProblems: 0, pruned: 0, warms: 0 });
	});

	it('says which locations and sets the search pass worked out first, and which sets wait for the next one', async () => {
		const all = await handlers();
		const log = vi.spyOn(Logger.prototype, 'log');
		const warn = vi.spyOn(Logger.prototype, 'warn');
		await run(all, 'search-outbox');
		expect(log).not.toHaveBeenCalled();
		h.websiteStock.mockResolvedValueOnce(1);
		h.setStock.mockResolvedValueOnce({
			pieces: 2,
			sets: 3,
			failed: [{ productId: 'prd_1', error: 'database down' }],
		});
		await run(all, 'search-outbox');
		expect(log.mock.calls.map(([line]) => line)).toEqual([
			'Website stock worked out again after 1 location(s) changed',
			'Set stock: 3 sets worked out after 2 products moved',
		]);
		expect(warn).toHaveBeenCalledWith('Set stock: the sets holding prd_1 wait for the next pass (database down)');
		log.mockRestore();
		warn.mockRestore();
	});

	it('passes on that this copy found no name, and sends photos stopped at the email folder back to be made', async () => {
		const log = vi.spyOn(Logger.prototype, 'log');
		const warn = vi.spyOn(Logger.prototype, 'warn');
		h.ownCopyName.mockImplementationOnce(async ({ warn: tell }) => {
			tell('This copy found no container name for itself');
			return null;
		});
		h.stoppedAtEmailFolder.mockResolvedValueOnce(['med_1']);
		await handlers();
		expect(warn).toHaveBeenCalledWith('This copy found no container name for itself');
		await vi.waitFor(() =>
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining('Email pictures: 1 photos stopped at the email folder sent back to be made'),
			),
		);
		log.mockRestore();
		warn.mockRestore();
	});

	it('warms a page with the shop address or none, naming a skip or the answers', async () => {
		const noOrigin = await handlers();
		await run(noOrigin, 'page-warm', { pageType: 'home', at: 'now' });
		expect(h.warmPage).toHaveBeenLastCalledWith(expect.objectContaining({ origin: null }), 'home');
		const all = await handlers(
			config({ media: { workerConcurrency: 2, gcLive: false, shopOrigin: 'https://shop.test' } }),
		);
		h.warmPage.mockResolvedValueOnce({ skipped: 'no origin', statuses: [] });
		expect(await run(all, 'page-warm', { pageType: 'home', at: 'now' })).toEqual({
			skipped: 'no origin',
			statuses: [],
		});
	});

	it('fetches exchange rates when due, with or without a key, saying what changed or why it failed', async () => {
		const all = await handlers();
		expect(await run(all, 'fx-fetch-due')).toBeNull();
		for (const result of [
			{ ok: false, problem: null },
			{ ok: false, problem: 'quota' },
			{ ok: true, updated: [] },
			{ ok: true, updated: ['USD'] },
		]) {
			h.fetchRatesIfDue.mockResolvedValueOnce(result);
			expect(await run(all, 'fx-fetch-due')).toBe(result);
		}
		const keyed = await handlers(config({ fx: { exchangeRateApiKey: 'fx-key' } }));
		await run(keyed, 'fx-fetch-due');
	});

	it('refreshes the Business Insights summaries: changed orders often, recent ones nightly', async () => {
		const all = await handlers();
		expect(await run(all, 'insights-refresh')).toEqual({ orders: 0, rows: 0 });
		h.runInsightsRefresh.mockResolvedValueOnce({ orders: 2, rows: 5 });
		expect(await run(all, 'insights-refresh')).toEqual({ orders: 2, rows: 5 });
		expect(await run(all, 'insights-nightly')).toEqual({ orders: 0, rows: 0 });
		expect(h.runInsightsRefresh.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
			'changed',
			'changed',
			'recent',
		]);
		expect((h.runInsightsRefresh.mock.calls[0] as unknown[])[3]).toMatchObject({
			holder: expect.stringMatching(/^worker:/),
		});
	});

	it('skips the 2-minute Insights refresh while another runs, and lets the queue retry a waiting nightly one', async () => {
		const all = await handlers();
		h.runInsightsRefresh.mockResolvedValueOnce(null);
		expect(await run(all, 'insights-refresh')).toEqual({ skipped: 'refreshing-elsewhere' });
		h.runInsightsRefresh.mockResolvedValueOnce(null);
		await expect(run(all, 'insights-nightly')).rejects.toThrow('another refresh is running');
	});

	it('sweeps .zip files, kept files, Trash and unfinished uploads, logging only when something went', async () => {
		const all = await handlers();
		await run(all, 'zip', { zipId: 'zip_1' });
		await run(all, 'zip-sweep');
		h.use.sweepZips.mockResolvedValueOnce(2);
		await run(all, 'zip-sweep');
		expect(h.ledger.release).toHaveBeenCalledWith('hold_zip');
		expect(await run(all, 'kept-files-sweep')).toBe(0);
		h.use.sweepKeptFiles.mockResolvedValueOnce(4);
		expect(await run(all, 'kept-files-sweep')).toBe(4);
		const deletion = {
			type: 'delete-media',
			photos: [{ id: 'med_1', trashedAt: 't', keys: ['k'], urls: [], emailPictures: [] }],
		};
		expect(await run(all, 'delete-media', deletion)).toEqual({ photos: 1, files: 40 });
		expect(h.use.finishDeletion).toHaveBeenCalledWith(
			expect.objectContaining({ storage: expect.anything(), cdn: expect.anything() }),
			expect.objectContaining(deletion),
		);
		// What the worker finishes for a person stands under their name, its own work under nobody's.
		expect(h.audit.append).toHaveBeenLastCalledWith(
			expect.objectContaining({ actorUserId: null, audience: 'system', severity: 'info' }),
		);
		await run(all, 'delete-media', { ...deletion, action: 'media.delete_forever', by: 'adm_1' });
		expect(h.audit.append).toHaveBeenLastCalledWith(
			expect.objectContaining({
				action: 'media.delete_forever',
				actorUserId: 'adm_1',
				audience: 'admin',
				severity: 'warn',
			}),
		);
		expect(await run(all, 'trash-purge')).toEqual({ files: 0, folders: 0 });
		h.use.purgeMediaTrash.mockResolvedValueOnce({ files: 2, folders: 1 });
		expect(await run(all, 'trash-purge')).toEqual({ files: 2, folders: 1 });
		expect(await run(all, 'upload-sweep')).toEqual({ swept: 0 });
		h.use.sweepUnfinishedUploads.mockResolvedValueOnce(3);
		// The gift card pictures nobody saved go with them, over the same storage.
		h.unusedUploads.mockResolvedValueOnce(2);
		expect(await run(all, 'upload-sweep')).toEqual({ swept: 5 });
		expect(h.unusedUploads).toHaveBeenLastCalledWith(
			{
				storage: expect.objectContaining({ listKeys: h.storage.listKeys }),
				designs: {},
				record: expect.any(Function),
			},
			expect.any(Date),
		);
		expect(h.audit.append).toHaveBeenCalled();
	});

	it('checks Spaces against the records and keeps the answer for the Media page', async () => {
		const all = await handlers();
		expect(await run(all, 'spaces-check')).toEqual({ missing: 1, unrecorded: 2, recounted: 0 });
		h.folders.recountWrong.mockResolvedValueOnce(3);
		expect(await run(all, 'spaces-check')).toMatchObject({ recounted: 3 });
		expect(h.settings.set).toHaveBeenCalledWith(
			'media_nightly_check',
			expect.objectContaining({ missingCount: 1 }),
		);
	});

	it('lets the products of changed attributes follow, and fails when some could not, after the others have', async () => {
		const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const all = await handlers();
		log.mockClear();
		expect(await run(all, 'attribute-changes')).toEqual({ products: 0, failed: [] });
		expect(log).not.toHaveBeenCalled();
		h.attributes.mockResolvedValueOnce({ products: 1_200, failed: [] });
		await run(all, 'attribute-changes');
		expect(log).toHaveBeenCalledExactlyOnceWith('Changed attributes: 1200 products follow them');
		h.attributes.mockResolvedValueOnce({
			products: 3,
			failed: [
				{ code: 'size', error: 'Error: connection lost' },
				{ code: 'weave', error: 'Error: too long' },
			],
		});
		await expect(run(all, 'attribute-changes')).rejects.toThrow(
			'attribute size: Error: connection lost; attribute weave: Error: too long',
		);
		log.mockRestore();
	});

	it('says which balances aren’t what their entries add up to, and fails when one couldn’t be read', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const all = await handlers();
		expect(await run(all, 'balance-check')).toMatch(
			/^Every balance is what its entries add up to\. Looked at: stock 1, /,
		);
		expect(warn).not.toHaveBeenCalled();
		h.balances.mockImplementation(async (figure) =>
			figure === 'wallet'
				? {
						checked: 1,
						differences: [{ name: 'Wallet of cus_1', says: 'keeps ₹5, its entries say ₹4' }],
						next: null,
					}
				: { checked: 0, differences: [], next: null },
		);
		expect(await run(all, 'balance-check')).toMatch(/^1 to look at, nothing changed: Wallet of cus_1: keeps ₹5, /);
		expect(warn.mock.calls).toEqual([['Balances check, wallet: Wallet of cus_1: keeps ₹5, its entries say ₹4']]);
		h.balances.mockRejectedValueOnce(new Error('connection lost'));
		await expect(run(all, 'balance-check')).rejects.toThrow(
			'Not compared to the end: stock (connection lost). 1 to look at, nothing changed: Wallet of cus_1',
		);
		warn.mockRestore();
	});

	it('logs a business document that failed, with or without its job', async () => {
		h.documentFailed.length = 0;
		await handlers();
		expect(h.documentFailed).toHaveLength(2);
		for (const failed of h.documentFailed) {
			expect(() => failed(undefined, new Error('chromium crashed'))).not.toThrow();
			expect(() =>
				failed({ id: 'doc_1', data: { kind: 'labels', html: '' } }, new Error('timeout')),
			).not.toThrow();
		}
	});
});

describe('a held worker', () => {
	it('takes no new job from any queue until put back, and stays ready', async () => {
		const worker = await composeMediaWorker(config());
		expect(worker.isHeld()).toBe(false);
		worker.hold();
		expect(worker.isHeld()).toBe(true);
		expect(worker.isReady()).toBe(true);
		expect(h.pause.media).toHaveBeenCalledTimes(1);
		expect(h.pause.documents).toHaveBeenCalledTimes(1);
		expect(h.pause.longDocuments).toHaveBeenCalledTimes(1);
		worker.resume();
		expect(worker.isHeld()).toBe(false);
		expect(h.resume.media).toHaveBeenCalledTimes(1);
		expect(h.resume.documents).toHaveBeenCalledTimes(1);
		expect(h.resume.longDocuments).toHaveBeenCalledTimes(1);
		await worker.close(5);
	});
});
