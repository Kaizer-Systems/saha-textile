import { PaypalRefund } from '@saha-textile/contracts';
import type { PaypalRefundRepository, TransactionContext } from '@saha-textile/core-domain';

import { PaypalRefundModel } from '../models/paypal-refund.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const recordOf = (doc: AggregateDoc): PaypalRefund => {
	const { _id, ...rest } = doc;
	return PaypalRefund.parse({ ...rest, id: _id });
};

/** "Refunded in PayPal" records in Mongo; the unique indexes refuse a second record for a transaction or a document. */
export class MongoPaypalRefundRepository implements PaypalRefundRepository {
	async insert(record: PaypalRefund, context?: TransactionContext): Promise<PaypalRefund> {
		const { id, ...rest } = record;
		await PaypalRefundModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) }).catch(
			(error: unknown) => {
				if ((error as { code?: number }).code === 11000)
					throw new Error('duplicate_paypal_refund', { cause: error });
				throw error;
			},
		);
		return record;
	}

	async listForOrder(orderId: string): Promise<PaypalRefund[]> {
		const docs = await PaypalRefundModel.find({ orderId })
			.sort({ createdAt: 1, _id: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(recordOf);
	}
}
