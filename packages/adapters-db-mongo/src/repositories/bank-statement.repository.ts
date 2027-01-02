import { BankImport, BankLayout, BankLine, MatchRule, type BankLineQuery } from '@saha-textile/contracts';
import type { BankStatementRepository, TransactionContext } from '@saha-textile/core-domain';

import { BankImportModel, BankLayoutModel, BankLineModel, BankMatchRuleModel } from '../models/bank.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const withId = (doc: AggregateDoc) => {
	const { _id, ...rest } = doc;
	return { ...rest, id: _id };
};
const docOf = <T extends { id: string }>(value: T) => {
	const { id, ...rest } = value;
	return { _id: id, ...rest };
};
const STATUSES = ['unmatched', 'suggested', 'accepted', 'rejected'] as const;

/** Bank statements in MongoDB (`bankLayouts`, `bankLines`, `bankImports`). */
export class MongoBankStatementRepository implements BankStatementRepository {
	async layouts(context?: TransactionContext): Promise<BankLayout[]> {
		const docs = await BankLayoutModel.find({})
			.sort({ name: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => BankLayout.parse(withId(doc)));
	}

	async saveLayout(layout: BankLayout, context?: TransactionContext): Promise<void> {
		await BankLayoutModel.replaceOne({ _id: layout.id }, docOf(layout), {
			upsert: true,
			session: sessionFrom(context),
		}).exec();
	}

	async insertLines(lines: readonly BankLine[], context?: TransactionContext): Promise<void> {
		await BankLineModel.insertMany(lines.map(docOf), { session: sessionFrom(context) ?? null });
	}

	async insertImport(entry: BankImport, context?: TransactionContext): Promise<void> {
		await BankImportModel.create([docOf(entry)], { session: sessionFrom(context) });
	}

	async lines(bankAccountId: string, query: BankLineQuery) {
		const base = { bankAccountId, date: { $gte: query.from, $lte: query.to } };
		const chosen = query.status ? { ...base, status: query.status } : base;
		const [docs, total, ...counts] = await Promise.all([
			BankLineModel.find(chosen)
				.sort({ date: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			BankLineModel.countDocuments(chosen).exec(),
			...STATUSES.map((status) => BankLineModel.countDocuments({ ...base, status }).exec()),
		]);
		return {
			items: docs.map((doc) => BankLine.parse(withId(doc))),
			total,
			counts: Object.fromEntries(STATUSES.map((status, i) => [status, counts[i] as number])),
		};
	}

	async summary(): Promise<Record<string, { lastDate: string | null; toMatch: number }>> {
		const rows = await BankLineModel.aggregate<{ _id: string; lastDate: string; toMatch: number }>([
			{
				$group: {
					_id: '$bankAccountId',
					lastDate: { $max: '$date' },
					toMatch: { $sum: { $cond: [{ $in: ['$status', ['unmatched', 'suggested']] }, 1, 0] } },
				},
			},
		]).exec();
		return Object.fromEntries(rows.map((r) => [r._id, { lastDate: r.lastDate, toMatch: r.toMatch }]));
	}

	async rules(context?: TransactionContext): Promise<MatchRule[]> {
		// Two added at the same moment may have one place: the id says which is tried first, the same way every time.
		const docs = await BankMatchRuleModel.find({})
			.sort({ order: 1, _id: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => MatchRule.parse(withId(doc)));
	}

	async saveRule(rule: MatchRule, context?: TransactionContext): Promise<void> {
		await BankMatchRuleModel.replaceOne({ _id: rule.id }, docOf(rule), {
			upsert: true,
			session: sessionFrom(context),
		}).exec();
	}

	async line(id: string, context?: TransactionContext): Promise<BankLine | null> {
		const doc = await BankLineModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? BankLine.parse(withId(doc)) : null;
	}

	async saveLine(line: BankLine, context?: TransactionContext): Promise<void> {
		await BankLineModel.replaceOne({ _id: line.id }, docOf(line), { session: sessionFrom(context) }).exec();
	}

	async removeLine(id: string, context?: TransactionContext): Promise<boolean> {
		const session = sessionFrom(context);
		const removed = await BankLineModel.deleteOne({ _id: id, status: { $ne: 'accepted' } }, { session }).exec();
		return removed.deletedCount === 1;
	}

	async inPeriod(bankAccountId: string, from: string, to: string, open = false): Promise<BankLine[]> {
		const docs = await BankLineModel.find({
			bankAccountId,
			date: { $gte: from, $lte: to },
			...(open ? { status: { $ne: 'accepted' } } : {}),
		})
			.sort({ date: 1, _id: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => BankLine.parse(withId(doc)));
	}

	async statementTo(bankAccountId: string, day: string): Promise<{ netPaise: number; clearedIds: Set<string> }> {
		const lines = { bankAccountId, date: { $lte: day } };
		const [sums, cleared] = await Promise.all([
			BankLineModel.aggregate<{ netPaise: number }>([
				{ $match: lines },
				{ $group: { _id: null, netPaise: { $sum: { $subtract: ['$inPaise', '$outPaise'] } } } },
			]).exec(),
			BankLineModel.aggregate<{ _id: string }>([
				{ $match: { ...lines, status: 'accepted' } },
				{ $unwind: '$match.voucherIds' },
				{ $group: { _id: '$match.voucherIds' } },
			]).exec(),
		]);
		return { netPaise: sums[0]?.netPaise ?? 0, clearedIds: new Set(cleared.map((row) => row._id)) };
	}

	async earliestLine(bankAccountId: string): Promise<BankLine | null> {
		const doc = await BankLineModel.findOne({ bankAccountId })
			.sort({ date: 1, _id: 1 })
			.lean<AggregateDoc>()
			.exec();
		return doc ? BankLine.parse(withId(doc)) : null;
	}

	async importById(id: string): Promise<BankImport | null> {
		const doc = await BankImportModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? BankImport.parse(withId(doc)) : null;
	}

	async heldVoucherIds(bankAccountId: string, statuses: readonly BankLine['status'][]): Promise<Set<string>> {
		const ids = await BankLineModel.distinct('match.voucherIds', {
			bankAccountId,
			status: { $in: [...statuses] },
		}).exec();
		return new Set(ids.map(String));
	}

	async heldByAnother(
		line: Pick<BankLine, 'id' | 'bankAccountId'>,
		voucherIds: readonly string[],
		context: TransactionContext,
	): Promise<boolean> {
		const held = await BankLineModel.findOne(
			{
				bankAccountId: line.bankAccountId,
				'match.voucherIds': { $in: [...voucherIds] },
				status: 'accepted',
				_id: { $ne: line.id },
			},
			{ _id: 1 },
			{ session: sessionFrom(context) },
		)
			.lean()
			.exec();
		return !!held;
	}

	async acceptedDays(voucherIds: readonly string[]): Promise<Map<string, string>> {
		const asked = new Set(voucherIds);
		const lines = await BankLineModel.find(
			{ status: 'accepted', 'match.voucherIds': { $in: [...voucherIds] } },
			{ date: 1, 'match.voucherIds': 1 },
		)
			.lean<{ date: string; match: { voucherIds: string[] } }[]>()
			.exec();
		return new Map(
			lines.flatMap((line) => line.match.voucherIds.filter((id) => asked.has(id)).map((id) => [id, line.date])),
		);
	}

	async linesHolding(voucherId: string, context?: TransactionContext): Promise<BankLine[]> {
		const docs = await BankLineModel.find({ status: 'accepted', 'match.voucherIds': voucherId })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => BankLine.parse(withId(doc)));
	}
}
