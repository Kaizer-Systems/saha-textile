import type { ImageDerivative, MediaAsset } from '@saha-textile/contracts';

import { type ProcessMediaAssetDeps, type ProcessOutcome, processMediaAsset } from './process-asset';
import { isMeasured, ownOriginal } from './replace-photo';

/** The web file name in a picture file's address (`storage-keys.ts`); null for an address of another shape. */
const nameWorn = ({ storageKey, role }: Pick<ImageDerivative, 'storageKey' | 'role'>): string | null => {
	const stem = /([^/]*)-\d+w-[0-9a-f]{8}\.[a-z]+$/.exec(storageKey)?.[1];
	if (stem === undefined) return null;
	// An email picture's own folder says what it is, so its name doesn't.
	const ending = `-${role.replace(/_/g, '-')}`;
	return stem.endsWith(ending) ? stem.slice(0, -ending.length) : stem;
};

/** Whether the photo has files and each of them carries the web file name its record has. */
export const wearsItsName = (asset: Pick<MediaAsset, 'slug' | 'derivatives'>): boolean =>
	asset.derivatives.length > 0 && asset.derivatives.every((file) => nameWorn(file) === asset.slug);

/**
 * The worker's job for a new web file name that was saved on a photo without versions: its files are made again under the
 * name the record has now, so of two names the newer one wins, whichever job ends last. Asked for twice, the second does
 * nothing.
 *
 * - Versions added before this job came left the older files as they were: the photo is made again as a Replace makes it
 *   (R5-6), which its record tells of from then on.
 * - A run that has the photo may have failed by the time it ends, so this job is tried again after it.
 */
export const giveNewName = async (deps: ProcessMediaAssetDeps, input: { assetId: string }): Promise<ProcessOutcome> => {
	const photo = await deps.assets.findById(input.assetId);
	// Without its original nothing can be made again: the files keep the name they have.
	if (!photo || photo.deletedAt || !isMeasured(photo) || wearsItsName(photo)) return { status: 'not_claimed' };
	if (photo.versions?.length) {
		const run = ownOriginal(photo, { reason: 'rename', slug: photo.slug }, null, deps.now());
		if (!(await deps.assets.startReplace(photo.id, run))) throw new PhotoBusy(photo.id);
		await deps.queue.enqueue({ type: 'replace', assetId: photo.id });
		return { status: 'ready', rendered: 0, skipped: 0 };
	}
	const outcome = await processMediaAsset(deps, { assetId: photo.id, reprocess: true });
	if (outcome.status === 'not_claimed') throw new PhotoBusy(photo.id);
	return outcome;
};

/** Another run has the photo. Nothing is wrong: the work is done after that run. */
export class PhotoBusy extends Error {
	constructor(assetId: string) {
		super(`Photo ${assetId} is busy: its new web file name is given after that`);
		this.name = 'PhotoBusy';
	}
}
