import type { EmailPicture, MediaAsset } from '@saha-textile/contracts';

import { addMonths, daysBetween, istDay } from '../days/days';
import type { MediaJobQueuePort } from '../ports/media-job-queue.port';
import { resolveImage } from './resolve-image';
import { EMAIL_PICTURE_ROLE, isEmailPictureKey } from './storage-keys';

/**
 * The email pictures leaving a photo (R6-1): those it holds that the photo's new set no longer does, when the photo
 * is deleted for good (`keepKeys` empty) or replaced. They are recorded, never deleted.
 */
export function emailPicturesLeaving(
	asset: Pick<MediaAsset, 'id' | 'derivatives' | 'displayName' | 'slug'>,
	keepKeys: ReadonlySet<string>,
	why: EmailPicture['why'],
	now: Date,
	by: string | null,
): EmailPicture[] {
	return asset.derivatives
		.filter((row) => isEmailPictureKey(row.storageKey) && !keepKeys.has(row.storageKey))
		.map((row) => ({
			key: row.storageKey,
			assetId: asset.id,
			photoName: asset.displayName ?? asset.slug,
			width: row.width,
			bytes: row.byteSize ?? 0,
			why,
			goneAt: now.toISOString(),
			goneBy: by,
			sentCount: 0,
			lastSentAt: null,
		}));
}

/** The cut-off for “last sent more than N years ago”: the same time on the same day in India, that many years back. */
export function emailPictureCutoff(sent: 'over_1y' | 'over_2y', now: Date): string {
	const today = istDay(now);
	const then = addMonths(today, sent === 'over_1y' ? -12 : -24);
	return new Date(now.getTime() - daysBetween(then, today) * 86_400_000).toISOString();
}

/**
 * The address an email shows a photo at: its largest email picture (a JPEG kept for good, so an email already sent keeps
 * its picture), else its smallest card picture, else nothing while the photo has none ready or is not public.
 */
export function emailPictureUrl(
	asset: MediaAsset,
	getUrl: (key: string) => string,
	versionId: string | null = null,
): string {
	const resolved = resolveImage({
		asset,
		getUrl,
		locale: 'en',
		fallbackLocale: 'en',
		roles: [EMAIL_PICTURE_ROLE, 'card'],
		versionId,
	});
	return resolved?.roles[EMAIL_PICTURE_ROLE]?.at(-1)?.url ?? resolved?.roles['card']?.[0]?.url ?? '';
}

/** Stopped photos read per pass. */
const STOPPED_BATCH = 200;

/**
 * Sends back to the worker every photo whose making stopped when its email picture was to be written at the first
 * layout's address (`email/{assetId}/…`, where storage refuses every write). Each is made again as a main photo is:
 * the pictures it lacks, its email picture among them, are written and the photo is ready again. The job is keyed by
 * the photo, so sending one twice queues it once, and a photo made since is no longer listed.
 */
export async function remakePhotosStoppedAtFirstHome(deps: {
	/** The stopped photos' ids in order, after `after`. */
	stopped: (after: string | null, limit: number) => Promise<string[]>;
	queue: Pick<MediaJobQueuePort, 'enqueue'>;
}): Promise<number> {
	let after: string | null = null;
	let sent = 0;
	for (;;) {
		const ids = await deps.stopped(after, STOPPED_BATCH);
		for (const assetId of ids) await deps.queue.enqueue({ type: 'reprocess', assetId, reason: 'primary' });
		sent += ids.length;
		const last = ids[STOPPED_BATCH - 1];
		if (last === undefined) return sent;
		after = last;
	}
}
