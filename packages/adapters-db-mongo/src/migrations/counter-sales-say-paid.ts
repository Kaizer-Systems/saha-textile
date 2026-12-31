import type { OrderPayment } from '@saha-textile/contracts';
import { paymentCameIn } from '@saha-textile/core-domain';

import { OrderModel } from '../models/order.model';
import { PaymentModel } from '../models/orders-build.model';

const NAMED = 50;

type UnpaidBill = { _id: string; orderNumber: string; balance: { totalINR: number } };

const paise = (rupees: number): number => Math.round(rupees * 100);

/**
 * Migration 0151 (31 Dec 2026). A counter sale is paid before it is made, and its payments were saved right, but the
 * order's own summary was worked out without them: it said "paid 0" and the whole total as due, beside its status
 * "Paid". The till works it out with them now; this step puts the summaries already stored right.
 *
 * Only a summary that never saw a payment is written: a return, a credit note or a refund works the summary out again
 * from the payments, so such an order says what was paid already. A bill whose payments don't come to its total, or
 * of which something went back, is named for a person and stays as it is.
 *
 * Copied value: what an order says was paid follows its payments; it is worked out again in the same step as every
 * payment, return and refund (`orderMoney`).
 *
 * Safe to run twice, by two runners at once, and beside a return of the same order: each order is written only while it
 * still says that nothing was paid of the total read here, and nothing else of it changes, its revision included.
 */
export async function counterSalesSayPaid(): Promise<string> {
	const unpaid = OrderModel.collection
		.find<UnpaidBill>(
			{ channel: 'counter', 'balance.paidINR': 0, 'balance.totalINR': { $gt: 0 } },
			{ projection: { orderNumber: 1, 'balance.totalINR': 1 } },
		)
		.sort({ _id: 1 });
	let right = 0;
	const unclear: string[] = [];
	for await (const { _id, orderNumber, balance } of unpaid) {
		const payments = await PaymentModel.find({ orderId: _id })
			.select('amountINR state refundedINR')
			.lean<Pick<OrderPayment, 'amountINR' | 'state' | 'refundedINR'>[]>()
			.exec();
		const cameIn = payments.filter(({ state }) => paymentCameIn(state));
		const paid = cameIn.reduce((sum, { amountINR }) => sum + paise(amountINR), 0);
		if (paid !== paise(balance.totalINR) || cameIn.some(({ refundedINR }) => refundedINR)) {
			unclear.push(orderNumber);
			continue;
		}
		const written = await OrderModel.collection.updateOne(
			{ _id: _id as never, 'balance.paidINR': 0, 'balance.totalINR': balance.totalINR },
			{ $set: { 'balance.paidINR': balance.totalINR, 'balance.dueINR': 0 } },
		);
		right += written.modifiedCount;
	}
	const answer =
		right === 1 ? '1 counter sale says that it is paid now' : `${right} counter sales say that they are paid now`;
	return unclear.length
		? `${answer}. Their payments don’t come to the total, or something went back; left as they are, for a person to look at: ${listed(unclear)}`
		: answer;
}

const listed = (names: readonly string[]): string =>
	`${names.slice(0, NAMED).join(', ')}${names.length > NAMED ? `, and ${names.length - NAMED} more` : ''}`;
