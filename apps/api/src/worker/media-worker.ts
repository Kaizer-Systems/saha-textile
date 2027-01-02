import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { CloudflareCdnPurge } from '@saha-textile/adapters-cdn-cloudflare';
import {
	MongoAuditLogRepository,
	MongoBalanceComparison,
	MongoBillParcelRowRepository,
	MongoBillParcelsRepository,
	MongoCommunicationSwitchRepository,
	MongoCountryHolidaysRepository,
	MongoCountryNotOfferedRepository,
	MongoCountryTimeZonesRepository,
	MongoCurrencyRepository,
	MongoTransactionManager,
	MongoCustomerRepository,
	MongoDatabaseRoom,
	MongoFileImportRepository,
	MongoFileImportRowRepository,
	MongoLanguageRepository,
	MongoMarketingConsentRepository,
	MongoMediaAssetRepository,
	MongoPromotionalSmsHoursRepository,
	MongoMediaFavouriteRepository,
	MongoMediaFolderRepository,
	MongoMediaProfileRepository,
	MongoEmailPictureRepository,
	MongoGiftCardDesignRepository,
	MongoMediaRoleRepository,
	MongoShareLinkRepository,
	MongoShipmentRepository,
	MongoMessageOutboxRepository,
	MongoNotificationSettingsRepository,
	MongoNotificationTemplateRepository,
	MongoOrderRepository,
	MongoProductInsightSetRepository,
	MongoInsightsRepository,
	MongoProductRelationRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoSearchTermRepository,
	MongoSiteSettingsRepository,
	MongoStockAlertRepository,
	MongoStorageLedgerRepository,
	MongoTaxInvoiceRepository,
	MongoMediaZipRepository,
	MongoChangeSignalRepository,
	MongoJobLeaseRepository,
	MongoJobRunRepository,
	MongoMediaWaitingWorkRepository,
	MongoWaitingMessageRepository,
	photosStoppedAtEmailFolder,
} from '@saha-textile/adapters-db-mongo';
import { YazlZipArchive } from '@saha-textile/adapters-archive-zip';
import { SharpImageAnalysis, SharpImageCodec } from '@saha-textile/adapters-image-sharp';
import { ChromiumDocumentRenderer, containerMemory } from '@saha-textile/adapters-pdf-chromium';
import {
	BullMqMediaJobQueue,
	type MediaJobHandlers,
	clearOldDocuments,
	startDocumentWorker,
	startLongDocumentWorker,
	startMediaWorker,
} from '@saha-textile/adapters-queue-bullmq';
import { SpacesStorageAdapter } from '@saha-textile/adapters-storage-spaces';
import { YouTubeDataApi } from '@saha-textile/adapters-youtube';
import { ExchangeRateApiFxAdapter } from '@saha-textile/adapters-fx';
import { LibphonenumberPhoneCodes, LibphonenumberPhoneCountry } from '@saha-textile/adapters-geo';
import {
	type CdnPurgePort,
	brandStripLogo,
	compareBalances,
	deliverStockAlerts,
	describeBalances,
	cutSwatch,
	deleteFiles,
	dropUnusedCut,
	processMainPhoto,
	processMediaAsset,
	sweepUnusedCuts,
	replaceMediaAsset,
	sweepKeptFiles,
	reconcileSeededRoles,
	remakePhotosStoppedAtFirstHome,
	checkProductVideos,
	copyYouTubePosters,
	finishDeletion,
	giveNewName,
	purgeMediaTrash,
	sweepUnfinishedUploads,
	refreshYouTubeFeed,
	runMediaGarbageCollection,
	runWeeklyInsight,
	checkSpaces,
	buildZip,
	sweepZips,
	measureWordSpots,
	reconcileMediaJobs,
	settleFailedPhoto,
	canBeMadeAgain,
	ParcelListWork,
	SmsSendWindow,
} from '@saha-textile/core-domain';

import { TRENDING_TOPIC } from '../common/change-topics';
import { shopLink } from '../common/shop-link';
import { sweepUnusedUploads } from '../gift-cards/unused-uploads';
import { storedSynonyms } from '../search/stored-synonyms';
import { type AppConfig, PDF_WAIT_MS } from '../config/app-config';
import {
	Draining,
	ScheduledJobs,
	StartupTasks,
	clusterHolder,
	clusterOptionsFrom,
	defineJob,
	defineStartupTask,
	ownCopyName,
} from '../infra/cluster';
import { CountryOffer } from '../countries/country-offer';
import { LanguageStore } from '../languages/language-store';
import { LogOnlyCdnPurgeAdapter } from '../infra/log-only-cdn-purge.adapter';
import { buildNotificationPort } from '../infra/notification-factory';
import { WaitingMediaJobs } from '../infra/waiting-media-jobs';
import { WaitingMessages } from '../infra/waiting-messages';
import { MeilisearchSearch, noProductsLoaded } from '../search/meilisearch-search';
import { catchUpSearch, drainSearchQueue, nightlySearchCheck } from '../search/search-release';
import { composePageBuilderJobs } from '../page-builder/page-go-live.worker';
import { fetchRatesIfDue } from '../fx/fx-fetch';
import { runInsightsRefresh } from '../insights/insights-refresh';
import { warmPage } from '../page-builder/page-warm';

import { composeAttributeFollow } from './attribute-follow';
import { composeBundleStockSync } from './bundle-stock-sync';
import { fileImportRound } from './file-import-round';
import { leaseScheduledHandlers } from './leased-schedules';
import { lostDocument } from './lost-document';
import { photosThatFit } from './room-for-photos';
import { stockAlertRunWords } from './stock-alert-run';
import {
	FILE_IMPORTS,
	FILE_IMPORTS_EVERY_MS,
	FILE_IMPORTS_LEASE_MS,
	SAFETY_NET,
	SAFETY_NET_EVERY_MS,
} from './timed-jobs';
import { rowIsStuck, rowsGoWithTheirJobs } from './waiting-rows';
import { composeWebsiteStockSync } from './website-stock-sync';

/** Batch size for the 15-minute stale sweep: bounded work per tick, never one giant job. */
const STALE_BATCH = 50;
/**
 * On a stop the worker takes no new job and gives the ones running this long to finish; a job still running then goes
 * back to the queue for another worker (every job is keyed and safe to run again). The container's stop grace must be
 * longer: 90 s.
 */
export const WORKER_DRAIN_MS = 75_000;

/** Waits for `work` at most `ms`; true when it finished in time. */
const finishedWithin = async (work: Promise<unknown>, ms: number): Promise<boolean> => {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<false>((done) => {
		timer = setTimeout(() => done(false), ms);
	});
	try {
		return await Promise.race([work.then(() => true as const), late]);
	} finally {
		clearTimeout(timer);
	}
};

/**
 * Composes the media worker: the same use cases the API enqueues, bound to the edge adapters
 * (sharp, Spaces, BullMQ, Cloudflare, YouTube). Runs as its own process — same image as the
 * API, different command — so image encoding never shares an event loop with HTTP.
 */
export const composeMediaWorker = async (config: AppConfig) => {
	const logger = new Logger('MediaWorker');
	const { key, secret, bucket, region, endpoint, cdnUrl } = config.spaces;
	if (!key || !secret || !bucket) {
		throw new Error('The media worker needs Spaces credentials (SPACES_KEY, SPACES_SECRET, SPACES_BUCKET).');
	}

	const assets = new MongoMediaAssetRepository();
	const roles = new MongoMediaRoleRepository();
	const profiles = new MongoMediaProfileRepository();
	const emailPictures = new MongoEmailPictureRepository();
	const settings = new MongoSiteSettingsRepository();
	const audit = new MongoAuditLogRepository();
	const transactions = new MongoTransactionManager();
	const storage = new SpacesStorageAdapter({ key, secret, bucket, region, endpoint, cdnUrl });
	const codec = new SharpImageCodec();
	const queue = new BullMqMediaJobQueue(config.redis);
	const waiting = new MongoMediaWaitingWorkRepository();
	const cdn: CdnPurgePort =
		config.media.cloudflareZoneId && config.media.cloudflarePurgeToken
			? new CloudflareCdnPurge({
					zoneId: config.media.cloudflareZoneId,
					apiToken: config.media.cloudflarePurgeToken,
				})
			: new LogOnlyCdnPurgeAdapter();
	const youtube = config.media.youtubeApiKey ? new YouTubeDataApi({ apiKey: config.media.youtubeApiKey }) : null;
	const now = () => new Date();
	const notifications = buildNotificationPort(config, {
		settings: new MongoNotificationSettingsRepository(),
		templates: new MongoNotificationTemplateRepository(),
		outbox: new MongoMessageOutboxRepository(),
		offers: new MongoMarketingConsentRepository(),
		switches: new MongoCommunicationSwitchRepository(),
		// The same offer SMS window as the API's, so a marketing SMS sent from here keeps each country's hours.
		smsWindow: new SmsSendWindow(
			{
				phones: new LibphonenumberPhoneCountry(),
				zones: new MongoCountryTimeZonesRepository(),
				holidays: new MongoCountryHolidaysRepository(),
			},
			new MongoPromotionalSmsHoursRepository(),
		),
		// The worker follows no change signals, so it reads the list again every 30 seconds.
		countries: new CountryOffer(new MongoCountryNotOfferedRepository(), new LibphonenumberPhoneCodes()),
	});

	// One schedule, any copy (droplet brief R3-A): leases and run records in MongoDB, on the database's clock.
	const leases = new MongoJobLeaseRepository();
	const runs = new MongoJobRunRepository();
	const holder = clusterHolder('worker', await ownCopyName({ warn: (message) => logger.warn(message) }));
	const cluster = clusterOptionsFrom(config);
	const draining = new Draining(cluster);
	const scheduled = new ScheduledJobs(leases, runs, holder, cluster, draining);
	const startupTasks = () => new StartupTasks(leases, new MongoChangeSignalRepository(), holder, cluster, draining);

	/** A line in the edit log about what the worker did by itself (`by` null) or finished for a person. */
	const mediaLine = (action: string, metadata: Record<string, unknown>, by: string | null = null) =>
		audit.append({
			id: `audit_${randomUUID()}`,
			actorUserId: by,
			targetUserId: null,
			audience: by ? 'admin' : 'system',
			action,
			entityType: 'media',
			entityId: null,
			severity: action === 'media.delete_forever' ? 'warn' : 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: now().toISOString(),
		});

	const processDeps = {
		transactions,
		assets,
		roles,
		storage,
		codec,
		queue,
		now,
		brandLogo: () => brandStripLogo({ settings, assets, storage }),
		profiles,
		// An icon's Brand colour fill: the Brand Kit's theme colour.
		brandColour: async () => (await settings.get('brand'))?.themeColor ?? null,
		emailPictures,
		// A Replace has the photo's swatch cuts cut again (brief P11).
		cuts: assets,
		warn: (message: string) => logger.warn(message),
	};
	const folders = new MongoMediaFolderRepository();
	/**
	 * A photo's made sizes are part of the size its folder shows: once they are made the folder is counted again. The
	 * photo is ready without it, so a count that fails is left to the nightly storage check.
	 */
	const andCount = async <T>(assetId: string, making: Promise<T>): Promise<T> => {
		const made = await making;
		try {
			const folderId = (await assets.findById(assetId))?.folderId;
			if (folderId) await folders.recount([folderId]);
		} catch (error) {
			logger.warn(`The folder of ${assetId} is counted again tonight: ${String(error)}`);
		}
		return made;
	};
	// The worker reads Settings › Languages too: search documents carry every added language.
	const languages = new LanguageStore(new MongoLanguageRepository(), config);
	await languages.refresh().catch((error: unknown) => logger.warn(`Languages from ACTIVE_LOCALES: ${String(error)}`));
	languages.start();
	// Every search copy takes every change; a copy rebuilt here gets the admin's search words from MongoDB.
	const search = new MeilisearchSearch(
		config.search.hosts,
		config.search.apiKey,
		noProductsLoaded,
		config.search.index,
		() => languages.content(),
		storedSynonyms(new MongoSearchTermRepository()),
	);

	const syncWebsiteStock = composeWebsiteStockSync();
	const syncBundleStock = composeBundleStockSync();
	const followAttributes = composeAttributeFollow(now);

	// Folder downloads as .zip (media step 5).
	const zipRecords = new MongoMediaZipRepository();
	const ledger = new MongoStorageLedgerRepository();
	const zipDeps = {
		zips: zipRecords,
		folders,
		browse: assets,
		assets,
		storage,
		archive: new YazlZipArchive(),
		now,
	};

	// Page Builder (step 7): Go Lives waiting for pictures, the nightly check and History upkeep.
	const pageBuilder = composePageBuilderJobs(languages, storage, queue);
	const waitingRows = new MongoWaitingMessageRepository();
	const filesGo = new WaitingMediaJobs(new WaitingMessages(waitingRows), queue, assets);

	const plainHandlers: MediaJobHandlers = {
		'page-go-live-waiting': async () => {
			const went = await pageBuilder.waiting();
			if (went) logger.log(`Page Builder: ${went} waiting Go Live went live`);
			return { went };
		},
		// The words check (Page Builder SG-1): one version's word spots, measured once.
		'word-spots': async (job) => {
			const outcome = await measureWordSpots(
				{ assets, storage, analysis: new SharpImageAnalysis(), spots: assets },
				{ assetId: job.assetId, versionId: job.versionId },
			);
			return { outcome };
		},
		// FX-8: just after a switch, the shop is asked for the page in each shop language.
		'page-warm': async (job) => {
			const result = await warmPage(
				{ origin: config.media.shopOrigin ?? null, locales: languages.shop(), fetch },
				job.pageType,
			);
			logger.log(
				`Page Builder warm ${job.pageType} (${job.at}): ${result.skipped ?? result.statuses.join(', ')}`,
			);
			return result;
		},
		// One Insights refresh at a time anywhere (N-14): a page in an API copy may be running one this moment.
		'insights-refresh': async () => {
			const result = await runInsightsRefresh(new MongoInsightsRepository(), 'changed', now(), {
				leases,
				holder,
			});
			if (!result) return { skipped: 'refreshing-elsewhere' };
			if (result.orders) logger.log(`Insights: ${result.orders} orders, ${result.rows} rows`);
			return result;
		},
		'insights-nightly': async () => {
			const result = await runInsightsRefresh(new MongoInsightsRepository(), 'recent', now(), { leases, holder });
			// The nightly run must not be lost to a page's refresh: failing it lets the queue try again shortly.
			if (!result) throw new Error('Insights nightly waits: another refresh is running');
			logger.log(`Insights nightly: ${result.orders} orders, ${result.rows} rows`);
			return result;
		},
		'fx-fetch-due': async () => {
			const result = await fetchRatesIfDue({
				settings,
				currencies: new MongoCurrencyRepository(),
				fx: new ExchangeRateApiFxAdapter({ apiKey: config.fx.exchangeRateApiKey ?? null }),
				transactions,
			});
			if (result && !result.ok)
				logger.warn(`Exchange rates: the daily fetch failed (${result.problem ?? 'no reason'})`);
			else if (result) logger.log(`Exchange rates: updated ${result.updated.join(', ') || 'nothing'}`);
			return result;
		},
		'page-builder-nightly': async () => {
			const result = await pageBuilder.nightly();
			logger.log(
				`Page Builder nightly: ${result.withProblems} layouts to fix, ${result.pruned} old revisions removed`,
			);
			return result;
		},
		process: ({ assetId }) => andCount(assetId, processMediaAsset(processDeps, { assetId, reprocess: false })),
		reprocess: ({ assetId, reason }) => {
			if (reason === 'primary') return andCount(assetId, processMainPhoto(processDeps, { assetId }));
			if (reason === 'slug') return andCount(assetId, giveNewName(processDeps, { assetId }));
			return andCount(assetId, processMediaAsset(processDeps, { assetId, reprocess: true }));
		},
		replace: ({ assetId }) => andCount(assetId, replaceMediaAsset(processDeps, { assetId })),
		// A cut replaced on a value (owner, 22 Nov 2026): deleted for good, with its files, once nothing uses it.
		'drop-cut': async (job) => {
			const outcome = await dropUnusedCut({ assets, storage, queue }, { assetId: job.assetId });
			logger.log(`Swatch cut ${job.assetId}: ${outcome}`);
			return outcome;
		},
		// Every day: cuts nothing uses, made over a day ago (a pop-up's cut never saved), go for good.
		'cut-sweep': async () => {
			const dropped = await sweepUnusedCuts({ assets, storage, queue, cuts: assets, now });
			logger.log(`Swatch cut sweep: ${dropped} deleted`);
			return dropped;
		},
		// A swatch cut (brief P11): its square from the photo's original, then its swatch sizes.
		cut: (job) =>
			cutSwatch(
				{
					...processDeps,
					cutter: codec,
					process: (assetId) => processMediaAsset(processDeps, { assetId, reprocess: true }),
				},
				{ assetId: job.assetId },
			),
		// A folder download (media step 5, A30): the .zip is written into Spaces file by file.
		zip: async (job) => {
			const outcome = await buildZip(zipDeps, { zipId: job.zipId });
			logger.log(`.zip ${job.zipId}: ${outcome}`);
		},
		// Every hour: .zip files past their 24 hours, and cancelled or failed ones, are deleted and stop counting.
		'zip-sweep': async () => {
			const swept = await sweepZips({
				zips: zipRecords,
				storage,
				releaseHold: (id) => ledger.release(id),
				now,
			});
			if (swept) logger.log(`.zip sweep: ${swept} deleted`);
		},
		// The nightly Spaces check (R5-5): missing pictures the website uses, and files no record knows.
		'spaces-check': async () => {
			const result = await checkSpaces(
				{
					listKeys: (prefix) => storage.listKeys(prefix),
					listAfter: (id, limit) => assets.listAfter(id, limit),
					findManyByIds: (ids) => assets.findManyByIds(ids),
					whereUsed: (ids) => assets.whereUsed(ids),
				},
				now(),
			);
			await settings.set('media_nightly_check', result);
			// The files and size each folder shows (`mediaFolders`): whatever a stop or a clean-up left out of them.
			const recounted = await folders.recountWrong();
			if (recounted) logger.log(`Media folders: ${recounted} counted again`);
			logger.log(
				`Spaces check: ${result.filesInSpaces} files, ${result.missingCount} used photos missing files, ${result.unrecorded.count} files without a record`,
			);
			return { missing: result.missingCount, unrecorded: result.unrecorded.count, recounted };
		},
		'kept-files-sweep': async () => {
			const swept = await sweepKeptFiles({ assets, queue, storage: processDeps.storage }, now());
			if (swept > 0) logger.log(`Kept files: ${swept} photos' files from before a Replace deleted after 7 days`);
			return swept;
		},
		'delete-media': (job) =>
			finishDeletion(
				{
					assets,
					stars: new MongoMediaFavouriteRepository(),
					links: new MongoShareLinkRepository(),
					emailPictures,
					storage,
					cdn,
					queue,
					now,
					transactions,
					record: mediaLine,
				},
				job,
			),
		'delete-objects': async (job) => {
			const files = await deleteFiles({ assets, emailPictures, storage, cdn, queue, now }, job);
			if (files.kept) logger.log(`Files: ${files.kept} not deleted, something still names them`);
			if (files.unknown.length)
				logger.warn(`Files not deleted, they belong to no photo: ${files.unknown.slice(0, 20).join(', ')}`);
			return files;
		},
		purge: (job) => cdn.purgeUrls(job.urls),
		gc: async () => {
			const report = await runMediaGarbageCollection(
				{
					assets,
					storage,
					queue,
					audit,
					now,
					newId: () => `audit_${randomUUID()}`,
					emailPictures,
					transactions,
				},
				{ dryRun: !config.media.gcLive },
			);
			logger.log(
				`GC ${report.dryRun ? '(dry run) ' : ''}soft-deleted ${report.softDeleted.length}, restored ${report.restored.length}, hard-deleted ${report.hardDeleted.length}`,
			);
			return report;
		},
		'youtube-refresh': async () => {
			if (!youtube) {
				logger.warn('YouTube refresh skipped: YOUTUBE_API_KEY is not set');
				return { skipped: 'not_configured' };
			}
			const refreshed = await refreshYouTubeFeed({ youtube, settings, now, transactions });
			// Our CDN copies of the pictures; a failure here never undoes the refreshed list.
			const posters = await copyYouTubePosters({ youtube, codec, storage, cdn, settings }).catch((error) => {
				logger.warn(`YouTube posters not copied: ${String(error)}`);
				return null;
			});
			return { ...refreshed, posters };
		},
		'reprocess-stale': async () => {
			let queued = 0;
			for (const role of await roles.list()) {
				for (const asset of await assets.listStaleForRole({
					role: role.key,
					version: role.version,
					limit: STALE_BATCH,
				})) {
					if (!asset.originalStorageKey || !canBeMadeAgain(asset)) continue;
					await queue.enqueue({ type: 'reprocess', assetId: asset.id, reason: 'ladder' });
					queued += 1;
				}
			}
			return { queued };
		},
		'product-videos-check': async () => {
			if (!youtube) {
				logger.warn('Product video check skipped: YOUTUBE_API_KEY is not set');
				return { skipped: 'not_configured' };
			}
			const result = await checkProductVideos({ products: new MongoProductRepository(), youtube, now });
			logger.log(`Product videos: ${result.checked} checked, ${result.gone} gone, ${result.back} back`);
			return result;
		},
		'weekly-insight': async () => {
			const result = await runWeeklyInsight({
				orders: new MongoOrderRepository(),
				products: new MongoProductRepository(),
				relations: new MongoProductRelationRepository(),
				insightSets: new MongoProductInsightSetRepository(),
				transactions,
				now,
			});
			logger.log(`Weekly insight ${result.insightSetId}: ${result.relations} relations`);
			// The week's bestsellers fill Trending until clicks do: every API copy starts its lists afresh.
			await new MongoChangeSignalRepository()
				.bump(TRENDING_TOPIC)
				.catch((error: unknown) => logger.warn(`Trending not refreshed in the API copies: ${String(error)}`));
			return result;
		},
		'search-outbox': async () => {
			// What the website may sell first: a location's switch changes its products' stock, and their sets with it.
			const recounted = await syncWebsiteStock();
			if (recounted) logger.log(`Website stock worked out again after ${recounted} location(s) changed`);
			// Then the sets: a piece sold changes the stock of every set holding it, and the sets then go to search too.
			const sets = await syncBundleStock();
			if (sets.pieces) logger.log(`Set stock: ${sets.sets} sets worked out after ${sets.pieces} products moved`);
			for (const { productId, error } of sets.failed)
				logger.warn(`Set stock: the sets holding ${productId} wait for the next pass (${error})`);
			const result = await drainSearchQueue(search);
			if (result.indexed + result.removed + result.failed > 0) {
				logger.log(
					`Search queue: ${result.indexed} indexed, ${result.removed} removed, ${result.failed} still waiting`,
				);
			}
			return result;
		},
		// An attribute that fails keeps its place for the next pass and fails this run, once the others have followed.
		'attribute-changes': async () => {
			const result = await followAttributes();
			if (result.products) logger.log(`Changed attributes: ${result.products} products follow them`);
			if (result.failed.length)
				throw new Error(result.failed.map(({ code, error }) => `attribute ${code}: ${error}`).join('; '));
			return result;
		},
		'search-check': async () => {
			const result = await nightlySearchCheck(search);
			logger.log(
				`Search check: ${result.live} live, ${result.indexed} indexed, ${result.missing} missing, ${result.extra} extra, ${result.requested} queued`,
			);
			return result;
		},
		// Names what differs and corrects nothing. A figure that couldn't be read fails the run, so the queue tries again.
		'balance-check': async () => {
			const result = await compareBalances({
				balances: new MongoBalanceComparison(),
				found: (figure, { name, says }) => logger.warn(`Balances check, ${figure}: ${name}: ${says}`),
			});
			const said = describeBalances(result);
			if (result.figures.some(({ stopped }) => stopped !== null)) throw new Error(said);
			logger.log(`Balances check: ${said}`);
			return said;
		},
		'trash-purge': async () => {
			const result = await purgeMediaTrash(
				{
					emailPictures,
					actor: null,
					folders,
					files: assets,
					assets,
					stars: new MongoMediaFavouriteRepository(),
					links: new MongoShareLinkRepository(),
					filesGo,
					publicUrl: (key) => storage.getUrl(key),
					transactions,
					record: mediaLine,
				},
				now(),
			);
			if (result.files + result.folders > 0) {
				logger.log(`Trash: ${result.files} files and ${result.folders} folders removed after 30 days`);
			}
			return result;
		},
		'upload-sweep': async () => {
			const ledger = new MongoStorageLedgerRepository();
			const swept = await sweepUnfinishedUploads(
				{
					files: assets,
					assets,
					queue,
					release: (holdId) => ledger.release(holdId),
					transactions,
					record: mediaLine,
				},
				now(),
			);
			if (swept) logger.log(`Uploads: ${swept} never finished, removed after a day`);
			const unused = await sweepUnusedUploads(
				{ storage, designs: new MongoGiftCardDesignRepository(), record: mediaLine },
				now(),
			);
			if (unused) logger.log(`Gift card pictures: ${unused} never saved, removed after a day`);
			return { swept: swept + unused };
		},
		'stock-alerts': async () => {
			const result = await deliverStockAlerts({
				alerts: new MongoStockAlertRepository(),
				products: new MongoProductRepository(),
				variants: new MongoProductVariantRepository(),
				customers: new MongoCustomerRepository(),
				media: assets,
				storage,
				// The product page in the customer's language when the shop shows it, else English.
				productUrl: (slug, locale) =>
					shopLink(
						config.media.shopOrigin,
						locale && languages.shop().includes(locale) ? locale : 'en',
						`/product/${slug}`,
					),
				notifications,
				outbox: new MongoMessageOutboxRepository(),
				now,
			});
			// A run skipped while back-in-stock emails are off keeps its reason in its run record.
			const said = stockAlertRunWords(result);
			logger.log(said);
			return result.skipped ? said : result;
		},
	};

	// Recurring jobs, each run under its own lease, so runs never overlap however many worker copies run (N-15).
	const leased = leaseScheduledHandlers(plainHandlers, {
		leases,
		runs,
		holder,
		warn: (message) => logger.warn(message),
	});
	const handlers = rowsGoWithTheirJobs(leased, waitingRows, (message) => logger.warn(message));

	// The Redis safety net (owner pick R3-D a): schedulers lost with Redis come back, and media work the database says
	// is waiting but Redis no longer holds is queued again under its own key. One worker copy at a time runs it.
	scheduled.register(
		defineJob({
			name: SAFETY_NET,
			every: SAFETY_NET_EVERY_MS,
			leaseMs: 4 * 60_000,
			record: 'work-only',
			run: async () => {
				await queue.registerSchedules({ speed: config.cluster.jobSpeed });
				const found = await reconcileMediaJobs({
					waiting,
					jobs: queue,
					now,
				});
				if (found.remade + found.requeued + found.failed === 0) return;
				const said = `Safety net: ${found.remade} jobs queued again, ${found.requeued} put back, ${found.failed} ended as failed`;
				logger.warn(said);
				return said;
			},
		}),
	);

	// Before taking jobs: the seeded image roles, so the first photo is made with every size (same result twice).
	const beforeJobs = startupTasks();
	beforeJobs.register(
		defineStartupTask({
			name: 'media-roles',
			safeTwice: 'keyed',
			run: async () => {
				const reconciled = await reconcileSeededRoles(roles);
				return reconciled.length > 0 ? `Media roles reconciled: ${reconciled.join(', ')}` : undefined;
			},
		}),
	);
	// And the PDFs that Redis kept before 31 Dec 2026: a Redis that is full of them takes no schedule and no job.
	beforeJobs.register(
		defineStartupTask({
			name: 'old-documents',
			safeTwice: 'keyed',
			run: async () => {
				const { events, jobs } = await clearOldDocuments(config.redis);
				return events + jobs > 0 ? `${events} events and ${jobs} finished jobs let go` : undefined;
			},
		}),
	);
	await beforeJobs.onApplicationBootstrap();
	await queue.registerSchedules({ speed: config.cluster.jobSpeed });
	const memory = containerMemory();
	const media = photosThatFit(handlers, assets, storage, memory);
	// Files that are brought in, of any size: a batch after the other, beside the photos as it fits.
	const bringIn = fileImportRound(
		{
			imports: new MongoFileImportRepository(),
			rows: new MongoFileImportRowRepository(),
			files: storage,
			transactions,
			database: new MongoDatabaseRoom(),
			// Each kind of file brings how its rows are read, matched and written.
			works: [
				new ParcelListWork(
					new MongoBillParcelsRepository(),
					new MongoBillParcelRowRepository(),
					new MongoShipmentRepository(),
					new MongoTaxInvoiceRepository(),
				),
			],
			onFault: (error, file) => logger.warn(`File ${file.id}, at row ${file.at.row}: ${String(error)}`),
		},
		media.beside,
	);
	scheduled.register(
		defineJob({
			name: FILE_IMPORTS,
			every: FILE_IMPORTS_EVERY_MS,
			leaseMs: FILE_IMPORTS_LEASE_MS,
			record: 'work-only',
			run: ({ signal }) => bringIn(signal),
		}),
	);
	const worker = startMediaWorker({
		connection: config.redis,
		handlers: media.handlers,
		concurrency: config.media.workerConcurrency,
		onFailed: (job, error) => {
			logger.warn(`Job ${job?.name ?? '?'} ${job?.id ?? ''} failed: ${error.message}`);
			const work = job?.finishedOn ? job.data : null;
			if (work)
				rowIsStuck(waitingRows, work, error).catch((problem: unknown) =>
					logger.warn(`${work.type}: its row doesn't say that it failed: ${String(problem)}`),
				);
			if (work?.type === 'process' || work?.type === 'reprocess' || work?.type === 'cut')
				settleFailedPhoto({ assets, waiting }, work.assetId, error.message.slice(0, 500)).catch(
					(problem: unknown) =>
						logger.warn(`Photo ${work.assetId} not settled after its job failed: ${String(problem)}`),
				);
		},
	});
	logger.log(`Media worker consuming with concurrency ${config.media.workerConcurrency}`);

	// Business documents (owner decision 2026-11-17): one browser, opened on the first PDF and closed after a minute
	// without work. One document, or one part of a long one, is drawn at a time: a part is sized to fit beside the
	// worker's own memory (`DRAWN_IN_ONE_GO`), and two together need more than the worker has.
	const documents = new ChromiumDocumentRenderer({
		channel: config.documents.chromiumChannel,
		executablePath: config.documents.chromiumExecutable,
		noSandbox: config.documents.noSandbox,
		timeoutMs: config.documents.renderTimeoutMs,
		// A second less than the API waits, so that its answer is still heard.
		waitMs: PDF_WAIT_MS - 1_000,
		idleCloseMs: 60_000,
		concurrency: 1,
		memory,
		others: media.others,
	});
	// Papers too long for one go have a queue of their own: they are drawn in parts, and others between two parts.
	const documentWorkers = [
		startDocumentWorker(config.redis, documents, 1),
		startLongDocumentWorker(config.redis, documents),
	];
	for (const one of documentWorkers) one.on('failed', (job, error) => logger.warn(lostDocument(job, error)));
	let consuming = true;
	scheduled.onApplicationBootstrap();

	const afterJobs = startupTasks();
	// After the queues are served: photos whose making stopped where email pictures were first written (the folder
	// storage never writes in) are sent back to be made, once per release by one worker copy. It runs here, in the
	// release that writes email pictures in their own folder, and never as a data migration: those run while the old
	// worker still takes jobs.
	afterJobs.register(
		defineStartupTask({
			name: 'email-pictures-home',
			safeTwice: 'lease',
			leaseMs: 5 * 60_000,
			run: async () => {
				const sent = await remakePhotosStoppedAtFirstHome({ stopped: photosStoppedAtEmailFolder, queue });
				return sent
					? `Email pictures: ${sent} photos stopped at the email folder sent back to be made`
					: undefined;
			},
		}),
	);
	// Then the changes the old release took while this one's search index was built or switched in, replayed once per
	// release by one worker copy. It may wait for the search server; jobs never wait for it.
	afterJobs.register(
		defineStartupTask({
			name: 'search-catch-up',
			safeTwice: 'lease',
			leaseMs: 5 * 60_000,
			run: async () => {
				const replayed = await catchUpSearch(search);
				return replayed ? `Search caught up: ${replayed} changes replayed` : undefined;
			},
		}),
	);
	void afterJobs.onApplicationBootstrap();

	let held = false;
	return {
		/** True while the worker takes jobs: false from the first moment of a stop. */
		isReady: () => consuming && !draining.isDraining(),
		/** Taken out of the work by the server's host helper (droplet brief R2-A, Copies › Take out). */
		isHeld: () => held,
		/** Takes no new job, from any queue; the running ones finish. */
		hold: () => {
			held = true;
			void worker.pause();
			for (const one of documentWorkers) void one.pause();
			logger.log('Held: no new jobs until put back');
		},
		resume: () => {
			held = false;
			worker.resume();
			for (const one of documentWorkers) one.resume();
			logger.log('Put back: taking jobs again');
		},
		/**
		 * Stops taking jobs at once, lets the running ones finish within `graceMs`, and gives back every lease (the
		 * scheduled runs release theirs as they end; the safety net's timer stops). A job still running after the grace
		 * goes back to the queue for another worker once its lock lapses.
		 */
		async close(graceMs = WORKER_DRAIN_MS) {
			consuming = false;
			const jobsDone = Promise.all([worker, ...documentWorkers].map((one) => one.close()));
			const [finished] = await Promise.all([finishedWithin(jobsDone, graceMs), draining.start('stop')]);
			if (!finished)
				logger.warn(`Jobs still running after ${graceMs / 1000} s go back to the queue for another worker`);
			languages.onModuleDestroy();
			await documents.close();
			await queue.close();
		},
	};
};
