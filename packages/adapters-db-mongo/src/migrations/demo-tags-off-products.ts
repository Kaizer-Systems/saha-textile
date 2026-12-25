import { ProductModel } from '../models/index';

/** A tag's id starts with this (`ptag_<random>`); the demo catalogue wrote the theme's own tag addresses instead. */
const REAL_TAG = /^ptag_/;

/**
 * Takes the theme's demo tags off every product ("groceries", "fashions"…): no tag stands behind them, so nothing could
 * show, filter or remove them. Only values that are no tag's id go, so a product tagged while this runs keeps its tags.
 */
export async function takeDemoTagsOffProducts(): Promise<string> {
	const demo = { $nin: [REAL_TAG] };
	// The raw collection: the model would turn the pattern into text.
	const result = await ProductModel.collection.updateMany({ tags: { $elemMatch: demo } }, {
		$pull: { tags: demo },
	} as never);
	return result.modifiedCount ? `demo tags taken off ${result.modifiedCount} products` : 'no product has a demo tag';
}
