import { PHOTO_FORMATS } from '../catalog/media-files';
import { type PhotoKind, SNIFF_BYTES, pixelsInHead, sniffPhotoKind } from '../catalog/photo-header';
import type { StoragePort } from '../ports/storage.port';
import { maxMegapixels } from './policy';

/**
 * What an uploaded photo really is, before it is downloaded whole or opened. An upload address takes any file of the right type
 * name: how long it is, what kind and how many pixels are only what the sender said. One wrong file opened can end the worker.
 */

/** A stored photo as its length and its first bytes say it is; null for a kind or a size they don't tell. */
export interface StoredPhoto {
	bytes: number;
	kind: PhotoKind | null;
	pixels: number | null;
}

/** Most photos tell their size here; one with a long colour profile only after it. */
const HEAD_BYTES = 64 * 1024;
const LONGEST_HEAD_BYTES = 1024 * 1024;

/** The real length of a stored file; null when it isn't there. */
export async function storedLength(storage: Pick<StoragePort, 'listKeys'>, key: string): Promise<number | null> {
	for await (const file of storage.listKeys(key)) if (file.key === key) return file.bytes;
	return null;
}

/** Looks at a stored photo without downloading it: its length, and only as much of its start as tells kind and size. */
export async function lookAtStoredPhoto(
	storage: Pick<StoragePort, 'listKeys' | 'readStream'>,
	key: string,
): Promise<StoredPhoto | null> {
	const bytes = await storedLength(storage, key);
	if (bytes === null) return null;
	let head = new Uint8Array(0);
	let enough = HEAD_BYTES;
	for await (const part of storage.readStream(key)) {
		const longer = new Uint8Array(head.length + part.length);
		longer.set(head);
		longer.set(part, head.length);
		head = longer;
		if (head.length < enough) continue;
		if (head.length >= LONGEST_HEAD_BYTES || (await tell(head)).pixels !== null) break;
		enough = LONGEST_HEAD_BYTES;
	}
	return { bytes, ...(await tell(head)) };
}

async function tell(head: Uint8Array): Promise<Pick<StoredPhoto, 'kind' | 'pixels'>> {
	const kind = sniffPhotoKind(head.subarray(0, SNIFF_BYTES));
	return { kind, pixels: kind && (await pixelsInHead(head, kind)) };
}

/**
 * Whether a photo's file is too long to download: over the limit of what it is for, or longer than its sender said it would be.
 * Only an upload's first run and a Replace have such a word to keep (`said`); a swatch cut and the demo photos carry 0, and a photo
 * that was ready once has shown its length.
 */
export const tooLong = (bytes: number | null, limit: number, said: number): boolean =>
	bytes !== null && (bytes > limit || (said > 0 && bytes > said));

/**
 * Why a downloaded photo may not be opened: another kind than it was sent as, or more pixels than its kind may have. Asked before
 * the image library sees it, because some kinds are unpacked whole as soon as they are opened.
 */
export async function refusalBeforeOpening(
	bytes: Uint8Array,
	contentType: string,
): Promise<'content_does_not_match_declared_type' | 'too_many_pixels' | null> {
	const { kind, pixels } = await tell(bytes);
	// Not a photo it knows: opening it says what it is instead.
	if (!kind) return null;
	if (kind !== PHOTO_FORMATS[contentType]) return 'content_does_not_match_declared_type';
	return pixels !== null && pixels > maxMegapixels(contentType) * 1_000_000 ? 'too_many_pixels' : null;
}

/** A photo's original, downloaded to be opened, or why it may not be. One too long isn't downloaded at all. */
export async function originalToOpen(
	storage: Pick<StoragePort, 'listKeys' | 'download'>,
	original: { key: string; contentType: string; limit: number; said: number },
): Promise<{ bytes: Uint8Array } | { refused: string }> {
	const { key, contentType, limit, said } = original;
	if (tooLong(await storedLength(storage, key), limit, said)) return { refused: 'too_large' };
	const bytes = await storage.download(key);
	const refused = await refusalBeforeOpening(bytes, contentType);
	return refused ? { refused } : { bytes };
}
