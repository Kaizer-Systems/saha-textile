import {
	FeeInvoice,
	type PaymentGatewayId,
	Settlement,
	type SettlementKind,
	type SettlementListQuery,
} from '@saha-textile/contracts';
import {
	type PaidByPayout,
	PayoutHeldError,
	payoutHolds,
	type SettlementRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { FeeInvoiceModel, SettlementModel } from '../models/bank.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const withId = (doc: AggregateDoc) => {
	const { _id, ...rest } = doc;
	return Settlement.parse({ ...rest, id: _id });
};
const feeInvoiceOf = (doc: AggregateDoc) => {
	const { _id, ...rest } = doc;
	return FeeInvoice.parse({ ...rest, id: _id });
};

/** C-13: a payout whose import was not undone (an older one has no mark at all). */
const STANDING = { undone: null };

/** Gateway payouts and courier COD remittances in MongoDB (`settlements`). */
export class MongoSettlementRepository implements SettlementRepository {
	async insert(settlement: Settlement, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = settlement;
		try {
			await SettlementModel.create([{ _id: id, ...rest, holds: payoutHolds(settlement) }], {
				session: sessionFrom(context),
			});
		} catch (error) {
			if ((error as { code?: number }).code === 11000) throw new PayoutHeldError({ cause: error });
			throw error;
		}
	}

	async get(id: string, context?: TransactionContext): Promise<Settlement | null> {
		const doc = await SettlementModel.findById(id, null, { session: sessionFrom(context) })
			.lean<AggregateDoc>()
			.exec();
		return doc ? withId(doc) : null;
	}

	async waiting(): Promise<Settlement[]> {
		const docs = await SettlementModel.find({ waitingPaise: { $gt: 0 }, ...STANDING })
			.sort({ date: 1, _id: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(withId);
	}

	async saveCleared(settlement: Settlement, waitingPaise: number, context: TransactionContext): Promise<boolean> {
		const { rows, matched, expectedPaise, differencePaise, differingRows } = settlement;
		const result = await SettlementModel.updateOne(
			{ _id: settlement.id, waitingPaise, ...STANDING },
			{
				$set: {
					rows,
					matched,
					expectedPaise,
					differencePaise,
					differingRows,
					waitingPaise: settlement.waitingPaise,
				},
			},
			{ session: sessionFrom(context) },
		).exec();
		return result.modifiedCount === 1;
	}

	async lastPaidInto(gateway: PaymentGatewayId, bankAccountId: string): Promise<string | null> {
		const last = await SettlementModel.findOne(
			{ ...STANDING, kind: 'gateway', gateway, bankAccountId },
			{ date: 1 },
		)
			.sort({ date: -1 })
			.session(sessionFrom() ?? null)
			.lean<{ date: string }>()
			.exec();
		return last && last.date;
	}

	async list(query: SettlementListQuery, machineIds: readonly string[] = []) {
		const range = { date: { $gte: query.from, $lte: query.to } };
		// Brief 26 revision 8 (E4): a payout differs when what reached the bank isn't what its payments should have brought.
		const differ = { differencePaise: { $nin: [0, null] }, ...STANDING };
		// Revision 11 (K8): one store's payouts: matched to it, or to one of its machines.
		const store = query.locationId
			? { $or: [{ locationId: query.locationId }, { 'rows.instrumentId': { $in: [...machineIds] } }] }
			: {};
		const kindRange = { ...range, ...store, kind: query.kind };
		const chosen = query.show === 'differences' ? { ...kindRange, ...differ } : kindRange;
		const [docs, total, gateway, cod, cardMachine, differences] = await Promise.all([
			SettlementModel.find(chosen)
				.sort({ date: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			SettlementModel.countDocuments(chosen).exec(),
			SettlementModel.countDocuments({ ...range, kind: 'gateway' }).exec(),
			SettlementModel.countDocuments({ ...range, kind: 'cod' }).exec(),
			SettlementModel.countDocuments({ ...range, kind: 'card_machine' }).exec(),
			SettlementModel.countDocuments({ ...kindRange, ...differ }).exec(),
		]);
		const counts: Record<SettlementKind, number> = { gateway, cod, card_machine: cardMachine };
		return { items: docs.map(withId), total, counts, differences };
	}

	async payoutsHolding(holds: readonly string[], context?: TransactionContext) {
		const asked = new Set(holds);
		const docs = await SettlementModel.find(
			{ holds: { $in: [...holds] } },
			{ provider: 1, date: 1, holds: 1 },
			{ session: sessionFrom(context) },
		)
			.lean<{ _id: string; provider: string; date: string; holds: string[] }[]>()
			.exec();
		return docs.map((doc) => ({
			id: doc._id,
			provider: doc.provider,
			date: doc.date,
			holds: doc.holds.filter((hold) => asked.has(hold)),
		}));
	}

	async payoutsOf(paymentIds: readonly string[]) {
		const asked = new Set(paymentIds);
		const docs = await SettlementModel.find(
			{ 'rows.paymentId': { $in: [...paymentIds] }, ...STANDING },
			{ payoutReference: 1, date: 1, bankAccountId: 1, voucherId: 1, 'rows.paymentId': 1 },
		)
			.lean<
				{
					payoutReference: string;
					date: string;
					bankAccountId: string;
					voucherId: string | null;
					rows: { paymentId: string | null }[];
				}[]
			>()
			.exec();
		return docs.flatMap((doc) =>
			doc.rows
				.filter((row) => row.paymentId !== null && asked.has(row.paymentId))
				.map((row) => ({
					paymentId: row.paymentId as string,
					payoutReference: doc.payoutReference,
					date: doc.date,
					bankAccountId: doc.bankAccountId,
					voucherId: doc.voucherId,
				})),
		);
	}

	async settledPaymentIds(paymentIds: readonly string[]): Promise<Set<string>> {
		const ids = await SettlementModel.distinct('rows.paymentId', {
			'rows.paymentId': { $in: [...paymentIds] },
			...STANDING,
		}).exec();
		const asked = new Set(paymentIds);
		return new Set(ids.map(String).filter((id) => asked.has(id)));
	}

	async paidOutOf(paymentIds: readonly string[], context?: TransactionContext): Promise<PaidByPayout[]> {
		if (!paymentIds.length) return [];
		const asked = new Set(paymentIds);
		const docs = await SettlementModel.find(
			{ 'rows.paymentId': { $in: [...asked] }, ...STANDING },
			{ provider: 1, payoutReference: 1, date: 1, 'rows.paymentId': 1, 'rows.grossPaise': 1 },
			{ session: sessionFrom(context) },
		)
			.sort({ date: 1, _id: 1 })
			.lean<
				(Pick<Settlement, 'provider' | 'payoutReference' | 'date'> & {
					rows: { paymentId: string | null; grossPaise: number }[];
				})[]
			>()
			.exec();
		return docs.flatMap((doc) =>
			doc.rows
				.filter((row) => row.paymentId !== null && asked.has(row.paymentId))
				.map((row) => ({
					paymentId: row.paymentId as string,
					paise: row.grossPaise,
					provider: doc.provider,
					payoutReference: doc.payoutReference,
					date: doc.date,
				})),
		);
	}

	async markUndone(id: string, undone: NonNullable<Settlement['undone']>, context: TransactionContext) {
		const result = await SettlementModel.updateOne(
			{ _id: id, ...STANDING },
			{ $set: { undone }, $unset: { holds: 1 } },
			{ session: sessionFrom(context) },
		).exec();
		return result.modifiedCount === 1;
	}

	async refundDocumentsTaken(documentIds: readonly string[]): Promise<Set<string>> {
		const ids = await SettlementModel.distinct('rows.refundDocument.id', {
			'rows.refundDocument.id': { $in: [...documentIds] },
			...STANDING,
		}).exec();
		const asked = new Set(documentIds);
		return new Set(ids.map(String).filter((id) => asked.has(id)));
	}

	async feeInvoices(month?: string): Promise<FeeInvoice[]> {
		const docs = await FeeInvoiceModel.find(month ? { month } : {})
			.sort({ month: -1, _id: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(feeInvoiceOf);
	}

	async feeInvoice(id: string): Promise<FeeInvoice | null> {
		const doc = await FeeInvoiceModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? feeInvoiceOf(doc) : null;
	}

	async insertFeeInvoice(invoice: FeeInvoice, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = invoice;
		try {
			await FeeInvoiceModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
		} catch (error) {
			if ((error as { code?: number }).code === 11000)
				throw new Error('fee_invoice_month_taken', { cause: error });
			throw error;
		}
	}

	async saveFeeInvoice(invoice: FeeInvoice, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = invoice;
		await FeeInvoiceModel.replaceOne({ _id: id }, { _id: id, ...rest }, { session: sessionFrom(context) }).exec();
	}

	async unmatchFeeInvoice(invoice: FeeInvoice, run: number, context?: TransactionContext): Promise<boolean> {
		const { id, ...rest } = invoice;
		// The claim: only an invoice still matched on the run read is replaced, so two undos at once leave one.
		const onRun = run ? { matchRun: run } : { $or: [{ matchRun: 0 }, { matchRun: { $exists: false } }] };
		const result = await FeeInvoiceModel.replaceOne(
			{ _id: id, status: 'matched', ...onRun },
			{ _id: id, ...rest },
			{ session: sessionFrom(context) },
		).exec();
		return result.matchedCount === 1;
	}
}
