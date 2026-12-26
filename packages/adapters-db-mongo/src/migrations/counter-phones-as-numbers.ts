import { normalisePhone } from '@saha-textile/contracts';
import { buyerPhoneFrom } from '@saha-textile/core-domain';

import { OrderModel } from '../models/order.model';
import { buyerPhoneKeys } from '../repositories/orders-build.repository';

const NAMED = 50;
/** The search word the till's text left on an order: its country's code and its number, both read as "undefined". */
const NO_WORD = 'UNDEFINEDUNDEFINED';

type TypedPhone = { _id: string; orderNumber: string; buyer: { mobile: string } };

/**
 * Migration 0140 (26 Dec 2026). The till saved a counter bill's phone as the text that was typed, where every order
 * keeps a country's calling code and a number. The order page stopped drawing, the bill wasn't found by its phone but
 * by the word "undefined", and its e-invoice left the phone out. The till saves the number now, and a stored text is
 * read as one wherever an order is read (`toOrderBuyer`); this step puts the stored ones and their search words right.
 *
 * A text that can't be read as a phone number stays as it is, for a person to look at: its order is named (never the
 * phone itself), and is found by that text from now on.
 *
 * Copied value: the phone's search words follow the order's phone, in the same write here and at every save
 * (`orderSearchKeys`).
 *
 * Safe to run twice, by two runners at once, and beside a save of the same order: each order is written only while it
 * holds the text read here, its other search words are kept as they stand at that moment, and nothing else of it
 * changes, its revision included.
 */
export async function readCounterPhonesAsNumbers(): Promise<string> {
	const typed = OrderModel.collection
		.find<TypedPhone>({ 'buyer.mobile': { $type: 'string' } } as never, {
			projection: { orderNumber: 1, 'buyer.mobile': 1 },
		})
		.sort({ _id: 1 });
	let right = 0;
	const unread: string[] = [];
	for await (const order of typed) {
		const text = order.buyer.mobile;
		const phone = buyerPhoneFrom(text, normalisePhone);
		const words = buyerPhoneKeys(phone);
		const written = await OrderModel.collection.updateOne(
			{ _id: order._id as never, 'buyer.mobile': text } as never,
			[
				{
					$set: {
						...(phone.mobileAsTyped ? {} : { 'buyer.mobile': { $literal: phone.mobile } }),
						searchKeys: {
							$concatArrays: [
								{
									$filter: {
										input: { $ifNull: ['$searchKeys', []] },
										cond: { $not: { $in: ['$$this', { $literal: [NO_WORD, ...words] }] } },
									},
								},
								{ $literal: words },
							],
						},
					},
				},
			],
		);
		if (phone.mobileAsTyped) unread.push(order.orderNumber);
		else right += written.modifiedCount;
	}
	const answer =
		right === 1
			? '1 counter bill keeps its buyer’s phone as a number now'
			: `${right} counter bills keep their buyer’s phone as a number now`;
	return unread.length
		? `${answer}. Not a phone number that can be read, left as typed, for a person to look at: ${listed(unread)}`
		: answer;
}

const listed = (names: readonly string[]): string =>
	`${names.slice(0, NAMED).join(', ')}${names.length > NAMED ? `, and ${names.length - NAMED} more` : ''}`;
