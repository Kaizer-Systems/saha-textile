import { CHECKOUT_ORDER_KEY } from '../models/guarded-indexes';
import { OrderModel } from '../models/order.model';

/**
 * Migration 0076. One shop order per checkout, whatever its amount (`once-per.ts`, `guarded-indexes.ts`): the key on
 * the checkout's key holds from Pay until the order is cancelled. The key it replaces (`checkoutKey_1`, declared on
 * the schema) held only orders awaiting payment, so an order placed with nothing to pay left it at once and a second
 * Pay of the same bag could make a second order.
 *
 * A unique key cannot be built over rows that already break it, so the orders are read first. Where one checkout holds
 * more than one standing order, those orders are named in the answer for a person, who cancels the one that should not
 * stand on its order page, and the key waits; no order is changed here. Where none does, the key it replaces is
 * dropped and this one is built by name.
 *
 * Safe to run twice: a key in place with this rule is left alone, a key that waited is tried again, and a key built
 * under another list of statuses is built again under today's.
 */

interface Twice {
	_id: string;
	orders: string[];
}

/** How many checkouts the answer names. */
const NAMED = 10;

/** The schema's own name for the key this one replaces. */
const REPLACED = 'checkoutKey_1';

export async function keepOneOrderPerCheckout(): Promise<string> {
	const rows = OrderModel.collection;
	const live = await rows.indexes().catch((error: unknown) => {
		// A database with no order yet has no collection to ask.
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	const built = live.find((index) => index.name === CHECKOUT_ORDER_KEY.name);
	const sameRule =
		JSON.stringify(built?.partialFilterExpression ?? null) ===
		JSON.stringify(CHECKOUT_ORDER_KEY.partialFilterExpression);
	if (built && sameRule) return 'one order per checkout: the key is in place';
	const twice = await rows
		.aggregate<Twice>([
			{ $match: CHECKOUT_ORDER_KEY.partialFilterExpression },
			{
				$group: {
					_id: '$checkoutKey',
					orders: { $push: { $concat: ['$orderNumber', ' (', '$status', ')'] } },
				},
			},
			{ $match: { 'orders.1': { $exists: true } } },
			{ $sort: { _id: 1 } },
		])
		.toArray();
	if (twice.length)
		return `FOR A PERSON: one order per checkout: ${twice.length} ${twice.length === 1 ? 'checkout holds' : 'checkouts hold'} more than one order that is not cancelled, so the key waits. On each order page cancel the order that should not stand (${twice
			.slice(0, NAMED)
			.map((row) => row.orders.join(' and '))
			.join('; ')}${twice.length > NAMED ? `; and ${twice.length - NAMED} more` : ''}). Nothing was changed`;
	for (const name of [REPLACED, ...(built ? [CHECKOUT_ORDER_KEY.name] : [])])
		if (live.some((index) => index.name === name)) await rows.dropIndex(name);
	try {
		await rows.createIndex(CHECKOUT_ORDER_KEY.key, {
			name: CHECKOUT_ORDER_KEY.name,
			unique: true,
			partialFilterExpression: CHECKOUT_ORDER_KEY.partialFilterExpression,
		});
	} catch (error) {
		// The release before this one still serves meanwhile and may have made a second order after the read above.
		if ((error as { code?: number }).code !== 11000) throw error;
		return 'FOR A PERSON: one order per checkout: a second order was made for a checkout while the key was being built, so the key waits; run the step again';
	}
	return 'one order per checkout: the key was built';
}
