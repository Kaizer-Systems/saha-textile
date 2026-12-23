import { ProductVariantModel } from '../models/index';

const variants = (count: number) => `${count} ${count === 1 ? 'variant' : 'variants'}`;

/**
 * Migration 0027 (audit 2 A-32, approved 12 Dec 2026): a variant picture set before 17 Nov 2026 (09c04ae34) was stored
 * without its version key, and the admin product page answered 500 for those variants. Each such picture gets the key
 * as `null`, none chosen, which is exactly what a picture saved today without a chosen version stores, so the shop and
 * the admin show it as they do now. Only the missing key is written: a version that is set, a picture emptied to
 * none and a variant without a picture stay as they are, and the rows keep their last-changed time. Running it again
 * finds nothing to write.
 */
export async function fillVariantPictureVersions(): Promise<string> {
	const pictured = { media: { $type: 'object' } };
	const carried = await ProductVariantModel.collection.countDocuments({
		...pictured,
		'media.primaryVersionId': { $exists: true },
	});
	const { modifiedCount } = await ProductVariantModel.collection.updateMany(
		{ ...pictured, 'media.primaryVersionId': { $exists: false } },
		{ $set: { 'media.primaryVersionId': null } },
	);
	return `wrote "no version chosen" on ${variants(modifiedCount)} whose picture was set before 17 Nov 2026; ${variants(carried)} already had it`;
}
