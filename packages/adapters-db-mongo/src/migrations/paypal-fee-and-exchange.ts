import { OrderPayment } from '@saha-textile/contracts';
import { expectedSettlement } from '@saha-textile/core-domain';

import { PaymentModel } from '../models/orders-build.model';

/** What this step reads of a stored payment; the rest of the record is never touched. */
const Read = OrderPayment.pick({ amountINR: true, gateway: true, paypal: true, expected: true });

/**
 * Migration 0075 (24 Dec 2026). A PayPal payment keeps what it should bring into a payout (`expected`). PayPal takes
 * the buyer's currency, keeps its fee and credits the rest in rupees at its own rate, so two things stand between the
 * order's rupees and the rupees credited: PayPal's fee, and what its rate made of the money. Payments recorded before
 * kept the two as one "charges" figure (the order's rupees less the rupees credited, and nothing when PayPal credited
 * more), so a fee could read as nothing and an exchange gain or loss was not on the record at all.
 *
 * This step works `expected` out again for every PayPal payment, by the same core rule a new payment uses
 * (`expectedSettlement`), from the capture figures the payment itself keeps (PayPal's fee, the net it converted, the
 * rupees it credited). Only `expected` is written. The payment's amount, state, receipt, refunds and its entry in the
 * books stay; a payout already imported keeps the expected charges it was checked against, as issued on purpose.
 * Nothing is posted and no month, filed or not, is touched.
 *
 * Copied value: `expected` follows the payment's own capture figures, which never change after the capture; it is
 * written with the payment and by this step, and by nothing else.
 *
 * Safe to run twice, and by two runners at once: the figures depend only on what the payment keeps, so a second run
 * finds every payment already right and writes nothing, and two runners write the same figures. A payment whose record
 * cannot be read is counted and left.
 */
export async function keepPayPalFeeAndExchangeApart(): Promise<string> {
	let rewritten = 0;
	let right = 0;
	let noRecord = 0;
	let unread = 0;
	const cursor = PaymentModel.find({ gatewayKey: { $regex: '^paypal:' } })
		.lean()
		.cursor();
	for await (const doc of cursor) {
		const parsed = Read.safeParse(doc);
		if (!parsed.success) {
			unread += 1;
			continue;
		}
		const payment = parsed.data;
		const next = expectedSettlement(payment, {}, 'card', null);
		// No rupees credited on PayPal's record (it did not convert at payment): nothing to expect, as before.
		if (!next || next.source !== 'gateway') {
			noRecord += 1;
			continue;
		}
		const now = payment.expected;
		if (
			now &&
			now.source === next.source &&
			now.chargesPaise === next.chargesPaise &&
			now.gstPaise === next.gstPaise &&
			now.netPaise === next.netPaise &&
			now.exchangePaise === next.exchangePaise
		) {
			right += 1;
			continue;
		}
		await PaymentModel.updateOne({ _id: doc._id }, { $set: { expected: next } }).exec();
		rewritten += 1;
	}
	const payments = (n: number) => `${n} PayPal payment${n === 1 ? '' : 's'}`;
	return `${payments(rewritten)} given PayPal’s fee and the exchange result as separate figures; ${right} already right; ${noRecord} with no rupees on PayPal’s record, left as they are; ${unread} could not be read and were left`;
}
