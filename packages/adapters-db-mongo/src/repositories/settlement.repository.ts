import { Settlement, type SettlementKind, type SettlementListQuery } from '@saha-textile/contracts';
import type { SettlementRepository, TransactionContext } from '@saha-textile/core-domain';

import { SettlementModel } from '../models/bank.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const withId = (doc: AggregateDoc) => {
	const { _id, ...rest } = doc;
	return Settlement.parse({ ...rest, id: _id });
};

/** Gateway payouts and courier COD remittances in MongoDB (`settlements`). */
export class MongoSettlementRepository implements SettlementRepository {
	async insert(settlement: Settlement, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = settlement;
		await SettlementModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
	}

	async get(id: string): Promise<Settlement | null> {
		const doc = await SettlementModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? withId(doc) : null;
	}

	async list(query: SettlementListQuery) {
		const range = { date: { $gte: query.from, $lte: query.to } };
		// Brief 26 revision 8 (E4): a payout differs when what reached the bank isn't what its payments should have brought.
		const differ = { differencePaise: { $nin: [0, null] } };
		const kindRange = { ...range, kind: query.kind };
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

	async payoutReferencesIn(kind: SettlementKind, provider: string, references: readonly string[]) {
		const docs = await SettlementModel.find(
			{ kind, provider, payoutReference: { $in: [...references] } },
			{ payoutReference: 1 },
		)
			.lean<Array<{ payoutReference: string }>>()
			.exec();
		return new Set(docs.map((d) => d.payoutReference));
	}

	async payoutsOf(paymentIds: readonly string[]) {
		const asked = new Set(paymentIds);
		const docs = await SettlementModel.find(
			{ 'rows.paymentId': { $in: [...paymentIds] } },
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
		}).exec();
		const asked = new Set(paymentIds);
		return new Set(ids.map(String).filter((id) => asked.has(id)));
	}
}
