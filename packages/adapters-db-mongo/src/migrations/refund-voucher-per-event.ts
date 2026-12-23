import { PaymentModel } from '../models/orders-build.model';
import {
	REFUND_VOUCHER_EVENT_KEY,
	REFUND_VOUCHER_OLD_PAYMENT_INDEX,
	RefundVoucherModel,
} from '../models/returns.model';

/** MongoDB's answers for "no such index" and "no such collection": nothing to drop on a database that never had it. */
const NOTHING_TO_DROP: ReadonlySet<number> = new Set([26, 27]);

/**
 * Migration 0037 (audit verdict, 23 Dec 2026: RR-01, A-76, NA-32): one refund voucher per payment AND refund event.
 *
 * 1. The old unique index on `paymentId` is dropped by name. Building indexes never removes one, and while it stands a
 *    second voucher on a payment (pieces cancelled twice, a set-off with money left over, held money after a part
 *    refund) is refused after its gateway has paid.
 * 2. Every voucher made before the event key existed gets `legacy:<its own id>`, so each stays the only one of its
 *    event. Copied value: kept as issued on purpose (a voucher never changes its event).
 * 3. The new unique key (payment, event) is built here too, so the rule holds from this step on, whatever builds
 *    indexes later.
 * 4. Each payment that already has refund vouchers, or already reads as (part) refunded, gets its refund cap
 *    (`refundClaimedPaise`): what its vouchers add up to (their kept charge with them), or what it says has gone back if
 *    that is more, never above the amount paid. From here on only the guarded update moves it.
 *
 * Safe to run twice: the index is dropped only if it is there, a voucher that has its key and a payment that has its
 * cap are left alone. Old code still reads every row (both fields are additions), so it is an expand step.
 */
export async function refundVouchersPerEvent(): Promise<string> {
	let dropped = 0;
	try {
		await RefundVoucherModel.collection.dropIndex(REFUND_VOUCHER_OLD_PAYMENT_INDEX);
		dropped = 1;
	} catch (error) {
		if (!NOTHING_TO_DROP.has((error as { code?: number }).code ?? 0)) throw error;
	}
	const keyed = (
		await RefundVoucherModel.collection.updateMany({ eventKey: { $exists: false } }, [
			{ $set: { eventKey: { $concat: ['legacy:', { $toString: '$_id' }] } } },
		])
	).modifiedCount;
	await RefundVoucherModel.collection.createIndex(REFUND_VOUCHER_EVENT_KEY, { unique: true });

	const amountPaise = { $round: [{ $multiply: ['$amountINR', 100] }, 0] };
	const paise = (field: string) => ({ $round: [{ $multiply: [{ $ifNull: [field, 0] }, 100] }, 0] });
	const sums = await RefundVoucherModel.aggregate<{ _id: string; paise: number }>([
		{ $group: { _id: '$paymentId', paise: { $sum: { $add: [paise('$amountINR'), paise('$chargeINR')] } } } },
	]).exec();
	let capped = 0;
	for (const sum of sums)
		capped += (
			await PaymentModel.collection.updateOne({ _id: sum._id as never, refundClaimedPaise: { $exists: false } }, [
				{ $set: { refundClaimedPaise: { $min: [amountPaise, { $max: [sum.paise, 0] }] } } },
			])
		).modifiedCount;
	// Payments that read as refunded with no voucher at all (a lost dispute's part, an older shop refund).
	capped += (
		await PaymentModel.collection.updateMany(
			{
				refundClaimedPaise: { $exists: false },
				$or: [{ state: 'refunded' }, { refundedINR: { $gt: 0 } }],
			},
			[
				{
					$set: {
						refundClaimedPaise: {
							$cond: [
								{ $eq: ['$state', 'refunded'] },
								amountPaise,
								{ $min: [amountPaise, paise('$refundedINR')] },
							],
						},
					},
				},
			],
		)
	).modifiedCount;
	// A payment whose vouchers were counted above may also say more has gone back than they add up to.
	await PaymentModel.collection.updateMany(
		{ refundClaimedPaise: { $exists: true }, $or: [{ state: 'refunded' }, { refundedINR: { $gt: 0 } }] },
		[
			{
				$set: {
					refundClaimedPaise: {
						$max: [
							'$refundClaimedPaise',
							{
								$cond: [
									{ $eq: ['$state', 'refunded'] },
									amountPaise,
									{ $min: [amountPaise, paise('$refundedINR')] },
								],
							},
						],
					},
				},
			},
		],
	);
	const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	return `${dropped ? 'the one-voucher-per-payment index dropped' : 'no old index to drop'}; ${count(keyed, 'refund voucher')} given an event key; ${count(capped, 'payment')} given a refund cap`;
}
