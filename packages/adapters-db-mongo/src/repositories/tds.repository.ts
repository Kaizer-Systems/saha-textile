import { randomUUID } from 'node:crypto';

import { TdsChallan, TdsDeduction, TdsFiling, TdsReceivable, type TdsFiledReturn } from '@saha-textile/contracts';
import type { TdsRepository, TransactionContext } from '@saha-textile/core-domain';

import { TdsChallanModel, TdsDeductionModel, TdsFilingModel, TdsReceivableModel } from '../models/cash.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const deductionOf = (doc: AggregateDoc): TdsDeduction => {
	const { _id, ...rest } = doc;
	return TdsDeduction.parse({ ...rest, id: _id });
};
const receivableOf = (doc: AggregateDoc): TdsReceivable => {
	const { _id, ...rest } = doc;
	return TdsReceivable.parse({ ...rest, id: _id });
};
const challanOf = (doc: AggregateDoc): TdsChallan => {
	const { _id, ...rest } = doc;
	return TdsChallan.parse({ ...rest, id: _id });
};

/** Brief 26 B2, B3: TDS deducted on payments and the challans that paid it, in MongoDB. */
export class MongoTdsRepository implements TdsRepository {
	async insertDeduction(deduction: TdsDeduction, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = deduction;
		await TdsDeductionModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
	}

	async deductions(from: string, to: string, context?: TransactionContext): Promise<TdsDeduction[]> {
		const docs = await TdsDeductionModel.find({ date: { $gte: from, $lte: to } })
			.sort({ date: 1, createdAt: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(deductionOf);
	}

	async forSource(
		type: TdsDeduction['source']['type'],
		id: string,
		context?: TransactionContext,
	): Promise<TdsDeduction | null> {
		const doc = await TdsDeductionModel.findOne({ 'source.type': type, 'source.id': id })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? deductionOf(doc) : null;
	}

	async markReversed(
		id: string,
		undone: NonNullable<TdsDeduction['undone']>,
		context?: TransactionContext,
	): Promise<void> {
		await TdsDeductionModel.updateOne(
			{ _id: id },
			{ $set: { reversed: true, undone } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async insertChallan(challan: TdsChallan, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = challan;
		try {
			await TdsChallanModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
		} catch (error) {
			// The once-only key: a challan already stands for this month, section, line, payees and CIN (`TDS_CHALLAN_KEY`).
			if ((error as { code?: number }).code === 11000)
				throw new Error('tds_challan_already_recorded', { cause: error });
			throw error;
		}
	}

	async tieChallan(deductionIds: readonly string[], challanId: string, context?: TransactionContext): Promise<void> {
		await TdsDeductionModel.updateMany(
			{ _id: { $in: [...deductionIds] }, challanId: null },
			{ $set: { challanId } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async claimMonth(
		month: string,
		code: string,
		context: TransactionContext,
	): Promise<{ deductions: TdsDeduction[]; challans: TdsChallan[] }> {
		const session = sessionFrom(context);
		const ofMonth = { code, date: { $gte: `${month}-01`, $lte: `${month}-31` } };
		// The claim: two transactions over one month and section meet on these writes (a new value each time, so it is
		// always a write).
		await TdsDeductionModel.updateMany(ofMonth, { $set: { tieRun: randomUUID() } }, { session }).exec();
		const deductions = await TdsDeductionModel.find(ofMonth)
			.session(session ?? null)
			.sort({ date: 1, createdAt: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		const challans = await TdsChallanModel.find({ month, code })
			.session(session ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return { deductions: deductions.map(deductionOf), challans: challans.map(challanOf) };
	}

	async undoChallan(
		id: string,
		undone: NonNullable<TdsChallan['undone']>,
		context?: TransactionContext,
	): Promise<TdsChallan | null> {
		const session = sessionFrom(context);
		// The claim: only a challan nobody has undone takes the mark, so two undos at once leave one.
		const doc = await TdsChallanModel.findOneAndUpdate(
			{ _id: id, $or: [{ undone: null }, { undone: { $exists: false } }] },
			{ $set: { undone } },
			{ returnDocument: 'after', session },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) return null;
		await TdsDeductionModel.updateMany({ challanId: id }, { $set: { challanId: null } }, { session }).exec();
		return challanOf(doc);
	}

	async reverseReceivables(receiptId: string, context?: TransactionContext): Promise<void> {
		await TdsReceivableModel.updateMany(
			{ receiptId },
			{ $set: { reversed: true } },
			{ session: sessionFrom(context) },
		)
			// Never without its filter: a path the schema does not declare must not be dropped from it.
			.setOptions({ strictQuery: false })
			.exec();
	}

	async filings(): Promise<TdsFiling[]> {
		const docs = await TdsFilingModel.find({}).sort({ to: -1 }).lean<AggregateDoc[]>().exec();
		return docs.map(({ _id, ...rest }) => TdsFiling.parse({ ...rest, quarter: _id }));
	}

	async insertFiling({ quarter, ...rest }: TdsFiling, context?: TransactionContext): Promise<boolean> {
		// The quarter is the document's own key, so two presses at once leave one filing: the second writes nothing.
		const { upsertedCount } = await TdsFilingModel.updateOne(
			{ _id: quarter },
			{ $setOnInsert: rest },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
		return upsertedCount === 1;
	}

	async addCorrection(
		quarter: string,
		filed: number,
		correction: TdsFiledReturn,
		context?: TransactionContext,
	): Promise<boolean> {
		// The claim: only while the quarter holds as many returns as the caller read, so two presses at once add one.
		const { modifiedCount } = await TdsFilingModel.updateOne(
			{ _id: quarter, returns: { $size: filed } },
			{ $push: { returns: correction } },
			{ session: sessionFrom(context) },
		)
			// Never without its filter: a path the schema does not declare must not be dropped from it.
			.setOptions({ strictQuery: false })
			.exec();
		return modifiedCount === 1;
	}

	async challans(): Promise<TdsChallan[]> {
		const docs = await TdsChallanModel.find({}).sort({ month: -1, paidOn: -1 }).lean<AggregateDoc[]>().exec();
		return docs.map(challanOf);
	}

	async insertReceivable(receivable: TdsReceivable, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = receivable;
		await TdsReceivableModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
	}

	async receivables(from: string, to: string): Promise<TdsReceivable[]> {
		const docs = await TdsReceivableModel.find({ date: { $gte: from, $lte: to } })
			.sort({ date: 1, createdAt: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(receivableOf);
	}

	async receivable(id: string): Promise<TdsReceivable | null> {
		const doc = await TdsReceivableModel.findOne({ _id: id }).lean<AggregateDoc>().exec();
		return doc ? receivableOf(doc) : null;
	}

	async markIn26as(
		id: string,
		in26as: boolean,
		on: string | null,
		context?: TransactionContext,
	): Promise<TdsReceivable> {
		const doc = await TdsReceivableModel.findOneAndUpdate(
			{ _id: id },
			{ $set: { in26as, in26asOn: in26as ? on : null } },
			{ new: true, session: sessionFrom(context) },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) throw new Error('tds_receivable_unknown');
		return receivableOf(doc);
	}
}
