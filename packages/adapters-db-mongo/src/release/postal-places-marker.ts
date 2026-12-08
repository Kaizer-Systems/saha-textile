import { ReleaseMarkerModel } from '../models/index';

/**
 * Which map version's postal places this database holds (the order globe, `postalPlaces`). One marker,
 * `postal-places:<version>`, whose value is how many places that load stored; a release loads a version
 * once and skips it after.
 */
const PREFIX = 'postal-places:';
const ANY = new RegExp(`^${PREFIX}`);

/** Remembers that this map version's postal places are loaded, in place of any earlier version's marker. */
export async function recordPostalPlacesLoaded(version: string, places: number, at: Date): Promise<void> {
	const id = `${PREFIX}${version}`;
	await ReleaseMarkerModel.updateOne({ _id: id }, { $set: { value: places, at } }, { upsert: true }).exec();
	await ReleaseMarkerModel.deleteMany({ _id: { $regex: ANY, $ne: id } }).exec();
}

/** The map version whose postal places were last loaded, or null when none was. */
export async function loadedPostalPlacesVersion(): Promise<string | null> {
	const row = await ReleaseMarkerModel.findOne({ _id: { $regex: ANY } })
		.sort({ at: -1 })
		.lean()
		.exec();
	return row ? row._id.slice(PREFIX.length) : null;
}
