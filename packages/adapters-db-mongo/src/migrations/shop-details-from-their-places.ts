import type { ShopDetails } from '@saha-textile/contracts';

import { LocationModel } from '../models/locations.model';
import { ShopDetailsModel } from '../models/purchasing.model';
import { LOCATION_NAME_FIELDS, type NamedLocation, nameOfLocation } from '../repositories/location.repository';
import { MongoShopDetailsRepository } from '../repositories/purchasing.repository';

/** Spelling aside: an address typed twice seldom has the same commas and capitals. */
const bare = (text: string | undefined) => (text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Migration 0158 ("When a detail changes", approved 31 Dec 2026). Settings › Shop details shows the names typed in
 * Settings › Company, the GSTIN of the home registration and the address of the principal place of business. Which
 * registration and which location those are was found by comparing the GSTIN and the PIN code typed here before; both
 * change one day, so this step writes them down by their ids. What was typed here stays on the record and is read no more
 * where its place has the detail; where the two say something else, this names it for a person.
 *
 * Safe to run twice: a record that names both is left alone.
 */
export async function nameShopDetailsPlaces(): Promise<string> {
	const typed = await ShopDetailsModel.findById('shop').lean<Partial<ShopDetails>>().exec();
	if (!typed) return 'no shop details are saved yet: nothing to name';
	const now = (await new MongoShopDetailsRepository().get()) as ShopDetails;
	const named = Object.fromEntries(
		(['registrationId', 'locationId'] as const).flatMap((field) =>
			now[field] && !typed[field] ? [[field, now[field]]] : [],
		),
	);
	if (!Object.keys(named).length)
		return 'the home registration and the principal place are named already, or not there';
	await ShopDetailsModel.updateOne({ _id: 'shop' }, { $set: named }).exec();
	const place = now.locationId
		? await LocationModel.findById(now.locationId, LOCATION_NAME_FIELDS).lean<NamedLocation>().exec()
		: null;
	const other = (['legalName', 'tradeName', 'gstin', 'address', 'city', 'pin'] as const).filter(
		(field) => bare(typed[field] ?? '') && bare(typed[field] ?? '') !== bare(now[field] ?? ''),
	);
	return (
		`named ${Object.keys(named).length} of 2: the home registration ${now.gstin ?? '(none)'}, the principal place ${place ? nameOfLocation(place) : '(none)'}; ` +
		(other.length
			? `typed otherwise on Shop details before, for a person to look at: ${other.map((field) => `${field} “${typed[field]}”, now “${now[field]}”`).join('; ')}`
			: 'what was typed on Shop details says the same')
	);
}
