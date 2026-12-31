import type { MediaAsset, MediaNightlyCheck } from '@saha-textile/contracts';

import { shownDerivatives } from './resolve-image';
import { isFirstHomeEmailPictureKey } from './storage-keys';

/** At most this many missing photos and unrecorded files are kept by name in the result. */
const LISTED = 50;
const SAMPLE = 20;
const BATCH = 500;

interface StoredFile {
	key: string;
	bytes: number;
}

export interface SpacesCheckDeps {
	/** Every stored file under the prefix, in the order of the keys, as an S3 listing gives them. */
	listKeys(prefix: string): AsyncIterable<StoredFile>;
	/** The next records after this id, deleted ones too, in id order: '' begins, and an empty list is the end. */
	listAfter(id: string, limit: number): Promise<MediaAsset[]>;
	findManyByIds(ids: readonly string[]): Promise<MediaAsset[]>;
	/** Where the website uses each of these photos; one it uses nowhere is left out. */
	whereUsed(ids: readonly string[]): Promise<Map<string, string[]>>;
}

/** The files stored for one photo or file. */
interface StoredPhoto {
	id: string;
	folder: string;
	bytes: number;
	keys: string[];
}

/** `media/{assetId}/`: where a photo's files are, and by what the listing puts one photo before another. */
const folderOf = (assetId: string): string => `media/${assetId}/`;
/** The photo or file a stored key belongs to; null for a file of no photo. */
const assetOf = (key: string): string | null => /^media\/(med_[^/]+)\//.exec(key)?.[1] ?? null;

/** The stored files photo by photo, one photo held at a time; `all` counts every file of the listing. */
async function* storedPhotos(files: AsyncIterable<StoredFile>, all: { files: number; bytes: number }) {
	let photo = null as StoredPhoto | null;
	for await (const { key, bytes } of files) {
		all.files += 1;
		all.bytes += bytes;
		const id = assetOf(key);
		if (!id) continue;
		if (photo?.id !== id) {
			const folder = folderOf(id);
			if (photo) {
				// Out of order, a photo's files could still come later, and it would be named as lost.
				if (folder < photo.folder) throw new Error(`The storage listing is not in order: ${key} came late`);
				yield photo;
			}
			photo = { id, folder, bytes: 0, keys: [] };
		}
		photo.bytes += bytes;
		photo.keys.push(key);
	}
	if (photo) yield photo;
}

/** The files of this photo that the website shows and that are not stored. */
function lostFiles(asset: MediaAsset, keys: readonly string[]): number {
	if (asset.deletedAt || asset.kind !== 'image' || asset.processing.state !== 'ready') return 0;
	const stored = new Set(keys);
	// An email picture at the first layout's address lies outside `media/`, so the listing never holds it: it is not
	// counted as lost.
	return shownDerivatives(asset).filter(
		(file) => !stored.has(file.storageKey) && !isFirstHomeEmailPictureKey(file.storageKey),
	).length;
}

/**
 * The nightly Spaces check (Media brief R5-5, “Settled”; media step 5). Lists what Spaces holds under `media/`,
 * then (1) confirms every picture a page uses really exists — a photo the website shows with a file gone is named
 * with where it is used — and (2) counts files Spaces holds that no record knows (made by other tools, or left
 * behind). It changes nothing: the result is kept for the Media page and the bell.
 *
 * The listing and the records are gone through side by side, both in id order, a batch of records at a time: neither is
 * ever held whole.
 */
export async function checkSpaces(deps: SpacesCheckDeps, now: Date): Promise<MediaNightlyCheck> {
	const all = { files: 0, bytes: 0 };
	const missing: MediaNightlyCheck['missing'] = [];
	let missingCount = 0;
	const unrecorded: MediaNightlyCheck['unrecorded'] = { count: 0, bytes: 0, sample: [] };

	const nameLost = async (lost: ReadonlyArray<{ asset: MediaAsset; files: number }>) => {
		if (!lost.length) return;
		const places = await deps.whereUsed(lost.map((row) => row.asset.id));
		for (const { asset, files } of lost) {
			const usedOn = places.get(asset.id);
			if (!usedOn) continue;
			missingCount += 1;
			if (missing.length < LISTED)
				missing.push({ assetId: asset.id, name: asset.displayName ?? asset.slug, usedOn, files });
		}
	};

	const strangers: StoredPhoto[] = [];
	const countStrangers = async () => {
		// A photo added since its part of the records was read has one now.
		const known = new Set((await deps.findManyByIds(strangers.map((photo) => photo.id))).map((asset) => asset.id));
		for (const photo of strangers.splice(0)) {
			if (known.has(photo.id)) continue;
			unrecorded.count += photo.keys.length;
			unrecorded.bytes += photo.bytes;
			unrecorded.sample.push(...photo.keys.slice(0, SAMPLE - unrecorded.sample.length));
		}
	};
	const isStranger = async (photo: StoredPhoto) => {
		if (strangers.push(photo) >= BATCH) await countStrangers();
	};

	const stored = storedPhotos(deps.listKeys('media/'), all);
	let next = await stored.next();
	const waiting = new Map<string, StoredPhoto>();
	for (let after = ''; ;) {
		const assets = await deps.listAfter(after, BATCH);
		const last = assets[assets.length - 1];
		if (!last) break;
		after = last.id;
		const recorded = new Set(assets.map((asset) => asset.id));
		// Where one id is the beginning of another ("med_1", "med_1-b"), the listing has the longer one first. So it is
		// read as far as the last folder of this batch, and what belongs to a later batch waits for it.
		const upTo = assets.reduce((far, asset) => (folderOf(asset.id) > far ? folderOf(asset.id) : far), '');
		while (!next.done && next.value.folder <= upTo) {
			const photo = next.value;
			if (recorded.has(photo.id) || photo.id > last.id) waiting.set(photo.id, photo);
			else await isStranger(photo);
			next = await stored.next();
		}
		const lost: Array<{ asset: MediaAsset; files: number }> = [];
		for (const asset of assets) {
			const files = lostFiles(asset, waiting.get(asset.id)?.keys ?? []);
			waiting.delete(asset.id);
			if (files) lost.push({ asset, files });
		}
		await nameLost(lost);
	}
	for (const photo of waiting.values()) await isStranger(photo);
	for (; !next.done; next = await stored.next()) await isStranger(next.value);
	if (strangers.length) await countStrangers();

	return {
		checkedAt: now.toISOString(),
		filesInSpaces: all.files,
		bytesInSpaces: all.bytes,
		missing,
		missingCount,
		unrecorded,
	};
}
