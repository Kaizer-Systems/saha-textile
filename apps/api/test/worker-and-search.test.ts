import { Logger } from '@nestjs/common';
import { Product } from '@saha-textile/contracts';
import { SearchUnavailableError, type StoragePort, type YouTubePort } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsoleNotificationAdapter } from '../src/infra/console-notification.adapter';
import { LogOnlyCdnPurgeAdapter } from '../src/infra/log-only-cdn-purge.adapter';
import { buildNotificationPort } from '../src/infra/notification-factory';
import { UnavailableNotificationAdapter } from '../src/infra/unavailable-notification.adapter';
import { UnavailableYouTubeAdapter } from '../src/infra/unavailable-youtube.adapter';
import { UnconfiguredStorageAdapter } from '../src/infra/unconfigured-storage.adapter';
import { MeilisearchSearch } from '../src/search/meilisearch-search';
import { ScheduledJobs, type JobDefinition } from '../src/infra/cluster';
import { WORKER_DRAIN_MS, composeMediaWorker } from '../src/worker/media-worker';
import { SAFETY_NET_EVERY_MS } from '../src/worker/timed-jobs';

const hoisted = vi.hoisted(() => ({
	nextFile: vi.fn(async (): Promise<unknown> => null),
	changeFile: vi.fn(async (_id: string, _from: unknown, _to: object): Promise<unknown> => null),
	bump: vi.fn(async (_topic: string) => 1),
	started: [] as Array<{
		handlers: Record<string, (job: never) => Promise<unknown>>;
		onFailed: (job: unknown, error: Error) => void;
	}>,
	queue: {
		enqueue: vi.fn(async () => {}),
		registerSchedules: vi.fn(async () => {}),
		close: vi.fn(async () => {}),
	},
	workerClose: vi.fn(async () => {}),
	documentWorkerClose: vi.fn(async () => {}),
	documentWorkerOn: vi.fn(),
	longDocumentWorkerClose: vi.fn(async () => {}),
	clearOldDocuments: vi.fn(async () => ({ events: 0, jobs: 0 })),
	rendererClose: vi.fn(async () => {}),
	rendererConfigs: [] as unknown[],
	storage: { deleteMany: vi.fn(async () => {}) },
	purge: vi.fn(async () => {}),
	reconcile: vi.fn(async () => [] as string[]),
	process: vi.fn(async () => ({ status: 'ready' })),
	gc: vi.fn(async () => ({ dryRun: true, softDeleted: [], restored: [], hardDeleted: [] })),
	refresh: vi.fn(async () => ({ videos: 1 })),
	posters: vi.fn(async () => ({ copied: 1, kept: 0, removed: 0 })),
	videoCheck: vi.fn(async () => ({ checked: 2, gone: 1, back: 0, products: 1 })),
	weekly: vi.fn(async () => ({ insightSetId: 'w', relations: 2 })),
	stuck: vi.fn(async () => undefined),
	removeRow: vi.fn(async () => undefined),
	alerts: vi.fn(async () => ({ sent: 1, held: 0, waiting: 0 })),
	roles: vi.fn(async () => [{ key: 'card', version: 2 }]),
	photos: vi.fn(async (_ids: readonly string[]): Promise<unknown[]> => []),
	emailPictures: vi.fn(async (_keys: readonly string[]): Promise<unknown[]> => []),
	stale: vi.fn(async () => [
		{ id: 'm1', originalStorageKey: 'k', originalFormat: 'image/jpeg', originalByteSize: 1, width: 10, height: 10 },
		{ id: 'm2', originalStorageKey: null },
		// Over the limit of its kind, which came after it: it keeps the sizes it has.
		{
			id: 'm3',
			originalStorageKey: 'k',
			originalFormat: 'image/jxl',
			originalByteSize: 1,
			width: 4000,
			height: 2001,
		},
	]),
	CloudflareCalls: [] as unknown[],
	YouTubeCalls: [] as unknown[],
	drain: vi.fn(async () => ({ indexed: 0, removed: 0, failed: 0 })),
	check: vi.fn(async () => ({
		checkedAt: new Date(0),
		live: 2,
		indexed: 1,
		missing: 1,
		extra: 0,
		recent: 0,
		requested: 1,
	})),
	catchUp: vi.fn(async () => 0),
	reconcileJobs: vi.fn(async () => ({ remade: 0, requeued: 0, failed: 0 })),
	settle: vi.fn(async (_deps: unknown, _assetId: string, _reason: string) => true),
	recordRun: vi.fn(async () => undefined),
}));

vi.mock('../src/search/search-release', () => ({
	drainSearchQueue: hoisted.drain,
	nightlySearchCheck: hoisted.check,
	catchUpSearch: hoisted.catchUp,
}));

vi.mock('@saha-textile/adapters-queue-bullmq', async (original) => ({
	...(await original<typeof import('@saha-textile/adapters-queue-bullmq')>()),
	BullMqMediaJobQueue: class {
		enqueue = hoisted.queue.enqueue;
		registerSchedules = hoisted.queue.registerSchedules;
		close = hoisted.queue.close;
	},
	startMediaWorker: (input: (typeof hoisted.started)[number]) => {
		hoisted.started.push(input);
		return { close: hoisted.workerClose };
	},
	clearOldDocuments: hoisted.clearOldDocuments,
	startDocumentWorker: () => ({ close: hoisted.documentWorkerClose, on: hoisted.documentWorkerOn }),
	startLongDocumentWorker: () => ({ close: hoisted.longDocumentWorkerClose, on: hoisted.documentWorkerOn }),
}));
vi.mock('@saha-textile/adapters-pdf-chromium', () => ({
	containerMemory: () => null,
	ChromiumDocumentRenderer: class {
		close = hoisted.rendererClose;
		constructor(config: unknown) {
			hoisted.rendererConfigs.push(config);
		}
	},
}));
vi.mock('@saha-textile/adapters-storage-spaces', () => ({
	SpacesStorageAdapter: class {
		deleteMany = hoisted.storage.deleteMany;
	},
}));
vi.mock('@saha-textile/adapters-image-sharp', () => ({ SharpImageCodec: class {}, SharpImageAnalysis: class {} }));
vi.mock('@saha-textile/adapters-cdn-cloudflare', () => ({
	CloudflareCdnPurge: class {
		purgeUrls = hoisted.purge;
		constructor(config: unknown) {
			hoisted.CloudflareCalls.push(config);
		}
	},
}));
vi.mock('@saha-textile/adapters-youtube', () => ({
	YouTubeDataApi: class {
		constructor(config: unknown) {
			hoisted.YouTubeCalls.push(config);
		}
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
			record = hoisted.recordRun;
			recent = async () => [];
		},
		MongoChangeSignalRepository: class {
			versions = async () => ({});
			bump = (topic: string) => hoisted.bump(topic);
		},
		MongoMediaWaitingWorkRepository: plain,
		// Settings › Languages: the worker reads the stored list (none here, so ACTIVE_LOCALES stands in).
		MongoLanguageRepository: class {
			async seedIfEmpty() {
				return false;
			}
			async list() {
				return [];
			}
		},
		MongoAuditLogRepository: plain,
		MongoAttributeChangeRepository: plain,
		MongoAttributeDefinitionRepository: plain,
		MongoMarketingConsentRepository: plain,
		MongoCommunicationSwitchRepository: plain,
		// The offer SMS window the worker's sender reads (owner, 24 Dec 2026).
		MongoCountryNotOfferedRepository: plain,
		MongoCountryTimeZonesRepository: plain,
		MongoCountryHolidaysRepository: plain,
		MongoPromotionalSmsHoursRepository: plain,
		// The search pass's first two steps: no location's switch changed the website's stock, and no piece moved.
		MongoLocationRepository: class {
			async websiteRecounts() {
				return [];
			}
		},
		MongoSearchOutboxRepository: class {
			async stockMoved() {
				return [];
			}
		},
		MongoStockMovement: plain,
		MongoTransactionManager: plain,
		MongoWaitingMessageRepository: class {
			stuck = hoisted.stuck;
			remove = hoisted.removeRow;
		},
		MongoDatabaseRoom: plain,
		MongoFileImportRowRepository: plain,
		MongoBillParcelsRepository: plain,
		MongoBillParcelRowRepository: plain,
		MongoShipmentRepository: plain,
		MongoTaxInvoiceRepository: plain,
		// A file to go on with, as often as the worker asks; none by itself.
		MongoFileImportRepository: class {
			nextForWork = hoisted.nextFile;
			change = hoisted.changeFile;
		},
		MongoShopEventRepository: plain,
		MongoCategoryRepository: plain,
		MongoProductBundleRepository: plain,
		MongoBundlePriceMethodRepository: plain,
		photosStoppedAtEmailFolder: async () => [],
		MongoCustomerRepository: plain,
		MongoMessageOutboxRepository: plain,
		MongoNotificationSettingsRepository: plain,
		MongoNotificationTemplateRepository: plain,
		MongoOrderRepository: plain,
		MongoProductInsightSetRepository: plain,
		MongoProductRelationRepository: plain,
		MongoProductRepository: plain,
		MongoProductVariantRepository: plain,
		MongoSearchTermRepository: plain,
		MongoSiteSettingsRepository: plain,
		MongoStockAlertRepository: plain,
		// Page Builder (step 7): the waiting Go Lives and the nightly check are composed when the worker starts.
		MongoAdminUserRepository: plain,
		MongoAdminUserRoleAssignmentRepository: plain,
		MongoBlogPostRepository: plain,
		MongoCategoryPlacementRepository: plain,
		MongoContentBlockRepository: plain,
		MongoPageLayoutRepository: plain,
		MongoRoleRepository: plain,
		MongoSavedBlockRepository: plain,
		MongoMediaAssetRepository: class {
			whereUsed = async () => new Map();
			listStaleForRole = hoisted.stale;
			findManyByIds = hoisted.photos;
			holdFiles = async () => 'hold_1';
			releaseFiles = async () => undefined;
		},
		MongoMediaRoleRepository: class {
			list = hoisted.roles;
		},
		MongoMediaProfileRepository: plain,
		MongoEmailPictureRepository: class {
			findByKeys = hoisted.emailPictures;
		},
		// Folder downloads as .zip (media step 5): made when the worker starts.
		MongoMediaZipRepository: plain,
		MongoStorageLedgerRepository: plain,
		MongoMediaFolderRepository: plain,
	};
});
vi.mock('@saha-textile/core-domain', async (original) => ({
	...(await original<typeof import('@saha-textile/core-domain')>()),
	reconcileSeededRoles: hoisted.reconcile,
	processMediaAsset: hoisted.process,
	runMediaGarbageCollection: hoisted.gc,
	refreshYouTubeFeed: hoisted.refresh,
	copyYouTubePosters: hoisted.posters,
	checkProductVideos: hoisted.videoCheck,
	runWeeklyInsight: hoisted.weekly,
	deliverStockAlerts: hoisted.alerts,
	reconcileMediaJobs: hoisted.reconcileJobs,
	settleFailedPhoto: hoisted.settle,
}));

const config = (overrides: Record<string, unknown> = {}) =>
	({
		spaces: { key: 'k', secret: 's', bucket: 'b', region: 'r', endpoint: 'e', cdnUrl: 'c' },
		redis: { host: 'h', port: 1, db: 0 },
		cluster: { jobSpeed: 1, drainDelayMs: 0 },
		media: { workerConcurrency: 2, gcLive: false },
		notifications: { provider: 'console' },
		search: { index: 'products' },
		locales: ['en'],
		documents: {
			chromiumChannel: undefined,
			chromiumExecutable: '/usr/local/bin/document-chromium',
			noSandbox: true,
			renderTimeoutMs: 30_000,
		},
		...overrides,
	}) as never;

beforeEach(() => {
	hoisted.started.length = 0;
	hoisted.CloudflareCalls.length = 0;
	hoisted.YouTubeCalls.length = 0;
	vi.clearAllMocks();
});

const started = async (input = config()) => {
	const worker = await composeMediaWorker(input);
	return { worker, entry: hoisted.started[0] as (typeof hoisted.started)[number] };
};

describe('composeMediaWorker', () => {
	it('needs storage credentials', async () => {
		for (const spaces of [
			{ secret: 's', bucket: 'b' },
			{ key: 'k', bucket: 'b' },
			{ key: 'k', secret: 's' },
		]) {
			await expect(composeMediaWorker(config({ spaces }))).rejects.toThrow('needs Spaces credentials');
		}
	});

	it('registers schedules, logs reconciled roles, and closes both halves', async () => {
		hoisted.reconcile.mockResolvedValueOnce(['card']);
		const { worker } = await started();
		expect(hoisted.queue.registerSchedules).toHaveBeenCalledTimes(1);
		await worker.close();
		expect(hoisted.workerClose).toHaveBeenCalledTimes(1);
		expect(hoisted.queue.close).toHaveBeenCalledTimes(1);
		// Business documents: the PDF workers and their browser close with the rest.
		expect(hoisted.documentWorkerClose).toHaveBeenCalledTimes(1);
		expect(hoisted.longDocumentWorkerClose).toHaveBeenCalledTimes(1);
		expect(hoisted.rendererClose).toHaveBeenCalledTimes(1);
		expect(hoisted.rendererConfigs.at(-1)).toMatchObject({
			executablePath: '/usr/local/bin/document-chromium',
			noSandbox: true,
		});
	});

	it('names a failed job, or says it does not know which', async () => {
		const { entry } = await started();
		expect(() => entry.onFailed({ name: 'process', id: '1' }, new Error('boom'))).not.toThrow();
		expect(() => entry.onFailed(undefined, new Error('boom'))).not.toThrow();
		expect(hoisted.settle).not.toHaveBeenCalled();
	});

	it('settles a photo whose job failed for good, and says so when it can’t', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { entry } = await started();
		const over = { id: '1', finishedOn: 1 };
		for (const type of ['process', 'reprocess', 'cut'])
			entry.onFailed({ ...over, name: type, data: { type, assetId: type } }, new Error('x'.repeat(600)));
		// Other jobs have no photo to settle, and one that will be tried again isn't over.
		entry.onFailed({ ...over, name: 'replace', data: { type: 'replace', assetId: 'm1' } }, new Error('boom'));
		entry.onFailed({ id: '1', name: 'process', data: { type: 'process', assetId: 'm1' } }, new Error('boom'));
		expect(hoisted.settle.mock.calls.map(([, assetId, reason]) => [assetId, reason.length])).toEqual([
			['process', 500],
			['reprocess', 500],
			['cut', 500],
		]);
		hoisted.settle.mockRejectedValueOnce(new Error('database away'));
		entry.onFailed({ ...over, name: 'cut', data: { type: 'cut', assetId: 'm1' } }, new Error('boom'));
		await vi.waitFor(() =>
			expect(warn).toHaveBeenLastCalledWith('Photo m1 not settled after its job failed: Error: database away'),
		);
		// A job that was written down says so in its row, and the log says when that fails.
		const waits = { id: 'media_job:m1', request: 'r1' };
		entry.onFailed({ ...over, name: 'replace', data: { type: 'replace', waits } }, new Error('boom'));
		expect(hoisted.stuck).toHaveBeenCalledExactlyOnceWith(waits, 'boom', expect.any(Number));
		hoisted.stuck.mockRejectedValueOnce(new Error('database away'));
		entry.onFailed({ ...over, name: 'replace', data: { type: 'replace', waits } }, new Error('boom'));
		await vi.waitFor(() =>
			expect(warn).toHaveBeenLastCalledWith("replace: its row doesn't say that it failed: Error: database away"),
		);
		warn.mockRestore();
	});

	it('takes the row of a job off once it is done, and logs one that can’t be taken off', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { entry } = await started();
		const job = { assetId: 'm1', waits: { id: 'media_job:m1', request: 'r1' } } as never;
		await entry.handlers['process']?.(job);
		expect(hoisted.removeRow).toHaveBeenCalledExactlyOnceWith('media_job:m1', 'r1');
		hoisted.removeRow.mockRejectedValueOnce(new Error('database away'));
		await entry.handlers['process']?.(job);
		expect(warn).toHaveBeenLastCalledWith('media_job:m1 is looked at again: Error: database away');
		warn.mockRestore();
	});

	it('processes and reprocesses', async () => {
		const { entry } = await started();
		await entry.handlers['process']?.({ assetId: 'm1' } as never);
		expect(hoisted.process).toHaveBeenLastCalledWith(expect.anything(), { assetId: 'm1', reprocess: false });
		await entry.handlers['reprocess']?.({ assetId: 'm1' } as never);
		expect(hoisted.process).toHaveBeenLastCalledWith(expect.anything(), { assetId: 'm1', reprocess: true });
		// What a photo's making says goes to the worker's log.
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const [deps] = hoisted.process.mock.lastCall as unknown as [{ warn: (message: string) => void }];
		deps.warn('Photo m1: version square.crop not made');
		expect(warn).toHaveBeenLastCalledWith('Photo m1: version square.crop not made');
		warn.mockRestore();
	});

	it('uses Cloudflare when it is configured, and only logs a purge when it is not', async () => {
		const purging = await started(
			config({ media: { workerConcurrency: 1, cloudflareZoneId: 'z', cloudflarePurgeToken: 't' } }),
		);
		expect(hoisted.CloudflareCalls).toEqual([{ zoneId: 'z', apiToken: 't' }]);
		const key = 'media/med_gone/original.jpg';
		await purging.entry.handlers['delete-objects']?.({ keys: [key], urls: ['u'] } as never);
		expect(hoisted.storage.deleteMany).toHaveBeenCalledWith([key], { withinMs: 60_000 });
		expect(hoisted.purge).toHaveBeenCalledWith(['u']);
		await purging.entry.handlers['delete-objects']?.({ keys: [key], urls: [] } as never);
		expect(hoisted.purge).toHaveBeenCalledTimes(1);
		await purging.entry.handlers['purge']?.({ urls: ['v'] } as never);
		expect(hoisted.purge).toHaveBeenLastCalledWith(['v']);
		hoisted.started.length = 0;
		const logging = await started(config({ media: { workerConcurrency: 1, cloudflareZoneId: 'z' } }));
		await expect(logging.entry.handlers['purge']?.({ urls: ['v'] } as never)).resolves.toBeUndefined();
	});

	it('keeps a stored file that a photo shows or Clean up lists, and one of no photo, and says so', async () => {
		const { entry } = await started();
		const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const email = 'media/email/med_1/red-300w-cccccccc.jpg';
		const loader = 'brand/loaders/a.webp';
		hoisted.emailPictures.mockResolvedValueOnce([{ key: email }]);
		const shown = 'media/med_1/product_3x4-as-is/red-card-400w-aaaaaaaa.webp';
		const left = 'media/med_1/product_3x4-as-is/red-card-400w-bbbbbbbb.webp';
		hoisted.photos.mockResolvedValueOnce([
			{
				id: 'med_1',
				originalStorageKey: 'media/med_1/original.jpg',
				derivatives: [{ storageKey: shown }],
				renditions: [],
				processing: { state: 'ready' },
			},
		]);
		await expect(
			entry.handlers['delete-objects']?.({
				type: 'delete-objects',
				keys: [shown, left, email, loader],
				urls: [],
			} as never),
		).resolves.toEqual({ deleted: 1, kept: 2, waiting: 0, unknown: [loader] });
		expect(hoisted.photos).toHaveBeenCalledWith(['med_1']);
		expect(hoisted.emailPictures).toHaveBeenCalledWith([email]);
		expect(hoisted.storage.deleteMany).toHaveBeenLastCalledWith([left], { withinMs: 60_000 });
		expect(log).toHaveBeenCalledWith('Files: 2 not deleted, something still names them');
		expect(warn).toHaveBeenCalledWith(`Files not deleted, they belong to no photo: ${loader}`);
		log.mockRestore();
		warn.mockRestore();
	});

	it('runs garbage collection as a dry run unless it is live', async () => {
		const dry = await started();
		await dry.entry.handlers['gc']?.({} as never);
		expect(hoisted.gc).toHaveBeenLastCalledWith(expect.anything(), { dryRun: true });
		((hoisted.gc.mock.calls as unknown[][])[0]?.[0] as { newId: () => string }).newId();
		hoisted.gc.mockResolvedValueOnce({
			dryRun: false,
			softDeleted: ['a'] as never[],
			restored: [],
			hardDeleted: [],
		});
		hoisted.started.length = 0;
		const live = await started(config({ media: { workerConcurrency: 1, gcLive: true } }));
		await live.entry.handlers['gc']?.({} as never);
		expect(hoisted.gc).toHaveBeenLastCalledWith(expect.anything(), { dryRun: false });
	});

	it('skips the YouTube refresh with no key, and runs it with one', async () => {
		const skipped = await started();
		expect(await skipped.entry.handlers['youtube-refresh']?.({} as never)).toEqual({ skipped: 'not_configured' });
		hoisted.started.length = 0;
		const running = await started(config({ media: { workerConcurrency: 1, youtubeApiKey: 'y' } }));
		expect(await running.entry.handlers['youtube-refresh']?.({} as never)).toEqual({
			videos: 1,
			posters: { copied: 1, kept: 0, removed: 0 },
		});
		expect(hoisted.YouTubeCalls).toEqual([{ apiKey: 'y' }]);
		// A poster failure never undoes the refreshed list.
		hoisted.posters.mockRejectedValueOnce(new Error('spaces down'));
		expect(await running.entry.handlers['youtube-refresh']?.({} as never)).toEqual({ videos: 1, posters: null });
	});

	it('skips the weekly product-video check with no key, and runs it with one', async () => {
		const skipped = await started();
		expect(await skipped.entry.handlers['product-videos-check']?.({} as never)).toEqual({
			skipped: 'not_configured',
		});
		hoisted.started.length = 0;
		const running = await started(config({ media: { workerConcurrency: 1, youtubeApiKey: 'y' } }));
		expect(await running.entry.handlers['product-videos-check']?.({} as never)).toMatchObject({ gone: 1 });
	});

	it('queues stale assets that still have an original', async () => {
		const { entry } = await started();
		expect(await entry.handlers['reprocess-stale']?.({} as never)).toEqual({ queued: 1 });
		expect(hoisted.queue.enqueue).toHaveBeenCalledWith({ type: 'reprocess', assetId: 'm1', reason: 'ladder' });
	});

	it('drains the search queue, runs the nightly check, and logs only when something moved', async () => {
		const { entry } = await started();
		await expect(entry.handlers['search-outbox']?.({} as never)).resolves.toEqual({
			indexed: 0,
			removed: 0,
			failed: 0,
		});
		hoisted.drain.mockResolvedValueOnce({ indexed: 2, removed: 1, failed: 1 });
		await expect(entry.handlers['search-outbox']?.({} as never)).resolves.toMatchObject({ indexed: 2 });
		await expect(entry.handlers['search-check']?.({} as never)).resolves.toMatchObject({ missing: 1 });
	});

	it('lets go of the PDFs an older release left in Redis before it asks Redis for anything else, and says how many', async () => {
		const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		hoisted.clearOldDocuments.mockResolvedValueOnce({ events: 113, jobs: 2 });
		await started();
		expect(hoisted.clearOldDocuments).toHaveBeenCalledExactlyOnceWith({ host: 'h', port: 1, db: 0 });
		expect(hoisted.clearOldDocuments).toHaveBeenCalledBefore(hoisted.queue.registerSchedules);
		expect(log).toHaveBeenCalledWith('old-documents: 113 events and 2 finished jobs let go');
		log.mockRestore();
	});

	it('catches search up once the queues are served, saying how much, and survives a failed catch-up', async () => {
		hoisted.catchUp.mockResolvedValueOnce(3);
		await started();
		await vi.waitFor(() => expect(hoisted.catchUp).toHaveBeenCalledTimes(1));
		await started();
		await vi.waitFor(() => expect(hoisted.catchUp).toHaveBeenCalledTimes(2));
		hoisted.catchUp.mockRejectedValueOnce(new Error('search down'));
		await expect(started()).resolves.toBeDefined();
		await vi.waitFor(() => expect(hoisted.catchUp).toHaveBeenCalledTimes(3));
	});

	it('runs the weekly insight and stock alerts', async () => {
		const { entry } = await started();
		expect(await entry.handlers['weekly-insight']?.({} as never)).toMatchObject({ relations: 2 });
		// The week's bestsellers fill Trending: every API copy starts its lists afresh.
		expect(hoisted.bump).toHaveBeenCalledWith('trending-searches');
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		hoisted.bump.mockRejectedValueOnce(new Error('mongo blip'));
		expect(await entry.handlers['weekly-insight']?.({} as never)).toMatchObject({ relations: 2 });
		expect(warn).toHaveBeenCalledWith('Trending not refreshed in the API copies: Error: mongo blip');
		warn.mockRestore();
		expect(await entry.handlers['stock-alerts']?.({} as never)).toMatchObject({ sent: 1 });
		const now = (hoisted.weekly.mock.calls[0] as unknown as [{ now: () => Date }])[0].now;
		expect(now()).toBeInstanceOf(Date);
		// The email's button: the product page in the customer's language when the shop shows it, else English.
		const { productUrl } = (
			hoisted.alerts.mock.calls[0] as unknown as [{ productUrl: (slug: string, locale: string | null) => string }]
		)[0];
		expect(productUrl('silk', 'en')).toBe('/en/product/silk');
		expect(productUrl('silk', 'bn')).toBe('/en/product/silk');
		expect(productUrl('silk', null)).toBe('/en/product/silk');
	});

	it('keeps why a back-in-stock run was skipped in its run record', async () => {
		const { entry } = await started();
		const skipped = { sent: 0, held: 0, waiting: 0, skipped: 'suppressed_use_disabled' };
		hoisted.alerts.mockResolvedValueOnce(skipped as { sent: number; held: number; waiting: number });
		expect(await entry.handlers['stock-alerts']?.({} as never)).toBe(
			'Stock alerts skipped, back-in-stock emails are off: Back in stock is switched off for email in Settings › Communications',
		);
		// The outbox's earlier answers come with the run, to find each request's key.
		const deps = (hoisted.alerts.mock.calls.at(-1) as unknown as [{ outbox: unknown }])[0];
		expect(deps.outbox).toBeDefined();
	});
});

describe('buildNotificationPort', () => {
	const stores = {} as never;
	const notifications = (values: Record<string, unknown>) =>
		config({ notifications: { msg91EmailFrom: { account: 'a@example.test' }, ...values } });

	it('uses MSG91 only with a key', () => {
		const port = buildNotificationPort(notifications({ provider: 'msg91', msg91AuthKey: 'key' }), stores);
		expect(port).not.toBeInstanceOf(ConsoleNotificationAdapter);
		expect(buildNotificationPort(notifications({ provider: 'msg91' }), stores)).toBeInstanceOf(
			ConsoleNotificationAdapter,
		);
		expect(
			buildNotificationPort(notifications({ provider: 'console', msg91AuthKey: 'key' }), stores),
		).toBeInstanceOf(ConsoleNotificationAdapter);
	});

	it('on a server deployed without the key, refuses messages instead of pretending to send them', () => {
		const withoutKey = (deployEnv: string) =>
			config({
				nodeEnv: 'production',
				deployEnv,
				notifications: { msg91EmailFrom: { account: 'a@example.test' }, provider: 'msg91' },
			});
		for (const deployEnv of ['staging', 'production']) {
			expect(buildNotificationPort(withoutKey(deployEnv), stores)).toBeInstanceOf(UnavailableNotificationAdapter);
		}
		expect(buildNotificationPort(withoutKey('local'), stores)).toBeInstanceOf(ConsoleNotificationAdapter);
	});
});

describe('UnavailableNotificationAdapter', () => {
	const message = {
		channel: 'sms',
		category: 'transactional',
		templateKey: 'otp_login',
		destination: '+919800000000',
		variables: { code: '481516' },
	} as const;

	it('records every message as failed, and logs neither the destination nor the code', async () => {
		const append = vi.fn(async (entry: unknown) => entry);
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const port = new UnavailableNotificationAdapter(
			{ append, findByIdempotencyKey: vi.fn() } as never,
			() => new Date('2026-11-21T10:00:00.000Z'),
		);
		const result = await port.send(message as never);
		expect(result).toMatchObject({ status: 'failed', providerMessageId: null });
		expect(append).toHaveBeenCalledWith(
			expect.objectContaining({
				id: result.outboxEntryId,
				status: 'failed',
				templateKey: 'otp_login',
				errorMessage: UnavailableNotificationAdapter.REASON,
				createdAt: '2026-11-21T10:00:00.000Z',
				idempotencyKey: null,
			}),
		);
		const recorded = JSON.stringify(append.mock.calls);
		expect(recorded).not.toContain('9800000000');
		expect(recorded).not.toContain('481516');
		const logged = JSON.stringify(warn.mock.calls);
		expect(logged).toContain('otp_login');
		expect(logged).not.toContain('9800000000');
		expect(logged).not.toContain('481516');
		expect(await port.isChannelEnabled('sms', 'transactional')).toBe(false);
		warn.mockRestore();
	});

	it('answers a retry with the first attempt instead of recording it twice', async () => {
		const prior = { id: 'outbox_1', status: 'failed', providerMessageId: null };
		const append = vi.fn();
		const port = new UnavailableNotificationAdapter({
			append,
			findByIdempotencyKey: vi.fn(async () => prior),
		} as never);
		await expect(port.send({ ...message, idempotencyKey: 'k1' } as never)).resolves.toEqual({
			status: 'failed',
			providerMessageId: null,
			outboxEntryId: 'outbox_1',
		});
		expect(append).not.toHaveBeenCalled();
	});

	it('records a first attempt with its key and its shopper, timed by the clock', async () => {
		const append = vi.fn(async (entry: unknown) => entry);
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const port = new UnavailableNotificationAdapter({
			append,
			findByIdempotencyKey: vi.fn(async () => null),
		} as never);
		const before = Date.now();
		const result = await port.send({ ...message, idempotencyKey: 'k2', userId: 'cus_1' } as never);
		expect(result.status).toBe('failed');
		const entry = append.mock.calls[0]?.[0] as { idempotencyKey: string; userId: string; createdAt: string };
		expect(entry).toMatchObject({ idempotencyKey: 'k2', userId: 'cus_1' });
		expect(Date.parse(entry.createdAt)).toBeGreaterThanOrEqual(before);
		warn.mockRestore();
	});
});

describe('local stand-ins', () => {
	it('console notifier says a message went nowhere real', async () => {
		const port = new ConsoleNotificationAdapter();
		expect(await port.isChannelEnabled('email', 'transactional')).toBe(true);
		const result = await port.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'k',
			destination: 'a@example.test',
		} as never);
		expect(result.providerMessageId).toBeDefined();
	});

	it('log-only purge does nothing', async () => {
		await expect(new LogOnlyCdnPurgeAdapter().purgeUrls(['u'])).resolves.toBeUndefined();
	});

	it('unavailable YouTube refuses plainly', async () => {
		const port = new UnavailableYouTubeAdapter() as unknown as YouTubePort;
		await expect(port.resolveChannel('@a')).rejects.toThrow();
		await expect(port.listPlaylistVideos({ playlistId: 'p', limit: 1 })).rejects.toThrow();
		await expect(port.findVideo('v')).rejects.toThrow();
	});

	it('unconfigured storage refuses every write and read', async () => {
		const port = new UnconfiguredStorageAdapter() as unknown as StoragePort;
		for (const call of [
			() => port.upload({ key: 'k', body: new Uint8Array(), contentType: 't' }),
			() => port.download('k'),
			() => port.delete('k'),
			() => port.deleteMany(['k']),
			() => port.setVisibility('k', 'public'),
			() => port.createSignedDownloadUrl({ key: 'k', expiresInSeconds: 1 }),
			() => port.createSignedUploadUrl({ key: 'k', contentType: 't' }),
		]) {
			await expect((async () => call())()).rejects.toThrow();
		}
		expect(() => port.getUrl('k')).toThrow();
	});
});

describe('MeilisearchSearch', () => {
	const reply = (status: number, body: unknown = {}) =>
		new Response(status === 204 ? null : JSON.stringify(body), { status });
	const fetcher = vi.fn();
	const product = (id: string, status = 'live') =>
		({ id, slug: id, sku: id, title: { en: id }, categoryIds: [], status }) as unknown as Product;
	const search = (
		load: (ids: readonly string[]) => Promise<Product[]> = async () => [],
		host: string | undefined = 'http://meili.test/',
		key: string | undefined = 'k',
		synonymsNow?: () => Promise<Record<string, string[]>>,
	) => new MeilisearchSearch(host, key, load, 'products', ['en', 'bn'], synonymsNow);

	beforeEach(() => {
		fetcher.mockReset();
		vi.stubGlobal('fetch', fetcher);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('sets up the index and sends the document', async () => {
		fetcher.mockImplementation(async (url: string) =>
			reply(200, url.includes('/tasks/') ? { status: 'succeeded' } : { taskUid: 7 }),
		);
		const index = search();
		const full = (id: string) =>
			Product.parse({ id, type: 'simple', sku: id, title: { en: id }, slug: id, basePriceINR: 100 });
		await index.indexProduct({ product: full('p1'), variants: [] });
		await index.indexProduct({ product: full('p2'), variants: [] });
		expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
			'http://meili.test/indexes/products_v1/settings',
			'http://meili.test/tasks/7',
			'http://meili.test/indexes/products_v1/documents',
			'http://meili.test/indexes/products_v1/documents',
		]);
		expect(fetcher.mock.calls[2]?.[1]).toMatchObject({ method: 'POST', headers: { authorization: 'Bearer k' } });
	});

	it('removes a document, encoded, and takes an empty reply', async () => {
		fetcher.mockImplementation(async () => reply(204));
		await search(undefined, 'http://meili.test', '').removeProduct('a/b');
		expect(fetcher.mock.calls[0]?.[0]).toBe('http://meili.test/indexes/products_v1/documents/a%2Fb');
		expect(fetcher.mock.calls[0]?.[1].headers).not.toHaveProperty('authorization');
		expect(fetcher.mock.calls[0]?.[1]).not.toHaveProperty('body');
	});

	/** Settings and tasks succeed; the search itself answers `body`. */
	const answer = (body: unknown) =>
		fetcher.mockImplementation(async (url: string) =>
			url.includes('/search')
				? reply(200, body)
				: reply(200, url.includes('/tasks/') ? { status: 'succeeded' } : { taskUid: 7, total: 0 }),
		);
	const searchBody = () =>
		JSON.parse(
			fetcher.mock.calls.find((call) => String(call[0]).endsWith('/search'))?.[1].body as string,
		) as Record<string, unknown>;

	it('returns live products in the order found, "show first" sorting before the attribute rank', async () => {
		answer({ hits: [{ id: 'b' }, {}, { id: 'a' }, { id: 'gone' }, { id: 'draft' }], estimatedTotalHits: 9 });
		const result = await search(async () => [product('a'), product('b'), product('draft', 'draft')]).search({
			q: 'silk',
			categoryId: 'c"1',
			page: 2,
			pageSize: 5,
		} as never);
		expect(result).toMatchObject({ total: 9, page: 2, pageSize: 5 });
		expect(result.items.map((row) => row.id)).toEqual(['b', 'a']);
		expect(searchBody()).toMatchObject({
			q: 'silk',
			offset: 5,
			limit: 5,
			filter: 'categoryIds = "c\\"1"',
			sort: ['rankFirst:asc'],
		});
		const settings = JSON.parse(fetcher.mock.calls[0]?.[1].body as string) as Record<string, unknown>;
		expect(settings).toMatchObject({
			searchableAttributes: ['words', 'searchTerms', 'facts', 'description'],
			rankingRules: ['words', 'typo', 'sort', 'attribute', 'proximity', 'exactness'],
		});
		expect(settings['sortableAttributes']).toContain('rankFirst');
		expect(settings).not.toHaveProperty('synonyms');
	});

	it('uses defaults for a bare query and an empty reply', async () => {
		answer({});
		const result = await search().search({ q: 'x', page: 0, pageSize: 0 } as never);
		expect(result).toMatchObject({ total: 0, page: 1, pageSize: 24, items: [] });
		expect(searchBody()).not.toHaveProperty('filter');
		fetcher.mockReset();
		answer({ hits: [{ id: 'a' }] });
		expect((await search().search({ q: 'x' } as never)).total).toBe(1);
	});

	it('writes many documents in batches, replaces the synonyms, and reads them from the store for a rebuild (N-10)', async () => {
		answer({});
		// What MongoDB holds now: another copy saved a word after this one last pushed its list.
		const stored = { puja: ['pujo', 'durga'] };
		const index = search(undefined, undefined, undefined, async () => stored);
		const full = (id: string) =>
			Product.parse({ id, type: 'simple', sku: id, title: { en: id }, slug: id, basePriceINR: 100 });
		await index.indexProducts([]);
		expect(fetcher).not.toHaveBeenCalled();
		await index.indexProducts(
			Array.from({ length: 501 }, (_, n) => ({
				product: full(`p${n}`),
				variants: [],
				searchTerms: ['puja', 'পুজো'],
				showFirst: n === 0,
			})),
		);
		const writes = fetcher.mock.calls.filter((call) => String(call[0]).endsWith('/documents'));
		expect(writes).toHaveLength(2);
		const first = (JSON.parse(writes[0]?.[1].body as string) as Array<Record<string, unknown>>)[0];
		expect(first).toMatchObject({ searchTerms: 'puja পুজো', rankFirst: 0 });
		await index.updateSynonyms({ puja: ['pujo'] });
		const put = fetcher.mock.calls.find((call) => String(call[0]).endsWith('/settings/synonyms'));
		expect(put?.[1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ puja: ['pujo'] }) });
		fetcher.mockClear();
		await index.replaceIndex([]);
		const applied = JSON.parse(fetcher.mock.calls[0]?.[1].body as string) as Record<string, unknown>;
		expect(applied['synonyms']).toEqual({ puja: ['pujo', 'durga'] });
		// Without a store (the worker) the settings leave the index's synonyms as they are.
		const worker = search();
		fetcher.mockClear();
		await worker.applyCurrentSettings();
		expect(JSON.parse(fetcher.mock.calls[0]?.[1].body as string)).not.toHaveProperty('synonyms');
	});

	it('says search is down rather than falling through', async () => {
		await expect(search(undefined, '').search({ q: 'x' } as never)).rejects.toBeInstanceOf(SearchUnavailableError);
		fetcher.mockRejectedValueOnce(new Error('refused'));
		await expect(search().search({ q: 'x' } as never)).rejects.toBeInstanceOf(SearchUnavailableError);
		fetcher.mockResolvedValueOnce(reply(500));
		await expect(search().search({ q: 'x' } as never)).rejects.toBeInstanceOf(SearchUnavailableError);
	});
});

describe('the worker with many copies', () => {
	const jobContext = {
		name: 'worker-safety-net',
		holder: 'w',
		token: 't',
		startedAt: new Date(0),
		signal: new AbortController().signal,
	};

	it('runs the Redis safety net every five minutes: schedules again, then lost media work queued again', async () => {
		const registered: JobDefinition[] = [];
		const register = vi.spyOn(ScheduledJobs.prototype, 'register').mockImplementation((job) => {
			registered.push(job);
		});
		await started();
		register.mockRestore();
		const [net] = registered;
		expect(net).toMatchObject({ name: 'worker-safety-net', every: SAFETY_NET_EVERY_MS, record: 'work-only' });
		vi.clearAllMocks();
		expect(await net?.run(jobContext)).toBeUndefined();
		expect(hoisted.queue.registerSchedules).toHaveBeenCalledTimes(1);
		expect(hoisted.queue.registerSchedules).toHaveBeenCalledWith({ speed: 1 });
		expect(hoisted.reconcileJobs).toHaveBeenCalledTimes(1);
		const deps = (hoisted.reconcileJobs.mock.calls as unknown as Array<[{ now: () => Date }]>)[0]?.[0];
		expect(deps?.now()).toBeInstanceOf(Date);
		hoisted.reconcileJobs.mockResolvedValueOnce({ remade: 2, requeued: 1, failed: 0 });
		expect(await net?.run(jobContext)).toBe('Safety net: 2 jobs queued again, 1 put back, 0 ended as failed');
	});

	it('goes on with files that are brought in every two seconds, and says which one fails', async () => {
		const registered: JobDefinition[] = [];
		const register = vi.spyOn(ScheduledJobs.prototype, 'register').mockImplementation((job) => {
			registered.push(job);
		});
		const { Logger } = await import('@nestjs/common');
		const warn = vi.spyOn(Logger.prototype, 'warn');
		await started();
		register.mockRestore();
		const files = registered.find(({ name }) => name === 'worker-file-imports');
		expect(files).toMatchObject({ every: 2_000, leaseMs: 30_000, record: 'work-only' });
		const at = { byte: 0, line: 1, number: 1, row: 4 };
		const file = {
			id: 'imp_1',
			kind: 'unknown',
			state: 'removing',
			run: 3,
			begun: 0,
			singlyTo: 0,
			at,
			waiting: null,
		};
		hoisted.nextFile.mockResolvedValueOnce(file);
		hoisted.changeFile.mockImplementation(async (_id, _from, to) => ({ ...file, ...to }));
		expect(await files?.run(jobContext)).toBeUndefined();
		expect(warn).toHaveBeenCalledWith('File imp_1, at row 4: Error: No import of the kind unknown is known here');
		// It is tried again in a while.
		expect(hoisted.changeFile.mock.lastCall?.[2]).toMatchObject({ waiting: { for: 'again', times: 1 } });
		warn.mockRestore();
	});

	it('runs a recurring job under its lease and warns when its run cannot be recorded', async () => {
		const { Logger } = await import('@nestjs/common');
		const warn = vi.spyOn(Logger.prototype, 'warn');
		const { entry } = await started();
		hoisted.recordRun.mockRejectedValueOnce(new Error('not written'));
		await entry.handlers['gc']?.({ type: 'gc' } as never);
		expect(warn).toHaveBeenCalledWith('Run of worker-media-gc not recorded: not written');
		warn.mockRestore();
	});

	it('runs its recurring jobs JOB_SPEED times faster when the test stack asks', async () => {
		await started(config({ cluster: { jobSpeed: 60, drainDelayMs: 0 } }));
		expect(hoisted.queue.registerSchedules).toHaveBeenCalledWith({ speed: 60 });
	});

	it('is ready while it takes jobs, and not from the first moment of a stop', async () => {
		const { worker } = await started();
		expect(worker.isReady()).toBe(true);
		const closing = worker.close();
		expect(worker.isReady()).toBe(false);
		await closing;
		expect(WORKER_DRAIN_MS).toBe(75_000);
	});

	it('gives running jobs the grace, then goes on and leaves them to the queue', async () => {
		const { worker } = await started();
		hoisted.workerClose.mockImplementationOnce(() => new Promise(() => undefined));
		await worker.close(5);
		expect(hoisted.queue.close).toHaveBeenCalledTimes(1);
		expect(hoisted.rendererClose).toHaveBeenCalledTimes(1);
	});
});
