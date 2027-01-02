import { MEDIA_OWNER_REGISTRY, type MediaOwnerEntry } from '@saha-textile/adapters-db-mongo';

/**
 * One record of each kind that can name a photo, taken from the store's own list (`MEDIA_OWNER_REGISTRY`), so a place
 * added there is in every test that walks them.
 */
export const PHOTO_PLACES: readonly { place: string; entry: MediaOwnerEntry }[] = MEDIA_OWNER_REGISTRY.map((entry) => ({
	place: `${entry.model.modelName}.${entry.path}`,
	entry,
}));

/** The lists on the way to a photo; every other step is a part of the record itself. */
const LISTS = new Set(['lines', 'rows', 'attachments', 'settlements', 'returns', 'terms', 'optionGroups']);
const naming = (path: string, photo: string): Record<string, unknown> => {
	const [first, ...rest] = path.split('.') as [string, ...string[]];
	const inner = rest.length ? naming(rest.join('.'), photo) : /Ids$|^gallery$/.test(first) ? [photo] : photo;
	return { [first]: LISTS.has(first) ? [inner] : inner };
};

const OURS = 'names_';

/** A record of this kind that names the photo; `id` is unique among the records of a test. */
export async function nameAt(entry: MediaOwnerEntry, id: string | number, photo: string): Promise<string> {
	const _id = `${OURS}${id}`;
	const row = { number: _id, sku: _id, slug: _id, name: 'A supplier’s name', ...naming(entry.path, photo), _id };
	await entry.model.collection.insertOne(row as never);
	return _id;
}

/** Takes the records of `nameAt` away again. */
export async function forgetNames(): Promise<void> {
	for (const model of new Set(MEDIA_OWNER_REGISTRY.map((entry) => entry.model)))
		await model.collection.deleteMany({ _id: { $regex: `^${OURS}` } } as never);
}
