import type { AuditLog, MediaAsset } from '@saha-textile/contracts';

import type { EmailPictureRepository } from '../ports/email-picture.repository';
import type { AuditLogRepository } from '../ports/governance.repository';
import type { FileDeletions } from '../ports/media-job-queue.port';
import type { MediaAssetRepository } from '../ports/media.repository';
import { type OneStepDeps, inOneStep } from '../ports/one-step';
import type { StoragePort } from '../ports/storage.port';
import { FILES_WAIT_MS } from './delete-files';
import { emailPicturesLeaving } from './email-pictures';
import { publicKeys, storedKeys } from './library-use-cases';
import { MEDIA_INGEST_POLICY } from './policy';

export interface MediaGcDeps extends OneStepDeps {
	assets: MediaAssetRepository;
	storage: StoragePort;
	queue: FileDeletions;
	audit: Pick<AuditLogRepository, 'append'>;
	now: () => Date;
	newId: () => string;
	/** Email pictures of collected photos are recorded for Clean up, never deleted (R6-1); absent in scripts. */
	emailPictures?: Pick<EmailPictureRepository, 'keep'>;
}

export interface MediaGcReport {
	dryRun: boolean;
	softDeleted: string[];
	restored: string[];
	hardDeleted: string[];
}

const HOUR = 3_600_000;

/** A plain file, or a file named, placed or trashed on the Media page (step 1). */
export const keptOnMediaPage = (asset: MediaAsset): boolean =>
	asset.kind === 'file' || !!asset.folderId || !!asset.displayName || !!asset.trashedAt;
const PAGE = 200;
/** So many photos are saved in one step with the line about them: few, as each was asked about just before. */
export const COLLECT_TOGETHER = 20;

/**
 * Orphan collection (owner lock: soft delete, 30-day grace, then hard delete).
 *
 * Pass 1 soft-deletes live assets no owner references — skipping anything younger than the
 * recency guard, because an admin may have uploaded it a minute ago and not attached it yet.
 * Pass 2 takes soft-deleted assets past their grace: one that gained an owner meanwhile is
 * restored; the rest have their objects deleted and CDN URLs purged (as a queued job) and
 * their record removed.
 *
 * Twenty photos at a time are saved in one step with their audit line, and each one's references are
 * counted just before. A run that stops has a line for all it did, and the next one goes on.
 *
 * `dryRun` reports what would happen and writes nothing but one audit line. Every run leaves a line,
 * also one that found nothing.
 */
export const runMediaGarbageCollection = async (
	deps: MediaGcDeps,
	options: { dryRun: boolean },
): Promise<MediaGcReport> => {
	const now = deps.now();
	const { dryRun } = options;
	const report: MediaGcReport = { dryRun, softDeleted: [], restored: [], hardDeleted: [] };
	const found = { softDeleted: [] as MediaAsset[], restored: [] as MediaAsset[], hardDeleted: [] as MediaAsset[] };
	const waiting = () => found.softDeleted.length + found.restored.length + found.hardDeleted.length;
	const seen = new Set<string>();
	let lines = 0;

	/** What was found since the last step, with its line. */
	const save = async (): Promise<void> => {
		const [softDeleted, restored, hardDeleted] = [found.softDeleted, found.restored, found.hardDeleted].map(
			(assets) => assets.splice(0),
		) as [MediaAsset[], MediaAsset[], MediaAsset[]];
		if (!dryRun) for (const asset of hardDeleted) await askForFiles(deps, asset);
		const ids = (assets: readonly MediaAsset[]) => assets.map((asset) => asset.id);
		await inOneStep(deps, async (context) => {
			if (!dryRun) {
				for (const id of ids(softDeleted)) await deps.assets.softDelete(id, now.toISOString());
				for (const id of ids(restored)) await deps.assets.restore(id);
				for (const asset of hardDeleted) await forget(deps, asset);
			}
			const metadata = {
				dryRun,
				softDeleted: softDeleted.length,
				restored: restored.length,
				hardDeleted: hardDeleted.length,
				hardDeletedIds: ids(hardDeleted).slice(0, 500),
			};
			await deps.audit.append(runLine(deps.newId(), metadata, now), context);
		});
		report.softDeleted.push(...ids(softDeleted));
		report.restored.push(...ids(restored));
		report.hardDeleted.push(...ids(hardDeleted));
		lines += 1;
	};
	const add = async (what: keyof typeof found, asset: MediaAsset): Promise<void> => {
		found[what].push(asset);
		seen.add(asset.id);
		// A dry run saves nothing but its one line.
		if (!dryRun && waiting() >= COLLECT_TOGETHER) await save();
	};

	const createdBefore = new Date(now.getTime() - MEDIA_INGEST_POLICY.gcRecencyGuardHours * HOUR).toISOString();
	let afterId: string | null = null;
	for (;;) {
		const page = await deps.assets.listLiveCreatedBefore({ createdBefore, afterId, limit: PAGE });
		for (const asset of page) {
			// Files kept on the Media page are the owner's to manage: Trash removes them after 30
			// days. Only an upload abandoned on a form (no name, no folder) is collected here.
			if (keptOnMediaPage(asset)) continue;
			if ((await deps.assets.countReferences(asset.id)) > 0) continue;
			await add('softDeleted', asset);
		}
		if (page.length < PAGE) break;
		afterId = (page[page.length - 1] as MediaAsset).id;
	}

	const deletedBefore = new Date(now.getTime() - MEDIA_INGEST_POLICY.gcGraceDays * 24 * HOUR).toISOString();
	for (;;) {
		const orphans = await deps.assets.listOrphans({ deletedBefore, limit: PAGE });
		const work = orphans.filter((asset) => !seen.has(asset.id));
		if (work.length === 0) break;
		for (const asset of work)
			await add((await deps.assets.countReferences(asset.id)) > 0 ? 'restored' : 'hardDeleted', asset);
		if (dryRun || orphans.length < PAGE) break;
	}

	if (waiting() || !lines) await save();
	return report;
};

const runLine = (id: string, metadata: AuditLog['metadata'], now: Date): AuditLog => ({
	id,
	actorUserId: null,
	targetUserId: null,
	audience: 'system',
	action: 'media.gc.run',
	entityType: 'mediaAsset',
	entityId: null,
	severity: 'info',
	retentionTier: 'catalog_admin',
	diffs: [],
	metadata,
	requestId: null,
	ipHash: null,
	userAgentHash: null,
	createdAt: now.toISOString(),
});

type PurgeDeps = Pick<MediaGcDeps, 'assets' | 'storage' | 'queue' | 'emailPictures' | 'transactions'>;

/**
 * Asks for every stored file of a photo that is about to go, so that a stop leaves none behind. The job waits, then asks
 * the record: one that is still there, because the step that removes it was given up, keeps its files. A `queue` that
 * keeps the request in that step itself has nothing to wait for.
 */
const askForFiles = async (deps: PurgeDeps, asset: MediaAsset): Promise<void> => {
	const keys = storedKeys(asset);
	const urls = publicKeys(asset).map((key) => deps.storage.getUrl(key));
	if (keys.length) await deps.queue.enqueue({ type: 'delete-objects', keys, urls }, { delayMs: FILES_WAIT_MS });
};

/**
 * The record goes, in its caller's step. Its email pictures stay (R6-1): an email already sent shows them, so they are
 * recorded for Clean up › Email pictures, which alone deletes them.
 */
const forget = async (deps: PurgeDeps, asset: MediaAsset): Promise<void> => {
	const leaving = emailPicturesLeaving(asset, new Set(), 'deleted', new Date(), null);
	if (leaving.length) await deps.emailPictures?.keep(leaving);
	await deps.assets.hardDelete(asset.id);
};

/** A photo goes for good with every file it has, those a Replace left too; public addresses are cleared from the CDN. */
export const purgeAsset = async (deps: PurgeDeps, asset: MediaAsset): Promise<void> => {
	await askForFiles(deps, asset);
	await inOneStep(deps, () => forget(deps, asset));
};
