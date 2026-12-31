import { PaymentMethodNode } from '@saha-textile/contracts';
import { istDay, type PaymentMethodRepository, type TransactionContext } from '@saha-textile/core-domain';

import { LedgerEntryModel, PaymentModel } from '../models/orders-build.model';
import { PaymentDisputeModel } from '../models/payment-dispute.model';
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

/** Money recorded with one of these rows: as the machine or the code picked inside a method, else as the method itself. */
const takenBy = (ids: readonly string[], at = '') => ({
	$or: [
		{ [`${at}instrumentId`]: { $in: [...ids] } },
		{ [`${at}instrumentId`]: null, [`${at}methodId`]: { $in: [...ids] } },
	],
});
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

	async hold(id: string, context?: TransactionContext): Promise<void> {
		await PaymentMethodModel.updateOne(
			{ _id: id },
			{ $inc: { claims: 1 } },
			{ session: sessionFrom(context) },
		).exec();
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

	async lastTaken(ids: readonly string[], context?: TransactionContext): Promise<string | null> {
		const session = sessionFrom(context) ?? null;
		// The rows' ids aren't in these schemas; without strictQuery off, Mongoose would drop them from the filter. One after
		// the other: a step's session takes one question at a time.
		const payment = await PaymentModel.findOne(
			{ ...takenBy(ids), state: { $in: ['received', 'refunded', 'partRefunded'] } },
			{ receivedOn: 1 },
		)
			.setOptions({ strictQuery: false })
			.sort({ receivedOn: -1 })
			.session(session)
			.lean<{ receivedOn: string }>()
			.exec();
		const receipts = await LedgerEntryModel.find(
			{ ...takenBy(ids, 'landsBy.'), kind: 'receipt' },
			{ documentId: 1, at: 1 },
		)
			.setOptions({ strictQuery: false })
			.session(session)
			.lean<{ documentId: string; at: string }[]>()
			.exec();
		const disputes = await PaymentDisputeModel.find({ recoveries: { $elemMatch: takenBy(ids) } }, { recoveries: 1 })
			.setOptions({ strictQuery: false })
			.session(session)
			.lean<{ recoveries: { on: string; methodId?: string; instrumentId?: string | null }[] }[]>()
			.exec();
		// A cheque that came back, or a receipt entered wrongly: that money never went through the row.
		const undone = new Set(
			await LedgerEntryModel.distinct('documentId', {
				kind: 'receiptReversed',
				documentId: { $in: receipts.map(({ documentId }) => documentId) },
			})
				.session(session)
				.exec(),
		);
		const days = [
			...(payment ? [payment.receivedOn] : []),
			...receipts.filter(({ documentId }) => !undone.has(documentId)).map(({ at }) => istDay(at)),
			...disputes
				.flatMap(({ recoveries }) => recoveries)
				.filter(({ methodId, instrumentId }) => ids.includes(String(instrumentId ?? methodId)))
				.map(({ on }) => on),
		];
		return days.sort().at(-1) ?? null;
	}
}
