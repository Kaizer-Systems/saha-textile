import { disputeHoldsAfter, StaleRevisionError } from '@saha-textile/core-domain';

import { PaymentDisputeModel } from '../models/payment-dispute.model';
import { MongoAdminOrderRepository } from '../repositories/orders-build.repository';
import { MongoPaymentDisputeRepository } from '../repositories/payment-dispute.repository';

const NAMED = 50;
/** Tries at an order somebody else saves at the same moment. */
const TRIES = 5;

/**
 * Migration 0124 (audit A-46). A payment dispute or chargeback holds its order: nothing of it is checked on a stock-out
 * note, invoiced, packed or sent while the case is open. The hold is written on the order by each step of the dispute;
 * an order whose dispute was already waiting to be confirmed or open has none, and gets it here.
 *
 * No money, voucher, dispute, status or month changes. Safe to run twice, and by two runners at once: an order that has
 * its dispute's hold is left alone, and each is saved over the revision it was read at. A dispute that ends meanwhile is
 * read again before its order is saved.
 */
export async function holdOrdersOfOpenDisputes(): Promise<string> {
	const orders = new MongoAdminOrderRepository();
	const disputes = new MongoPaymentDisputeRepository();
	const open = await PaymentDisputeModel.find({ status: { $in: ['draft', 'open'] } }, { _id: 1 })
		.sort({ createdAt: 1, _id: 1 })
		.lean<{ _id: string }[]>()
		.exec();
	const held: string[] = [];
	for (const { _id } of open)
		for (let tries = 1; ; tries += 1) {
			// The order first: a dispute step after this read moves its revision, and the save below is then refused.
			const seen = await disputes.get(String(_id));
			const order = seen && (await orders.findById(seen.orderId));
			const dispute = order && (await disputes.get(String(_id)));
			if (!order || !dispute || (dispute.status !== 'draft' && dispute.status !== 'open')) break;
			if (order.disputeHolds?.some((hold) => hold.disputeId === dispute.id)) break;
			try {
				await orders.update(
					{
						...order,
						disputeHolds: disputeHoldsAfter(order.disputeHolds, dispute, 'recorded', dispute.createdAt),
					},
					order.revision,
				);
				held.push(`${order.orderNumber} (${dispute.caseId})`);
				break;
			} catch (error) {
				if (!(error instanceof StaleRevisionError) || tries >= TRIES) throw error;
			}
		}
	if (!held.length) return 'no order needed the hold of an open payment dispute';
	return `${held.length === 1 ? '1 order is' : `${held.length} orders are`} held by an open payment dispute now: ${held
		.slice(0, NAMED)
		.join('; ')}${held.length > NAMED ? `; and ${held.length - NAMED} more` : ''}`;
}
