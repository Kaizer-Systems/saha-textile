import { ORDER_PARCEL_NUMBER_KEY, ORDER_REQUEST_NUMBER_KEY, type GuardedIndex } from '../models/guarded-indexes';
import { PaymentRequestModel, ShipmentModel } from '../models/orders-build.model';

/**
 * Migration 0054 (numbering review, 23 Dec 2026, chunk N8). A parcel's number and a payment request's number are the
 * order number and a count of the order's own (`…/P1`, `…/Q1`), read before the save. Each gets its once-only rule in
 * the database: a unique key on the order and the number (`once-per.ts`, `guarded-indexes.ts`).
 *
 * A unique key cannot be built over rows that already break it, so each collection is read first. Where an order
 * holds a number twice, those rows are named in the answer for a person and that key waits; nothing is renumbered,
 * since a number a customer or a courier has seen is never changed. Where none does, the key is built by name.
 *
 * Safe to run twice: a key already in place is left alone, and a key that waited is tried again.
 */

interface Twice {
	_id: { orderId: string; number: string };
	ids: string[];
}

/** How many repeats the answer names. */
const NAMED = 10;

type Rows = typeof ShipmentModel.collection;

async function keep(key: GuardedIndex, rows: Rows, what: string): Promise<string> {
	const live = await rows.indexes().catch((error: unknown) => {
		// A database with no such record yet has no collection to ask.
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	if (live.some((index) => index.name === key.name)) return `${what}: the key is in place`;
	const twice = await rows
		.aggregate<Twice>([
			{ $match: key.partialFilterExpression },
			{ $group: { _id: { orderId: '$orderId', number: '$number' }, ids: { $push: '$_id' } } },
			{ $match: { 'ids.1': { $exists: true } } },
			{ $sort: { '_id.number': 1 } },
		])
		.toArray();
	const waits = (found: readonly Twice[]): string =>
		`FOR A PERSON: ${what}: ${found.length} ${found.length === 1 ? 'number is' : 'numbers are'} on more than one record, so the key waits (${found
			.slice(0, NAMED)
			.map((row) => `${row._id.number}: ${row.ids.join(', ')}`)
			.join('; ')}${found.length > NAMED ? `; and ${found.length - NAMED} more` : ''})`;
	if (twice.length) return waits(twice);
	try {
		await rows.createIndex(key.key, {
			name: key.name,
			unique: true,
			partialFilterExpression: key.partialFilterExpression,
		});
	} catch (error) {
		// The release before this one still serves meanwhile and may have saved a repeat after the read above.
		if ((error as { code?: number }).code !== 11000) throw error;
		return `FOR A PERSON: ${what}: a number was saved twice while the key was being built, so the key waits; run the step again`;
	}
	return `${what}: the key was built`;
}

export async function keepOrderChildNumbersOnce(): Promise<string> {
	return [
		await keep(ORDER_PARCEL_NUMBER_KEY, ShipmentModel.collection, 'parcel numbers'),
		await keep(
			ORDER_REQUEST_NUMBER_KEY,
			PaymentRequestModel.collection as unknown as Rows,
			'payment request numbers',
		),
	].join('; ');
}
