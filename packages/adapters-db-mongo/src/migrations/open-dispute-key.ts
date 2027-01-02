import { OPEN_DISPUTE_KEY } from '../models/guarded-indexes';
import { PaymentDisputeModel } from '../models/payment-dispute.model';

/**
 * Migration 0156 (audit A-44). One payment has one payment dispute still to be decided (`once-per.ts`), because each one
 * opened takes its money out of the gateway's in the books. The rule was not kept before, so the disputes are read
 * first. A unique key cannot be built over rows that already break it: a payment with more than one draft or open case
 * is named with its order and its cases, for a person, and the key waits. No dispute, entry or order is changed here.
 *
 * Safe to run twice: a key in place is left alone, a key that waited is tried again, and the listing only reads.
 */

interface Twice {
	_id: string;
	orderNumber: string;
	cases: { caseId: string; status: string }[];
}

/** How many payments the answer names. */
const NAMED = 10;

export async function keepOneOpenDisputePerPayment(): Promise<string> {
	const rows = PaymentDisputeModel.collection;
	const live = await rows.indexes().catch((error: unknown) => {
		// A database with no dispute yet has no collection to ask.
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	if (live.some((index) => index.name === OPEN_DISPUTE_KEY.name)) return 'payment disputes: the key is in place';
	const twice = await rows
		.aggregate<Twice>([
			{ $match: OPEN_DISPUTE_KEY.partialFilterExpression },
			{ $sort: { createdAt: 1, _id: 1 } },
			{
				$group: {
					_id: '$paymentId',
					orderNumber: { $first: '$orderNumber' },
					cases: { $push: { caseId: '$caseId', status: '$status' } },
				},
			},
			{ $match: { 'cases.1': { $exists: true } } },
			{ $sort: { orderNumber: 1, _id: 1 } },
		])
		.toArray();
	if (twice.length)
		return `FOR A PERSON: payment disputes: ${twice.length} ${twice.length === 1 ? 'payment has' : 'payments have'} more than one case still to be decided, so the key waits. On the order, confirm or close each case until only one is left (${twice
			.slice(0, NAMED)
			.map((row) => `${row.orderNumber}: ${row.cases.map((one) => `${one.caseId} ${one.status}`).join(', ')}`)
			.join(
				'; ',
			)}${twice.length > NAMED ? `; and ${twice.length - NAMED} more` : ''}), then run this step again. Nothing was changed`;
	try {
		await rows.createIndex(OPEN_DISPUTE_KEY.key, {
			name: OPEN_DISPUTE_KEY.name,
			unique: true,
			partialFilterExpression: OPEN_DISPUTE_KEY.partialFilterExpression,
		});
	} catch (error) {
		// The release before this one still serves meanwhile and may have drafted a second case after the read above.
		if ((error as { code?: number }).code !== 11000) throw error;
		return 'FOR A PERSON: payment disputes: a payment got a second open case while the key was being built, so the key waits; run the step again';
	}
	return 'payment disputes: the key was built';
}
