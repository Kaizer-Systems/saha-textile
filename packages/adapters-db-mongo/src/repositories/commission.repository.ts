import {
	CommissionEntry,
	CommissionException,
	CommissionRuleSet,
	CommissionRuleSetVersion,
	CommissionSettings,
	type CreditNote,
	type Order,
	type TaxInvoice,
} from '@saha-textile/contracts';
import {
	standingSalesINR,
	type CommissionRepository,
	type SoldEntry,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	CommissionEntryModel,
	CommissionExceptionModel,
	CommissionRuleSetModel,
	CommissionRuleSetVersionModel,
	CommissionSettingsModel,
} from '../models/commission.model';
import { TaxInvoiceModel } from '../models/ledger.model';
import { OrderModel } from '../models/order.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { CreditNoteModel } from '../models/returns.model';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

const SETTINGS_ID = 'settings';
const versionId = (ruleSetId: string, version: number): string => `${ruleSetId}:${version}`;

/** A stored document back through its contract, so a body that no longer fits fails here, not in a payroll run. */
const read =
	<T>(schema: { parse(value: unknown): T }) =>
	(doc: AggregateDoc): T => {
		const { _id, ...rest } = doc;
		return schema.parse({ ...rest, id: _id });
	};
const toRuleSet = read(CommissionRuleSet);
const toException = read(CommissionException);
const toEntry = read(CommissionEntry);
const toVersion = (doc: AggregateDoc): CommissionRuleSetVersion => {
	const { _id: _drop, ...rest } = doc;
	return CommissionRuleSetVersion.parse(rest);
};
const docOf = <T extends { id: string }>(value: T) => {
	const { id, ...rest } = value;
	return { _id: id, ...rest };
};

/** Rule sets, versions, Where commission rules apply, exceptions and entries (see `CommissionRepository`). */
export class MongoCommissionRepository implements CommissionRepository {
	async listRuleSets(): Promise<CommissionRuleSet[]> {
		const docs = await CommissionRuleSetModel.find({}).sort({ kind: -1, name: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(toRuleSet);
	}

	async findRuleSet(id: string): Promise<CommissionRuleSet | null> {
		const doc = await CommissionRuleSetModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? toRuleSet(doc) : null;
	}

	async createRuleSet(ruleSet: CommissionRuleSet): Promise<boolean> {
		const { _id, ...fields } = docOf(ruleSet);
		const result = await CommissionRuleSetModel.updateOne(
			{ _id },
			{ $setOnInsert: fields },
			{ upsert: true, session: sessionFrom() },
		).exec();
		return result.upsertedCount > 0;
	}

	async saveRuleSet(ruleSet: CommissionRuleSet, expectedRevision: number): Promise<boolean> {
		const result = await CommissionRuleSetModel.replaceOne(
			{ _id: ruleSet.id, revision: expectedRevision },
			docOf(ruleSet),
			{ session: sessionFrom() },
		).exec();
		return result.matchedCount > 0;
	}

	async holdRuleSet(id: string): Promise<boolean> {
		// Nothing of the rule set itself changed, so its revision and the time of its last change stay.
		const held = await CommissionRuleSetModel.updateOne(
			{ _id: id, activeVersion: { $ne: null } },
			{ $inc: { claims: 1 } },
			{ session: sessionFrom() },
		).exec();
		return held.matchedCount > 0;
	}

	async deleteRuleSet(id: string, expectedRevision: number): Promise<boolean> {
		const result = await CommissionRuleSetModel.deleteOne(
			{ _id: id, revision: expectedRevision },
			{ session: sessionFrom() },
		).exec();
		return result.deletedCount > 0;
	}

	async activate(
		ruleSet: CommissionRuleSet,
		version: CommissionRuleSetVersion,
		expectedRevision: number,
	): Promise<boolean> {
		// Its own step, or the caller's where one runs: the line in the edit log is written there too.
		return new MongoTransactionManager().withTransaction(async (context) => {
			const session = sessionFrom(context);
			const result = await CommissionRuleSetModel.replaceOne(
				{ _id: ruleSet.id, revision: expectedRevision },
				docOf(ruleSet),
				{ session },
			).exec();
			if (result.matchedCount === 0) return false;
			await CommissionRuleSetVersionModel.create(
				[{ _id: versionId(version.ruleSetId, version.version), ...version }],
				{ session },
			);
			return true;
		});
	}

	async listVersions(ruleSetId: string): Promise<CommissionRuleSetVersion[]> {
		const docs = await CommissionRuleSetVersionModel.find({ ruleSetId })
			.sort({ version: -1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(toVersion);
	}

	async versionsOf(ruleSetIds: readonly string[], context?: TransactionContext): Promise<CommissionRuleSetVersion[]> {
		if (ruleSetIds.length === 0) return [];
		const docs = await CommissionRuleSetVersionModel.find({ ruleSetId: { $in: [...ruleSetIds] } })
			.sort({ ruleSetId: 1, version: -1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(toVersion);
	}

	async createPremadeIfMissing(ruleSet: CommissionRuleSet, version: CommissionRuleSetVersion): Promise<boolean> {
		const created = await this.createRuleSet(ruleSet);
		await CommissionRuleSetVersionModel.updateOne(
			{ _id: versionId(version.ruleSetId, version.version) },
			{ $setOnInsert: version },
			{ upsert: true },
		).exec();
		return created;
	}

	async getSettings(context?: TransactionContext): Promise<CommissionSettings | null> {
		const doc = await CommissionSettingsModel.findById(SETTINGS_ID)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) return null;
		const { _id: _drop, ...rest } = doc;
		return CommissionSettings.parse(rest);
	}

	async saveSettings(settings: CommissionSettings, expectedRevision: number): Promise<boolean> {
		if (expectedRevision === 0) {
			const result = await CommissionSettingsModel.updateOne(
				{ _id: SETTINGS_ID },
				{ $setOnInsert: settings },
				{ upsert: true, session: sessionFrom() },
			).exec();
			return result.upsertedCount > 0;
		}
		const result = await CommissionSettingsModel.replaceOne(
			{ _id: SETTINGS_ID, revision: expectedRevision },
			{ _id: SETTINGS_ID, ...settings },
			{ session: sessionFrom() },
		).exec();
		return result.matchedCount > 0;
	}

	async listExceptions(context?: TransactionContext): Promise<CommissionException[]> {
		const docs = await CommissionExceptionModel.find({})
			.sort({ since: 1, _id: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(toException);
	}

	async saveException(exception: CommissionException): Promise<void> {
		await CommissionExceptionModel.replaceOne({ _id: exception.id }, docOf(exception), {
			upsert: true,
			session: sessionFrom(),
		}).exec();
	}

	async deleteException(id: string): Promise<boolean> {
		const result = await CommissionExceptionModel.deleteOne({ _id: id }, { session: sessionFrom() }).exec();
		return result.deletedCount > 0;
	}

	async insertEntries(entries: readonly CommissionEntry[], context?: TransactionContext): Promise<void> {
		if (entries.length === 0) return;
		try {
			await CommissionEntryModel.insertMany(entries.map(docOf), { session: sessionFrom(context), ordered: true });
		} catch (error) {
			// Another copy wrote the same sale line, change or take-back first: the unique key keeps one.
			const e = error as { code?: number };
			if (e.code === 11000) throw new Error('commission_entry_exists', { cause: error });
			throw error;
		}
	}

	async saveEntry(entry: CommissionEntry, expectedVersion: number, context?: TransactionContext): Promise<boolean> {
		const result = await CommissionEntryModel.replaceOne(
			{ _id: entry.id, version: expectedVersion },
			docOf({ ...entry, version: expectedVersion + 1 }),
			{ session: sessionFrom(context) },
		).exec();
		return result.matchedCount > 0;
	}

	async entriesForOrder(orderId: string, context?: TransactionContext): Promise<CommissionEntry[]> {
		const docs = await CommissionEntryModel.find({ orderId })
			.sort({ createdAt: 1, _id: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(toEntry);
	}

	async entriesFor(employeeIds: readonly string[] | null, context?: TransactionContext): Promise<CommissionEntry[]> {
		const docs = await CommissionEntryModel.find(employeeIds ? { employeeId: { $in: [...employeeIds] } } : {})
			.sort({ saleDate: 1, createdAt: 1, _id: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(toEntry);
	}

	async salesBetween(employeeId: string, from: string, to: string, context?: TransactionContext): Promise<number> {
		const session = sessionFrom(context) ?? null;
		const sold = await CommissionEntryModel.find({
			employeeId,
			kind: 'earned',
			saleDate: { $gte: from, $lte: to },
		})
			.select({ employeeId: 1, orderId: 1, invoiceId: 1, lineId: 1, taxableINR: 1, createdAt: 1 })
			.session(session)
			.lean<SoldEntry[]>()
			.exec();
		const changed = await OrderModel.find({
			_id: { $in: [...new Set(sold.map((entry) => entry.orderId))] },
			'history.kind': 'salesman',
		})
			// The history is kept as the contract shapes it, so the schema names none of the fields inside it.
			.setOptions({ strictQuery: false })
			.select({ salesman: 1, history: 1 })
			.session(session)
			.lean<(Pick<Order, 'salesman' | 'history'> & { _id: string })[]>()
			.exec();
		const notes = await CreditNoteModel.find({
			invoiceId: { $in: [...new Set(sold.flatMap((entry) => entry.invoiceId ?? []))] },
		})
			.select({ invoiceId: 1, status: 1, debitNoteId: 1, kind: 1, lines: 1 })
			.session(session)
			.lean<CreditNote[]>()
			.exec();
		const invoices = await TaxInvoiceModel.find({ _id: { $in: [...new Set(notes.map((note) => note.invoiceId))] } })
			.select({ 'lines.lineId': 1, 'lines.quantity': 1 })
			.session(session)
			.lean<(Pick<TaxInvoice, 'lines'> & { _id: string })[]>()
			.exec();
		return standingSalesINR({
			sold,
			changed: changed.map(({ _id, ...order }) => ({ ...order, id: _id })),
			notes,
			invoices: invoices.map(({ _id, lines }) => ({ id: _id, lines })),
		});
	}
}
