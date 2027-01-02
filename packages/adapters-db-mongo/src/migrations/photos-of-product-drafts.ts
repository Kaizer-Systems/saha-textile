import { ProductDraftModel, type ProductDraftDoc } from '../models/product-draft.model';
import { photoIdsIn } from '../photo-ids';

/**
 * Migration 0159 (2 Jan 2027). A product draft lists the photos its form holds (`assetIds`), so that "who names this
 * photo?" finds the ones of its variants too. The draft's save writes the list; this step writes it for the drafts
 * saved before.
 *
 * Copied value: the list follows the form, in the same save.
 *
 * Safe to run twice, by two runners at once, and beside a save of the same draft: a draft is written only while its
 * last save is the one read here, and only when its list says something else than its form.
 */
export async function listPhotosOfDrafts(): Promise<string> {
	type Saved = Pick<ProductDraftDoc, '_id' | 'form' | 'assetIds' | 'updatedAt'>;
	const drafts = ProductDraftModel.find({}, { form: 1, assetIds: 1, updatedAt: 1 })
		.sort({ _id: 1 })
		.lean<Saved[]>()
		.cursor();
	let written = 0;
	for await (const { _id, form, assetIds, updatedAt } of drafts as AsyncIterable<Saved>) {
		const named = photoIdsIn(form ?? {});
		if (JSON.stringify(assetIds) === JSON.stringify(named)) continue;
		const { modifiedCount } = await ProductDraftModel.updateOne(
			{ _id, updatedAt },
			{ $set: { assetIds: named } },
		).exec();
		written += modifiedCount;
	}
	return written === 1 ? '1 product draft lists its photos now' : `${written} product drafts list their photos now`;
}
