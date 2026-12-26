import { CustomerModel } from '../models/customer.model';

/** How many customer ids the step's answer names before it says how many more there are. */
const NAMED = 50;

/**
 * Migration 0074 (24 Dec 2026). Every write of a saved address is checked against the country data (the State from
 * the country's list, a mobile with its calling code, an Indian PIN that matches its State), and checkout checks a
 * saved address again when it is used. Addresses saved before those checks, by the older routes or by the sample
 * data, may hold only a State's typed name and one phone string, with no country code and no mobile: checkout
 * refuses them (`saved_address_incomplete`) until they are corrected through the address form.
 *
 * This step LISTS them and writes nothing. A State is never worked out from a typed name, and the country data lives
 * with the API (`GeoDataPort`), not with the release steps, so no row is brought over here: each is corrected on use,
 * by the shopper under My Addresses or by staff on the customer's page, where the form checks it.
 *
 * Safe to run twice: it only reads.
 */
export async function listSavedAddressesToCorrect(): Promise<string> {
	const rows = await CustomerModel.aggregate<{ _id: string; addresses: number }>([
		{ $match: { status: { $ne: 'deleted' } } },
		{ $unwind: '$addresses' },
		{
			$match: {
				$or: [
					{ 'addresses.countryCode': { $not: { $type: 'string' } } },
					{ 'addresses.mobile.number': { $not: { $type: 'string' } } },
				],
			},
		},
		{ $group: { _id: '$_id', addresses: { $sum: 1 } } },
		{ $sort: { _id: 1 } },
	]).exec();
	if (!rows.length) return 'every saved address of a live customer has its country code and mobile';
	const addresses = rows.reduce((sum, row) => sum + row.addresses, 0);
	const named = rows
		.slice(0, NAMED)
		.map((row) => row._id)
		.join(', ');
	const more = rows.length > NAMED ? ` and ${rows.length - NAMED} more` : '';
	return (
		`${addresses} saved address${addresses === 1 ? '' : 'es'} of ${rows.length} live customer${rows.length === 1 ? '' : 's'} ` +
		`lack a country code or a mobile; checkout refuses each until it is corrected through the address form: ${named}${more}`
	);
}
