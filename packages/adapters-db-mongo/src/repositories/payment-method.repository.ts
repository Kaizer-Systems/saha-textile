import { PaymentMethodNode } from '@saha-textile/contracts';
import type { PaymentMethodRepository, TransactionContext } from '@saha-textile/core-domain';

import { PaymentMethodModel } from '../models/payment-method.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const rowOf = (doc: AggregateDoc): PaymentMethodNode => {
	const { _id, ...rest } = doc;
	return PaymentMethodNode.parse({ ...rest, id: _id });
};
const docOf = (row: PaymentMethodNode) => {
	const { id, ...rest } = row;
	return { _id: id, ...rest };
};

/** Settings › Payment methods in MongoDB (`paymentMethods`), brief 26 revision 9. */
export class MongoPaymentMethodRepository implements PaymentMethodRepository {
	async list(context?: TransactionContext): Promise<PaymentMethodNode[]> {
		const docs = await PaymentMethodModel.find({})
			.sort({ order: 1, _id: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(rowOf);
	}

	async get(id: string, context?: TransactionContext): Promise<PaymentMethodNode | null> {
		const doc = await PaymentMethodModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? rowOf(doc) : null;
	}

	async insert(rows: readonly PaymentMethodNode[], context?: TransactionContext): Promise<void> {
		if (!rows.length) return;
		await PaymentMethodModel.insertMany(rows.map(docOf), { session: sessionFrom(context) });
	}

	async save(
		row: PaymentMethodNode,
		expectedVersion: number,
		context?: TransactionContext,
	): Promise<PaymentMethodNode> {
		const next = { ...row, version: expectedVersion + 1 };
		const result = await PaymentMethodModel.replaceOne({ _id: row.id, version: expectedVersion }, docOf(next), {
			session: sessionFrom(context),
		}).exec();
		if (result.matchedCount === 0) throw new Error('payment_method_changed');
		return next;
	}

	async remove(id: string, context?: TransactionContext): Promise<void> {
		await PaymentMethodModel.deleteOne({ _id: id }, { session: sessionFrom(context) }).exec();
	}

	async markUsed(ids: readonly string[], context?: TransactionContext): Promise<void> {
		if (!ids.length) return;
		await PaymentMethodModel.updateMany(
			{ _id: { $in: [...ids] }, used: { $ne: true } },
			{ $set: { used: true } },
			{ session: sessionFrom(context) },
		).exec();
	}
}
