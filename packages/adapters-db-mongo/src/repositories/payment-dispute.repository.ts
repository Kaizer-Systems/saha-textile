import { PaymentDispute } from '@saha-textile/contracts';
import type { PaymentDisputeRepository, TransactionContext } from '@saha-textile/core-domain';

import { PaymentDisputeModel } from '../models/payment-dispute.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';
import { withOrderListed } from './insight-order-changes';

const disputeOf = (doc: AggregateDoc): PaymentDispute => {
	const { _id, ...rest } = doc;
	return PaymentDispute.parse({ ...rest, id: _id });
};

/** Payment disputes in Mongo: the unique gateway + case index refuses a second record for the same case. */
export class MongoPaymentDisputeRepository implements PaymentDisputeRepository {
	async insert(dispute: PaymentDispute, context?: TransactionContext): Promise<PaymentDispute> {
		const { id, ...rest } = dispute;
		// A dispute moves its order's money: the order is listed for the Insights refresh in this same write.
		return withOrderListed(context, async (session) => {
			await PaymentDisputeModel.create([{ _id: id, ...rest }], { session }).catch((error: unknown) => {
				if ((error as { code?: number }).code === 11000)
					throw new Error('duplicate_payment_dispute', { cause: error });
				throw error;
			});
			return { answer: dispute, orderId: dispute.orderId };
		});
	}

	async get(id: string, context?: TransactionContext): Promise<PaymentDispute | null> {
		const doc = await PaymentDisputeModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? disputeOf(doc) : null;
	}

	/** Joins the caller's transaction when there is one: a closed case's step asks it for the case that comes next. */
	async findByCase(gateway: string, caseId: string): Promise<PaymentDispute | null> {
		const doc = await PaymentDisputeModel.findOne({ gateway, caseId })
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? disputeOf(doc) : null;
	}

	/**
	 * Joins the caller's transaction when there is one, so the order money rule, worked out inside the transaction that
	 * closes a dispute as lost, counts that dispute (audit verdict, 23 Dec 2026).
	 */
	async listForOrder(orderId: string): Promise<PaymentDispute[]> {
		const docs = await PaymentDisputeModel.find({ orderId })
			.sort({ createdAt: 1, _id: 1 })
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(disputeOf);
	}

	async listOpen(limit: number): Promise<PaymentDispute[]> {
		const docs = await PaymentDisputeModel.find({ status: { $in: ['draft', 'open'] } })
			.sort({ createdAt: 1, _id: 1 })
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(disputeOf);
	}

	async listDrafts(limit: number): Promise<PaymentDispute[]> {
		const docs = await PaymentDisputeModel.find({ status: 'draft' })
			.sort({ createdAt: 1, _id: 1 })
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(disputeOf);
	}

	async listWaitingWriteOffs(limit: number): Promise<PaymentDispute[]> {
		const docs = await PaymentDisputeModel.find({
			status: 'lost',
			writeOff: { $ne: null },
			'writeOff.approvedAt': null,
		})
			.sort({ 'writeOff.requestedAt': 1, _id: 1 })
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(disputeOf);
	}

	async listLostOwing(limit: number): Promise<PaymentDispute[]> {
		const docs = await PaymentDisputeModel.find({ status: 'lost', 'close.receivableINR': { $gt: 0 } })
			.sort({ 'close.on': -1, _id: 1 })
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(disputeOf);
	}

	async save(
		dispute: PaymentDispute,
		expectedVersion: number,
		context?: TransactionContext,
	): Promise<PaymentDispute> {
		const { id, ...rest } = dispute;
		const next = { ...rest, version: expectedVersion + 1 };
		return withOrderListed(context, async (session) => {
			const result = await PaymentDisputeModel.replaceOne({ _id: id, version: expectedVersion }, next, {
				session,
			}).exec();
			if (result.matchedCount !== 1) throw new Error('payment_dispute_changed');
			return { answer: { ...dispute, version: expectedVersion + 1 }, orderId: dispute.orderId };
		});
	}
}
