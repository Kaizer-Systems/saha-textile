import { EmailPictureModel, MediaAssetModel } from '../models/index';

/**
 * Email pictures were first written at `email/{assetId}/…`, in the bucket folder that holds the email logos placed by
 * hand. The storage adapter refuses every write, delete and change of visibility in that folder, so the making of a
 * product's main photo stopped at its email picture and the photo was left `failed`, with the adapter's refusal as its
 * recorded error. Email pictures are written at `media/email/{assetId}/…` instead; what the first layout left in the
 * database is read here.
 */

/** The start of the refusal a photo recorded when its email picture was to be written in the folder kept by hand. */
const STOPPED_AT_FIRST_HOME = /^storage key "email\//;
/** A stored key at the first layout's address. */
const AT_FIRST_HOME = /^email\//;

/**
 * Photos whose making stopped at the first layout's address and that can be made again (they still have their
 * original), by id, after `after`. The media worker's start-up task `email-pictures-home` sends each back to be made;
 * a photo made since no longer has the error and is not listed, so reading again is harmless.
 */
export async function photosStoppedAtEmailFolder(after: string | null, limit: number): Promise<string[]> {
	const rows = await MediaAssetModel.find(
		{
			deletedAt: null,
			'processing.state': 'failed',
			'processing.error': STOPPED_AT_FIRST_HOME,
			originalStorageKey: { $type: 'string' },
			...(after ? { _id: { $gt: after } } : {}),
		},
		{ _id: 1 },
	)
		.sort({ _id: 1 })
		.limit(limit)
		.lean<Array<{ _id: string }>>()
		.exec();
	return rows.map((row) => row._id);
}

/**
 * Release migration `0061-email-pictures-first-home` (expand): counts what the first layout of email pictures left
 * behind, for the release log. It changes nothing, because nothing here may be changed before the new release runs:
 * a photo sent back to be made while the old worker still takes jobs would stop at the same folder again. The new
 * worker sends the stopped photos back itself when it starts (`email-pictures-home`).
 *
 * - Photos whose making stopped at the folder: the worker makes them again.
 * - Photos that read their email picture at the first address: they keep it. The file stays where it is, so the
 *   address copied into an email already sent keeps working (kept as issued on purpose); the photo's next Replace or
 *   new web file name writes its email picture in the email pictures' own folder.
 * - Clean up › Email pictures records at the first address: they stay listed and are never deleted by the app.
 *
 * Safe to run twice: it only reads.
 */
export async function listEmailPicturesAtFirstHome(): Promise<string> {
	const [stopped, reading, recorded] = await Promise.all([
		MediaAssetModel.countDocuments({
			deletedAt: null,
			'processing.state': 'failed',
			'processing.error': STOPPED_AT_FIRST_HOME,
		}).exec(),
		MediaAssetModel.countDocuments({ deletedAt: null, 'derivatives.storageKey': AT_FIRST_HOME }).exec(),
		EmailPictureModel.countDocuments({ _id: AT_FIRST_HOME }).exec(),
	]);
	const photos = (n: number) => `${n} photo${n === 1 ? '' : 's'}`;
	return [
		`${photos(stopped)} stopped at the email folder (the worker makes them again when it starts)`,
		`${photos(reading)} read an email picture at the first address (kept where it is)`,
		`${recorded} Clean up record${recorded === 1 ? '' : 's'} at the first address (listed, never deleted by the app)`,
	].join('; ');
}
