import {
	AccountGroup,
	MoneyLanding,
	AccountsTemplate,
	type ChartOfAccounts,
	DocumentLock,
	GstReturnFiling,
	JournalVoucher,
	LawUpdateSettings,
	Ledger,
	OldDaySignOff,
	PeriodLock,
	InvoiceReminder,
	TaxInvoice,
	TemplateInstall,
	VoucherDraft,
	type VoucherKind,
} from '@saha-textile/contracts';
import {
	FIRST_SEND_KEY,
	type AccountsTemplateRepository,
	type DocumentLockClaim,
	type MoneyLandingRepository,
	type OnCreditQuery,
	type PapersOfReturn,
	type DocumentLockRepository,
	type GeneralLedgerRepository,
	type GstReturnRepository,
	type LawUpdatesRepository,
	type OldDayRepository,
	type PeriodLockRepository,
	type PlaceSet,
	type PostedDays,
	type ReminderClaim,
	StaleRevisionError,
	type StatementLine,
	type TaxInvoiceRepository,
	type TemplateInstallRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { IS_TEXT } from '../models/is-text';
import {
	AccountGroupModel,
	AccountsTemplateModel,
	LedgerSettingModel,
	DocumentLockModel,
	GstReturnModel,
	JournalLineModel,
	JournalVoucherModel,
	LedgerModel,
	OldDaySignOffModel,
	PeriodLockModel,
	TaxInvoiceModel,
	TemplateInstallModel,
	VoucherDraftModel,
} from '../models/ledger.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { insertInGroups } from '../insert-in-groups';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';
import { withOrderListed } from './insight-order-changes';

const strip = (doc: AggregateDoc): Record<string, unknown> => {
	const { _id, ...rest } = doc;
	void _id;
	return rest;
};
const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const voucherOf = (doc: AggregateDoc): JournalVoucher => JournalVoucher.parse({ ...strip(doc), id: doc._id });
/** Every location, or exactly these: an empty list matches nothing (audit IB-1). */
const locationFilter = (set: PlaceSet) => (set.every ? {} : { locationId: { $in: [...set.ids] } });

const chartOf = (groups: readonly AggregateDoc[], ledgers: readonly AggregateDoc[]): ChartOfAccounts => ({
	groups: groups.map((doc) => AccountGroup.parse({ ...strip(doc), id: doc._id })),
	ledgers: ledgers.map((doc) => Ledger.parse({ ...strip(doc), id: doc._id })),
});

/**
 * The general ledger in Mongo (accounts brief Q, T). A voucher and its line rows are written in the caller's
 * session, so a document and its posting commit together; posted rows are never updated except the reversal link and the
 * count of bank lines matched to them.
 */
export class MongoGeneralLedgerRepository implements GeneralLedgerRepository {
	async chart(): Promise<ChartOfAccounts> {
		const [groups, ledgers] = await Promise.all([
			AccountGroupModel.find({}).sort({ order: 1, name: 1 }).lean<AggregateDoc[]>().exec(),
			LedgerModel.find({}).sort({ name: 1 }).lean<AggregateDoc[]>().exec(),
		]);
		return chartOf(groups, ledgers);
	}

	async chartIn(context: TransactionContext): Promise<ChartOfAccounts> {
		const session = sessionFrom(context);
		// A step's session takes one read at a time.
		const groups = await AccountGroupModel.find({}, null, { session })
			.sort({ order: 1, name: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		const ledgers = await LedgerModel.find({}, null, { session }).sort({ name: 1 }).lean<AggregateDoc[]>().exec();
		return chartOf(groups, ledgers);
	}

	/**
	 * The groups and their ledgers in one transaction: a chart whose groups are there is never seeded again. Apart from
	 * any step that asks for it, which may be undone while the chart stays.
	 */
	async seedChart(chart: ChartOfAccounts): Promise<boolean> {
		try {
			return await new MongoTransactionManager().withTransaction(
				async (context) => {
					const session = sessionFrom(context);
					if (await AccountGroupModel.findOne({}, { _id: 1 }, { session }).lean()) return false;
					await AccountGroupModel.insertMany(
						chart.groups.map(({ id, ...rest }) => ({ _id: id, ...rest })),
						{ ordered: true, session },
					);
					await LedgerModel.insertMany(
						chart.ledgers.map(({ id, ...rest }) => ({ _id: id, ...rest })),
						{ ordered: true, session },
					);
					return true;
				},
				{ apart: true },
			);
		} catch (error) {
			// Another request seeded first (unique system keys): theirs stands.
			if ((error as { code?: number }).code === 11000) return false;
			throw error;
		}
	}

	async saveGroup(group: AccountGroup, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = group;
		const session = sessionFrom(context);
		await AccountGroupModel.replaceOne({ _id: id }, rest, { upsert: true, session }).exec();
	}

	async addLedger(ledger: Ledger, context: TransactionContext): Promise<void> {
		const { id, ...rest } = ledger;
		try {
			await LedgerModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
		} catch (error) {
			if ((error as { code?: number }).code === 11000) throw new StaleRevisionError('ledger', id);
			throw error;
		}
	}

	async changeLedger(ledger: Ledger, expectedUpdatedAt: string, context: TransactionContext): Promise<void> {
		const session = sessionFrom(context);
		const { id, ...rest } = ledger;
		const result = await LedgerModel.replaceOne({ _id: id, updatedAt: expectedUpdatedAt }, rest, {
			session,
		}).exec();
		if (result.matchedCount === 1) return;
		const now = await LedgerModel.findById(id, null, { session }).lean<AggregateDoc>().exec();
		throw new StaleRevisionError(
			'ledger',
			id,
			(now?.['updatedBy'] as string | null | undefined) ?? null,
			(now?.['updatedAt'] as string | null | undefined) ?? null,
		);
	}

	ledgersIn(groupIds: readonly string[], context: TransactionContext): Promise<Ledger[]> {
		return this.ledgersThat({ groupId: { $in: [...groupIds] } }, context);
	}

	ledgersOf(ids: readonly string[], context: TransactionContext): Promise<Ledger[]> {
		return this.ledgersThat({ _id: { $in: [...ids] } }, context);
	}

	private async ledgersThat(wanted: Record<string, object>, context: TransactionContext): Promise<Ledger[]> {
		const docs = await LedgerModel.find(wanted, null, { session: sessionFrom(context) })
			.sort({ name: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => Ledger.parse({ ...strip(doc), id: doc._id }));
	}

	async addLedgers(ledgers: readonly Ledger[], context: TransactionContext): Promise<void> {
		await insertInGroups(LedgerModel, ledgers, ({ id, ...rest }) => ({ _id: id, ...rest }), sessionFrom(context));
	}

	async findVoucherByKey(idempotencyKey: string, context?: TransactionContext): Promise<JournalVoucher | null> {
		const doc = await JournalVoucherModel.findOne({ idempotencyKey })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? voucherOf(doc) : null;
	}

	async insertVoucher(voucher: JournalVoucher, context?: TransactionContext): Promise<void> {
		const session = sessionFrom(context);
		const { id, ...rest } = voucher;
		try {
			await JournalVoucherModel.create([{ _id: id, ...rest }], { session });
		} catch (error) {
			if ((error as { code?: number }).code === 11000) throw new Error('duplicate_voucher_key', { cause: error });
			throw error;
		}
		await insertInGroups(
			JournalLineModel,
			voucher.lines,
			(line, index) => ({
				_id: `${id}:${index}`,
				voucherId: id,
				number: voucher.number,
				kind: voucher.kind,
				date: voucher.date,
				voucherNarration: voucher.narration,
				// T3: year-closing lines show on ledger statements but never count in balances.
				...(voucher.source?.type === 'yearClose' ? { closing: true } : {}),
				// E1: an edit's reversal of the version it replaces stays out of the statements, as that version does.
				...(voucher.replaced ? { replaced: true } : {}),
				...(voucher.ownDate ? { ownDate: voucher.ownDate } : {}),
				...line,
			}),
			session,
		);
	}

	async markReversed(voucherId: string, reversedById: string, context?: TransactionContext): Promise<void> {
		const result = await JournalVoucherModel.updateOne(
			{ _id: voucherId, reversedById: null },
			{ $set: { reversedById } },
			{ session: sessionFrom(context) },
		).exec();
		if (result.matchedCount !== 1) throw new Error('already_reversed');
	}

	async claimForBankLine(voucherIds: readonly string[], context: TransactionContext): Promise<boolean> {
		// One order of ids for every match, as in `claimForPayout`.
		const ids = [...new Set(voucherIds)].sort();
		if (!ids.length) return true;
		const taken = await JournalVoucherModel.updateMany(
			{ _id: { $in: ids }, replaced: { $ne: true } },
			{ $inc: { bankLineRevision: 1 } },
			{ session: sessionFrom(context) },
		).exec();
		return taken.matchedCount === ids.length;
	}

	async replaceVersion(
		previousId: string,
		nextId: string,
		reversalId: string,
		context?: TransactionContext,
	): Promise<void> {
		const session = sessionFrom(context);
		const result = await JournalVoucherModel.updateOne(
			{ _id: previousId, reversedById: null, supersededById: null },
			{ $set: { reversedById: reversalId, supersededById: nextId, replaced: true } },
			{ session },
		).exec();
		if (result.matchedCount !== 1) throw new StaleRevisionError('journalVoucher', previousId);
		await JournalLineModel.updateMany({ voucherId: previousId }, { $set: { replaced: true } }, { session }).exec();
	}

	async versionsOf(firstVersionId: string): Promise<JournalVoucher[]> {
		const docs = await JournalVoucherModel.find({ $or: [{ _id: firstVersionId }, { firstVersionId }] })
			.sort({ version: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(voucherOf);
	}

	async getVoucher(id: string): Promise<JournalVoucher | null> {
		const doc = await JournalVoucherModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? voucherOf(doc) : null;
	}

	async listVouchers(query: {
		from: string;
		to: string;
		kinds: readonly VoucherKind[];
		search: string;
		page: number;
		pageSize: number;
		standingBefore?: string;
	}): Promise<{ items: JournalVoucher[]; total: number }> {
		// E1: one row per voucher, at its latest version.
		const filter: Record<string, unknown> = { date: { $gte: query.from, $lte: query.to }, replaced: { $ne: true } };
		if (query.kinds.length) filter['kind'] = { $in: [...query.kinds] };
		if (query.search.trim()) {
			const re = new RegExp(escapeRegex(query.search.trim()), 'i');
			filter['$or'] = [{ number: re }, { narration: re }, { 'source.number': re }];
		}
		if (query.standingBefore) {
			// A missing field and null are one to this match: neither undone, nor the undoing of another.
			filter['reversedById'] = null;
			filter['reversalOfId'] = null;
			// The opening balances (core `beforeBooksStart`): an opening entry, or an import, on the books' eve.
			filter['$nor'] = [
				{ date: query.standingBefore, kind: 'opening' },
				{ date: query.standingBefore, 'source.type': 'import' },
			];
		}
		const [docs, total] = await Promise.all([
			JournalVoucherModel.find(filter)
				.sort({ date: -1, number: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			JournalVoucherModel.countDocuments(filter).exec(),
		]);
		return { items: docs.map(voucherOf), total };
	}

	async voucherDays(): Promise<string[]> {
		return (await JournalVoucherModel.distinct('date').exec()).map(String);
	}

	async standingOn(days: readonly string[]): Promise<JournalVoucher[]> {
		if (!days.length) return [];
		const docs = await JournalVoucherModel.find({
			date: { $in: [...days] },
			replaced: { $ne: true },
			// A missing field and null are one to this match: neither undone, nor the undoing of another.
			reversedById: null,
			reversalOfId: null,
		})
			.sort({ date: -1, number: -1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(voucherOf);
	}

	async postedDays(): Promise<PostedDays[]> {
		type Row = { _id: { kind: string; sourceType?: string | null }; first: string; last: string };
		const byKind = { kind: '$kind', sourceType: '$source.type' };
		const standing = await JournalVoucherModel.aggregate<Row>([
			// A missing field and null are one to this match: neither undone, nor the undoing of another.
			{ $match: { replaced: { $ne: true }, reversedById: null, reversalOfId: null } },
			{ $group: { _id: byKind, first: { $min: '$date' }, last: { $max: '$date' } } },
		]).exec();
		// Undone on another day: the earlier of the two days stays a day the books hold.
		const undoneLater = await JournalVoucherModel.aggregate<Row>([
			{ $match: { replaced: { $ne: true }, reversedById: { $type: 'string' } } },
			{
				$lookup: {
					from: JournalVoucherModel.collection.name,
					localField: 'reversedById',
					foreignField: '_id',
					pipeline: [{ $project: { date: 1 } }],
					as: 'undoing',
				},
			},
			{ $set: { undoneOn: { $first: '$undoing.date' } } },
			{ $match: { $expr: { $ne: ['$date', '$undoneOn'] } } },
			{ $group: { _id: byKind, first: { $min: { $min: ['$date', '$undoneOn'] } }, last: { $max: '$date' } } },
		]).exec();
		return [...standing, ...undoneLater].map((row) => ({
			kind: row._id.kind,
			sourceType: row._id.sourceType ?? null,
			first: row.first,
			last: row.last,
		}));
	}

	async balanceBefore(
		ledgerId: string,
		day: string,
		locations: PlaceSet,
		context?: TransactionContext,
	): Promise<number> {
		const [row] = await JournalLineModel.aggregate<{ debit: number; credit: number }>([
			{ $match: { ledgerId, date: { $lt: day }, ...locationFilter(locations) } },
			{ $group: { _id: null, debit: { $sum: '$debitPaise' }, credit: { $sum: '$creditPaise' } } },
		])
			.session(sessionFrom(context) ?? null)
			.exec();
		return row ? row.debit - row.credit : 0;
	}

	async statementLines(ledgerId: string, from: string, to: string, locations: PlaceSet): Promise<StatementLine[]> {
		// E1: an earlier version and its reversal cancel out on the same day; the statement shows the latest version.
		const docs = await JournalLineModel.find({
			ledgerId,
			date: { $gte: from, $lte: to },
			replaced: { $ne: true },
			...locationFilter(locations),
		})
			.sort({ date: 1, number: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => ({
			voucherId: String(doc['voucherId']),
			number: String(doc['number']),
			kind: doc['kind'] as VoucherKind,
			date: String(doc['date']),
			narration: String(doc['narration'] || doc['voucherNarration'] || ''),
			locationId: String(doc['locationId']),
			debitPaise: Number(doc['debitPaise'] ?? 0),
			creditPaise: Number(doc['creditPaise'] ?? 0),
		}));
	}

	async balancesAt(day: string, locations: PlaceSet): Promise<Record<string, number>> {
		const rows = await JournalLineModel.aggregate<{ _id: string; debit: number; credit: number }>([
			{ $match: { date: { $lte: day }, closing: { $ne: true }, ...locationFilter(locations) } },
			{ $group: { _id: '$ledgerId', debit: { $sum: '$debitPaise' }, credit: { $sum: '$creditPaise' } } },
		]).exec();
		return Object.fromEntries(rows.map((row) => [row._id, row.debit - row.credit]));
	}

	async dueReversals(day: string): Promise<JournalVoucher[]> {
		const docs = await JournalVoucherModel.find({ reverseOn: { $type: 'string', $lte: day }, reversedById: null })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(voucherOf);
	}

	async ledgerInUse(ledgerId: string, context?: TransactionContext): Promise<boolean> {
		return !!(await JournalLineModel.exists({ ledgerId })
			.session(sessionFrom(context) ?? null)
			.exec());
	}

	async listDrafts(): Promise<VoucherDraft[]> {
		// B-21: a draft that was posted is kept as the record of what it became, and is no draft any more.
		const docs = await VoucherDraftModel.find({ postedVoucherId: null })
			.sort({ updatedAt: -1, _id: -1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => VoucherDraft.parse({ ...strip(doc), id: doc._id }));
	}

	async getDraft(id: string): Promise<VoucherDraft | null> {
		const doc = await VoucherDraftModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? VoucherDraft.parse({ ...strip(doc), id: doc._id }) : null;
	}

	async saveDraft(
		draft: VoucherDraft,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void> {
		const { id, ...rest } = draft;
		const session = sessionFrom(context);
		if (expectedUpdatedAt === null) {
			try {
				await VoucherDraftModel.create([{ _id: id, ...rest }], { session });
			} catch (error) {
				if ((error as { code?: number }).code === 11000)
					throw new Error('duplicate_draft_key', { cause: error });
				throw error;
			}
			return;
		}
		const result = await VoucherDraftModel.replaceOne({ _id: id, updatedAt: expectedUpdatedAt }, rest, {
			session,
		}).exec();
		if (result.matchedCount !== 1) throw new StaleRevisionError('voucherDraft', id);
	}

	async deleteDraft(id: string, context?: TransactionContext): Promise<void> {
		await VoucherDraftModel.deleteOne({ _id: id }, { session: sessionFrom(context) }).exec();
	}

	async claimDraft(
		id: string,
		posted: { voucherId: string; number: string; at: string },
		context: TransactionContext,
	): Promise<VoucherDraft | null> {
		const session = sessionFrom(context);
		// The claim: taken only while the draft is not posted. Two postings of one draft write the same row, so the
		// second transaction either waits and then finds it taken, or is turned back and tried again.
		await VoucherDraftModel.updateOne(
			{ _id: id, postedVoucherId: null },
			{ $set: { postedVoucherId: posted.voucherId, postedNumber: posted.number, updatedAt: posted.at } },
			{ session },
		).exec();
		const doc = await VoucherDraftModel.findById(id)
			.session(session ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? VoucherDraft.parse({ ...strip(doc), id: doc._id }) : null;
	}

	async vouchersOfSource(type: string, id: string, context?: TransactionContext): Promise<JournalVoucher[]> {
		const docs = await JournalVoucherModel.find({ 'source.type': type, 'source.id': id })
			.session(sessionFrom(context) ?? null)
			.sort({ createdAt: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(voucherOf);
	}

	async standingFrom(
		types: readonly string[],
		from: string,
		to: string,
		only: { moved: boolean } = { moved: false },
	): Promise<JournalVoucher[]> {
		const docs = await JournalVoucherModel.find({
			date: { $gte: from, $lte: to },
			'source.type': { $in: [...types] },
			reversedById: null,
			reversalOfId: null,
			replaced: { $ne: true },
			...(only.moved ? { ownDate: { $type: 'string' } } : {}),
		})
			.sort({ date: 1, number: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(voucherOf);
	}
}

/** Month locks per part of the books (T1, T2). */
export class MongoPeriodLockRepository implements PeriodLockRepository {
	async list(context?: TransactionContext): Promise<PeriodLock[]> {
		const docs = await PeriodLockModel.find({})
			.session(sessionFrom(context) ?? null)
			.sort({ month: 1, part: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => PeriodLock.parse(strip(doc)));
	}

	async save(
		locks: readonly PeriodLock[],
		expectedAt: ReadonlyMap<string, string | null> | undefined,
		context: TransactionContext,
	): Promise<void> {
		if (!locks.length) return;
		const session = sessionFrom(context);
		const keyOf = (lock: PeriodLock) => `${lock.month}:${lock.part}`;
		if (!expectedAt) {
			await PeriodLockModel.bulkWrite(
				locks.map((lock) => ({
					replaceOne: {
						filter: { _id: keyOf(lock) },
						replacement: { _id: keyOf(lock), ...lock },
						upsert: true,
					},
				})),
				{ session },
			);
			return;
		}
		// A-14: each row is replaced only while it stands as it was read (its `at`; a missing row is put in), and all
		// of them or none. A row someone changed meanwhile matches nothing; putting it in then collides with the row
		// that is there, and the whole save is turned back.
		for (const lock of locks) {
			const _id = keyOf(lock);
			try {
				await PeriodLockModel.replaceOne(
					{ _id, at: expectedAt.get(_id) ?? null },
					{ _id, ...lock },
					{ upsert: true, session },
				).exec();
			} catch (error) {
				if ((error as { code?: number }).code === 11000) throw new StaleRevisionError('periodLock', _id);
				throw error;
			}
		}
	}
}

/** Who is editing a document (D10). */
export class MongoDocumentLockRepository implements DocumentLockRepository {
	private key = (type: string, id: string) => `${type}:${id}`;

	async get(documentType: string, documentId: string): Promise<DocumentLock | null> {
		const doc = await DocumentLockModel.findById(this.key(documentType, documentId)).lean<AggregateDoc>().exec();
		return doc ? DocumentLock.parse(strip(doc)) : null;
	}

	async acquire(lock: DocumentLockClaim, staleBefore: string): Promise<DocumentLock> {
		const _id = this.key(lock.documentType, lock.documentId);
		try {
			// An upsert that returns the new document always finds one; orFail keeps the type honest.
			const doc = await DocumentLockModel.findOneAndUpdate(
				{ _id, $or: [{ holderId: lock.holderId }, { lastActiveAt: { $lt: staleBefore } }] },
				{ $set: lock },
				{ upsert: true, new: true },
			)
				.orFail()
				.lean<AggregateDoc>()
				.exec();
			return DocumentLock.parse(strip(doc));
		} catch (error) {
			// The upsert lost to a live lock held by someone else.
			if ((error as { code?: number }).code !== 11000) throw error;
		}
		const current = await this.get(lock.documentType, lock.documentId);
		if (!current) throw new Error('document_lock_unavailable');
		return current;
	}

	async heldBy(holderId: string): Promise<DocumentLock[]> {
		const docs = await DocumentLockModel.find({ holderId }).lean<AggregateDoc[]>().exec();
		return docs.map((doc) => DocumentLock.parse(strip(doc)));
	}

	async takeOver(lock: DocumentLockClaim, context?: TransactionContext): Promise<DocumentLock> {
		const _id = this.key(lock.documentType, lock.documentId);
		const session = sessionFrom(context);
		await DocumentLockModel.replaceOne({ _id }, { _id, ...lock }, { upsert: true, session }).exec();
		return DocumentLock.parse(lock);
	}

	async touch(documentType: string, documentId: string, holderId: string, at: string): Promise<boolean> {
		const result = await DocumentLockModel.updateOne(
			{ _id: this.key(documentType, documentId), holderId },
			{ $set: { lastActiveAt: at } },
		).exec();
		return result.matchedCount === 1;
	}

	async release(documentType: string, documentId: string, holderId: string): Promise<void> {
		await DocumentLockModel.deleteOne({ _id: this.key(documentType, documentId), holderId }).exec();
	}

	async askRelease(
		documentType: string,
		documentId: string,
		askedBy: string,
		at: string,
		context?: TransactionContext,
	): Promise<boolean> {
		const result = await DocumentLockModel.updateOne(
			{ _id: this.key(documentType, documentId) },
			{ $set: { releaseAskedBy: askedBy, releaseAskedAt: at } },
			{ session: sessionFrom(context) },
		).exec();
		return result.matchedCount === 1;
	}
}

/** "Days to put right": what was signed off, and by whom. */
export class MongoOldDayRepository implements OldDayRepository {
	async signOffs(): Promise<OldDaySignOff[]> {
		const docs = await OldDaySignOffModel.find({}).sort({ at: -1 }).lean<AggregateDoc[]>().exec();
		return docs.map((doc) => OldDaySignOff.parse({ ...strip(doc), id: doc._id }));
	}

	async sign({ id, ...rest }: OldDaySignOff, context?: TransactionContext): Promise<boolean> {
		// The entry is the document's own key, so two people at once leave one sign-off: the second writes nothing.
		const { upsertedCount } = await OldDaySignOffModel.updateOne(
			{ _id: id },
			{ $setOnInsert: rest },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
		return upsertedCount === 1;
	}
}

/** Returns marked filed (G8). */
export class MongoGstReturnRepository implements GstReturnRepository {
	async list(context?: TransactionContext): Promise<GstReturnFiling[]> {
		const docs = await GstReturnModel.find({})
			.session(sessionFrom(context) ?? null)
			.sort({ month: -1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => GstReturnFiling.parse(strip(doc)));
	}

	async insert(filing: GstReturnFiling, context?: TransactionContext): Promise<void> {
		try {
			await GstReturnModel.create(
				[{ _id: `${filing.gstRegistrationId}:${filing.returnType}:${filing.month}`, ...filing }],
				{ session: sessionFrom(context) },
			);
		} catch (error) {
			if ((error as { code?: number }).code === 11000) throw new Error('duplicate_gst_filing', { cause: error });
			throw error;
		}
	}

	async remove(
		filing: Pick<GstReturnFiling, 'gstRegistrationId' | 'returnType' | 'month' | 'at'>,
		context?: TransactionContext,
	): Promise<boolean> {
		const { gstRegistrationId, returnType, month, at } = filing;
		const removed = await GstReturnModel.deleteOne(
			{ _id: `${gstRegistrationId}:${returnType}:${month}`, at },
			{ session: sessionFrom(context) },
		).exec();
		return removed.deletedCount === 1;
	}
}

const invoiceOf = (doc: AggregateDoc): TaxInvoice => TaxInvoice.parse({ ...strip(doc), id: doc._id });

/** The invoices a return's period reads: by the month a paper carries, else by its own day. */
const papersOfReturn = (ofDays: Record<string, unknown>, { take, months }: PapersOfReturn): Record<string, unknown> =>
	take === 'moved'
		? {
				$or: [
					{ reportedIn: { $in: [...months] } },
					{ taxIn: { $in: [...months] } },
					{ ...ofDays, $or: [{ reportedIn: IS_TEXT }, { taxIn: IS_TEXT }] },
				],
			}
		: { $or: [{ [take]: { $in: [...months] } }, { ...ofDays, [take]: null }] };

/** Tax invoices (accounts brief D1). */
export class MongoTaxInvoiceRepository implements TaxInvoiceRepository {
	/** Lists the order for the Insights refresh in the same write: a sale's GST is what its issued invoice charges. */
	async insert(invoice: TaxInvoice, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = invoice;
		try {
			await withOrderListed(context, async (session) => {
				await TaxInvoiceModel.create([{ _id: id, ...rest }], { session });
				return { answer: undefined, orderId: invoice.orderId };
			});
		} catch (error) {
			const duplicate = error as { code?: number; keyPattern?: Record<string, unknown> };
			// OS-05: the key "one issued invoice per order line" answers differently from a taken number or parcel.
			if (duplicate.code === 11000 && duplicate.keyPattern && 'lines.lineId' in duplicate.keyPattern)
				throw new Error('tax_invoice_line_taken', { cause: error });
			if (duplicate.code === 11000) throw new Error('duplicate_tax_invoice', { cause: error });
			throw error;
		}
	}

	async get(id: string): Promise<TaxInvoice | null> {
		const doc = await TaxInvoiceModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? invoiceOf(doc) : null;
	}

	async listForOrder(orderId: string): Promise<TaxInvoice[]> {
		// Joins the transaction in progress: a counter sale issues its invoice and posts its payments in one, and the
		// payments must see the invoice (brief 26 B13, found by the proprietorship's year of books).
		const docs = await TaxInvoiceModel.find({ orderId })
			.sort({ createdAt: 1 })
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(invoiceOf);
	}

	async listForGstin(gstin: string, from: string, to: string, of?: PapersOfReturn): Promise<TaxInvoice[]> {
		const ofDays = { date: { $gte: from, $lte: to } };
		const docs = await TaxInvoiceModel.find({ gstin, ...(of ? papersOfReturn(ofDays, of) : ofDays) })
			.setOptions({ strictQuery: false })
			.sort({ date: 1, number: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(invoiceOf);
	}

	async findByShipment(shipmentId: string, context?: TransactionContext): Promise<TaxInvoice | null> {
		const doc = await TaxInvoiceModel.findOne({ shipmentId })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? invoiceOf(doc) : null;
	}

	async findByShipments(shipmentIds: readonly string[]): Promise<TaxInvoice[]> {
		if (!shipmentIds.length) return [];
		// The index holds the invoices of a parcel alone, and is used only where the query says that it asks for no others.
		const docs = await TaxInvoiceModel.find({ shipmentId: { $in: [...shipmentIds], $type: 'string' } })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(invoiceOf);
	}

	async linkShipment(id: string, shipmentId: string, context?: TransactionContext): Promise<void> {
		const result = await TaxInvoiceModel.updateOne(
			{ _id: id, shipmentId: null },
			{ $set: { shipmentId } },
			{ session: sessionFrom(context) },
		);
		if (result.matchedCount !== 1) throw new Error('invoice_already_linked');
	}

	async list(query: { from: string; to: string; search: string; page: number; pageSize: number }) {
		const filter: Record<string, unknown> = { date: { $gte: query.from, $lte: query.to } };
		if (query.search.trim()) {
			const re = new RegExp(escapeRegex(query.search.trim()), 'i');
			filter['$or'] = [{ number: re }, { orderNumber: re }, { 'buyer.name': re }, { 'buyer.gstin': re }];
		}
		const [docs, total] = await Promise.all([
			TaxInvoiceModel.find(filter)
				.sort({ date: -1, number: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			TaxInvoiceModel.countDocuments(filter).exec(),
		]);
		return { items: docs.map(invoiceOf), total };
	}

	async listOnCredit(query: OnCreditQuery): Promise<TaxInvoice[]> {
		const after = query.after ?? null;
		const docs = await TaxInvoiceModel.find({
			status: 'issued',
			'credit.dueOn': { $type: 'string' },
			'credit.settledOn': { $exists: false },
			// The first send is the message the reminders follow (core's FIRST_SEND_KEY).
			'reminders.key': query.sent ? FIRST_SEND_KEY : { $ne: FIRST_SEND_KEY },
			...(query.locationIds ? { locationId: { $in: [...query.locationIds] } } : {}),
			// The page after the last invoice read: a row that left the list since then moves nothing.
			...(after
				? {
						$or: [
							{ 'credit.dueOn': { $gt: after.dueOn } },
							{ 'credit.dueOn': after.dueOn, _id: { $gt: after.id } },
						],
					}
				: {}),
		})
			.sort({ 'credit.dueOn': 1, _id: 1 })
			.limit(query.limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(invoiceOf);
	}

	/**
	 * One guarded write: the message is pushed only while none with its key is on the invoice and none went for the
	 * invoice on the same day, so of two API copies (or two runs, or two presses) asking at once exactly one is
	 * answered true, and an invoice gets one message a day.
	 */
	async claimReminder(id: string, reminder: InvoiceReminder, context?: TransactionContext): Promise<boolean> {
		const result = await TaxInvoiceModel.updateOne(
			{
				_id: id,
				status: 'issued',
				'reminders.key': { $ne: reminder.key },
				...(reminder.sentOn ? { 'reminders.sentOn': { $ne: reminder.sentOn } } : {}),
			},
			{ $push: { reminders: reminder } },
			{ strict: false, session: sessionFrom(context) },
		)
			.setOptions({ strictQuery: false })
			.exec();
		return result.modifiedCount === 1;
	}

	async reopenCredit(orderId: string, context?: TransactionContext): Promise<void> {
		await TaxInvoiceModel.updateMany(
			{ orderId, 'credit.settledOn': { $exists: true } },
			{ $unset: { 'credit.settledOn': 1 } },
			{ strict: false, session: sessionFrom(context) },
		)
			.setOptions({ strictQuery: false })
			.exec();
	}

	async markCreditSettled(id: string, day: string): Promise<void> {
		await TaxInvoiceModel.updateOne(
			{ _id: id, 'credit.dueOn': { $type: 'string' }, 'credit.settledOn': { $exists: false } },
			{ $set: { 'credit.settledOn': day } },
			{ strict: false },
		)
			.setOptions({ strictQuery: false })
			.exec();
	}

	async releaseReminder(id: string, { key, sentOn }: ReminderClaim): Promise<void> {
		await TaxInvoiceModel.updateOne({ _id: id }, { $pull: { reminders: { key, sentOn } } }, { strict: false })
			.setOptions({ strictQuery: false })
			.exec();
	}

	async cancel(id: string, cancellation: NonNullable<TaxInvoice['cancellation']>, context?: TransactionContext) {
		await withOrderListed(context, async (session) => {
			const cancelled = await TaxInvoiceModel.findOneAndUpdate(
				{ _id: id, status: 'issued' },
				{ $set: { status: 'cancelled', cancellation } },
				{ session, projection: { orderId: 1 } },
			)
				.lean<{ orderId?: string }>()
				.exec();
			if (!cancelled) throw new Error('invoice_not_cancellable');
			return { answer: undefined, orderId: cancelled.orderId };
		});
	}
}

/** The accounts templates library (T2). */
export class MongoAccountsTemplateRepository implements AccountsTemplateRepository {
	private of = (doc: AggregateDoc): AccountsTemplate => AccountsTemplate.parse({ ...strip(doc), id: doc._id });

	async list(): Promise<AccountsTemplate[]> {
		const docs = await AccountsTemplateModel.find({}).sort({ code: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(this.of);
	}

	async findByCode(code: string): Promise<AccountsTemplate | null> {
		const doc = await AccountsTemplateModel.findOne({ code }).lean<AggregateDoc>().exec();
		return doc ? this.of(doc) : null;
	}

	async insert(template: AccountsTemplate): Promise<void> {
		const { id, ...rest } = template;
		try {
			await AccountsTemplateModel.create({ _id: id, ...rest });
		} catch (error) {
			if ((error as { code?: number }).code === 11000)
				throw new Error('duplicate_template_code', { cause: error });
			throw error;
		}
	}

	async save(template: AccountsTemplate, expectedUpdatedAt: string): Promise<void> {
		const { id, ...rest } = template;
		const result = await AccountsTemplateModel.replaceOne({ _id: id, updatedAt: expectedUpdatedAt }, rest).exec();
		if (result.matchedCount !== 1) throw new Error('template_changed');
	}
}

/** Which version of each template the books were installed from (T2). */
export class MongoTemplateInstallRepository implements TemplateInstallRepository {
	async list(context?: TransactionContext): Promise<TemplateInstall[]> {
		const docs = await TemplateInstallModel.find({})
			.sort({ _id: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => TemplateInstall.parse(strip(doc)));
	}

	async save(install: TemplateInstall, context?: TransactionContext): Promise<void> {
		await TemplateInstallModel.replaceOne(
			{ _id: install.code },
			{ _id: install.code, ...install },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}
}

/** RI: "Law updates that change no recorded document", a single settings document (`_id: 'lawUpdates'`). */
export class MongoLawUpdatesRepository implements LawUpdatesRepository {
	async get(): Promise<LawUpdateSettings> {
		const doc = await LedgerSettingModel.findById('lawUpdates').lean<AggregateDoc>().exec();
		return LawUpdateSettings.parse(doc ? strip(doc) : {});
	}

	async save(
		settings: LawUpdateSettings,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void> {
		try {
			const result = await LedgerSettingModel.updateOne(
				{ _id: 'lawUpdates', updatedAt: expectedUpdatedAt },
				{ $set: settings },
				{ upsert: expectedUpdatedAt === null, session: sessionFrom(context) },
			).exec();
			if (result.matchedCount + result.upsertedCount !== 1) throw new Error('law_updates_changed');
		} catch (error) {
			if ((error as { code?: number }).code === 11000) throw new Error('law_updates_changed', { cause: error });
			throw error;
		}
	}
}

/** Where money lands (AP-D1): a single settings document. */
export class MongoMoneyLandingRepository implements MoneyLandingRepository {
	async get(): Promise<MoneyLanding> {
		const doc = await LedgerSettingModel.findById('moneyLanding').lean<AggregateDoc>().exec();
		return MoneyLanding.parse(doc ? strip(doc) : {});
	}

	async save(landing: MoneyLanding, expectedUpdatedAt: string | null): Promise<void> {
		try {
			const result = await LedgerSettingModel.updateOne(
				{ _id: 'moneyLanding', updatedAt: expectedUpdatedAt },
				{ $set: landing },
				{ upsert: expectedUpdatedAt === null },
			).exec();
			if (result.matchedCount + result.upsertedCount !== 1) throw new Error('money_landing_changed');
		} catch (error) {
			if ((error as { code?: number }).code === 11000) throw new Error('money_landing_changed', { cause: error });
			throw error;
		}
	}
}
