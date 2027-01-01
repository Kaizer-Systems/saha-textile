import { EDocCall, EDocSettings, EDocument } from '@saha-textile/contracts';
import {
	type EDocKeyStore,
	type EDocListFilter,
	type EDocRepository,
	type EDocumentChange,
	type EDocSecrets,
	type EDocSession,
	type EDocSessionStore,
	StaleVersionError,
	type TransactionContext,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import {
	EDocCallModel,
	EDocKeysModel,
	EDocSessionModel,
	EDocSettingsModel,
	EDocumentModel,
	type EDocSessionDoc,
} from '../models/edocs.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { open, seal, type Sealed } from '../sealing';
import { sessionFrom } from '../transaction-manager';

/** A read or write joins a transaction only when the caller hands its context over (see `role.repository.ts`). */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);

const strip = (doc: AggregateDoc): Record<string, unknown> => {
	const { _id, ...rest } = doc;
	void _id;
	return rest;
};
const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Settings, the IRN / e-way bill records and the activity log (accounts brief addendum 2). */
export class MongoEDocRepository implements EDocRepository {
	async getSettings(gstin: string, context?: TransactionContext): Promise<EDocSettings | null> {
		const doc = await EDocSettingsModel.findById(gstin)
			.session(within(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? EDocSettings.parse({ ...strip(doc), gstin: doc._id }) : null;
	}

	async saveSettings(
		settings: EDocSettings,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<EDocSettings> {
		const { gstin, ...rest } = settings;
		try {
			const result = await EDocSettingsModel.updateOne(
				{ _id: gstin, updatedAt: expectedUpdatedAt },
				{ $set: rest },
				{ upsert: expectedUpdatedAt === null, session: within(context) },
			).exec();
			if (result.matchedCount === 1 || result.upsertedCount === 1) return settings;
		} catch (error) {
			if ((error as { code?: number }).code !== 11000) throw error;
		}
		const now = await this.getSettings(gstin);
		throw new StaleVersionError('edoc_settings', gstin, {
			version: 0,
			updatedAt: now?.updatedAt ?? '',
			updatedBy: now?.updatedBy ?? null,
		});
	}

	async findActive(kind: 'eInvoice' | 'eWayBill', documentId: string): Promise<EDocument | null> {
		const doc = await EDocumentModel.findOne({ kind, documentId, status: 'active' }, null, {
			session: sessionFrom(),
		})
			.lean<AggregateDoc>()
			.exec();
		return doc ? EDocument.parse({ ...strip(doc), id: doc._id }) : null;
	}

	async findActiveByOrder(kind: 'eInvoice' | 'eWayBill', orderId: string): Promise<EDocument | null> {
		const doc = await EDocumentModel.findOne({ kind, orderId, status: 'active' })
			.sort({ createdAt: -1 })
			.lean<AggregateDoc>()
			.exec();
		return doc ? EDocument.parse({ ...strip(doc), id: doc._id }) : null;
	}

	async eWayBillsEnding(from: string, to: string, limit: number): Promise<EDocument[]> {
		const docs = await EDocumentModel.find({
			kind: 'eWayBill',
			status: 'active',
			validUntil: { $gt: from, $lte: to },
		})
			.sort({ validUntil: 1, _id: 1 })
			.limit(limit)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => EDocument.parse({ ...strip(doc), id: doc._id }));
	}

	async findById(id: string): Promise<EDocument | null> {
		const doc = await EDocumentModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? EDocument.parse({ ...strip(doc), id: doc._id }) : null;
	}

	async insert(doc: EDocument): Promise<void> {
		const { id, ...rest } = doc;
		await EDocumentModel.create([{ _id: id, ...rest }], { session: sessionFrom() });
	}

	async change(id: string, { partB, ...fields }: EDocumentChange): Promise<EDocument | null> {
		// `$literal`: what a person typed is kept as typed, never read as a field's name.
		const set: Record<string, unknown> = Object.fromEntries(
			Object.entries(fields)
				.filter(([, value]) => value !== undefined)
				.map(([field, value]) => [field, { $literal: value }]),
		);
		// A bill that has no Part B yet starts one, with no distance known.
		if (partB) set['partB'] = { $mergeObjects: [{ $literal: { distanceKm: 0 } }, '$partB', { $literal: partB }] };
		const doc = await EDocumentModel.findOneAndUpdate({ _id: id, status: 'active' }, [{ $set: set }], {
			new: true,
			updatePipeline: true,
			session: sessionFrom(),
		})
			.lean<AggregateDoc>()
			.exec();
		return doc ? EDocument.parse({ ...strip(doc), id: doc._id }) : null;
	}

	async list(filter: EDocListFilter): Promise<{ rows: EDocument[]; total: number }> {
		const query: Record<string, unknown> = { kind: filter.kind };
		if (filter.gstin) query['gstin'] = filter.gstin;
		if (filter.status) query['status'] = filter.status;
		if (filter.from || filter.to)
			query['documentDate'] = {
				...(filter.from ? { $gte: filter.from } : {}),
				...(filter.to ? { $lte: filter.to } : {}),
			};
		if (filter.q) {
			const re = new RegExp(escapeRegex(filter.q.trim()), 'i');
			query['$or'] = [{ documentNumber: re }, { irn: re }, { ewbNumber: re }, { ackNo: re }];
		}
		if (filter.validity) {
			const at = filter.at ?? new Date().toISOString();
			const dayLater = new Date(Date.parse(at) + 86_400_000).toISOString();
			query['$and'] = [
				filter.validity === 'current'
					? { $or: [{ validUntil: null }, { validUntil: { $gt: at } }] }
					: filter.validity === 'endsSoon'
						? { validUntil: { $gt: at, $lte: dayLater } }
						: { validUntil: { $ne: null, $lte: at } },
			];
		}
		const [docs, total] = await Promise.all([
			EDocumentModel.find(query)
				.sort({ documentDate: -1, _id: -1 })
				.skip((filter.page - 1) * filter.pageSize)
				.limit(filter.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			EDocumentModel.countDocuments(query).exec(),
		]);
		return { rows: docs.map((doc) => EDocument.parse({ ...strip(doc), id: doc._id })), total };
	}

	async logCall(call: EDocCall): Promise<void> {
		const { id, ...rest } = call;
		await EDocCallModel.create([{ _id: id, ...rest }], { session: sessionFrom() });
	}

	async listCalls(
		gstin: string | null,
		page: number,
		pageSize: number,
	): Promise<{ rows: EDocCall[]; total: number }> {
		const query = gstin ? { gstin } : {};
		const [docs, total] = await Promise.all([
			EDocCallModel.find(query)
				.sort({ at: -1, _id: -1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			EDocCallModel.countDocuments(query).exec(),
		]);
		return { rows: docs.map((doc) => EDocCall.parse({ ...strip(doc), id: doc._id })), total };
	}
}

/**
 * The automatic paths' secrets, AES-256-GCM with `EDOC_KEYS_KEY` (32 bytes, server settings only), the
 * mailbox pattern: a fresh IV per write, the tag checked on read, and a row that won't open reads as "no keys",
 * so the path shows as needing its keys again instead of failing.
 */
export class MongoEDocKeyStore implements EDocKeyStore {
	readonly available = true;
	private readonly key: Buffer;
	private readonly previousKey: Buffer | null;

	/**
	 * `previousKey` (EDOC_KEYS_KEY_PREVIOUS) serves a planned key change, as the mailbox key does: keys that open
	 * only with it are sealed again under the new key when read, so no path needs its keys entered again.
	 */
	constructor(key: Uint8Array, previousKey?: Uint8Array) {
		if (key.length !== 32) throw new Error('EDOC_KEYS_KEY must be 32 bytes');
		if (previousKey && previousKey.length !== 32) throw new Error('EDOC_KEYS_KEY_PREVIOUS must be 32 bytes');
		this.key = Buffer.from(key);
		this.previousKey = previousKey ? Buffer.from(previousKey) : null;
	}

	async put(gstin: string, path: string, secrets: EDocSecrets, context?: TransactionContext): Promise<void> {
		await EDocKeysModel.updateOne(
			{ _id: `${gstin}:${path}` },
			{ $set: { sealed: seal(this.key, JSON.stringify(secrets)) } },
			{ upsert: true, session: within(context) },
		).exec();
	}

	async get(gstin: string, path: string, context?: TransactionContext): Promise<EDocSecrets | null> {
		const doc = await EDocKeysModel.findById(`${gstin}:${path}`)
			.session(within(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		const sealed = doc?.['sealed'] as Sealed | undefined;
		if (!sealed) return null;
		const current = open(this.key, sealed);
		if (current !== null) return JSON.parse(current) as EDocSecrets;
		const previous = this.previousKey ? open(this.previousKey, sealed) : null;
		if (previous === null) return null;
		const secrets = JSON.parse(previous) as EDocSecrets;
		await this.put(gstin, path, secrets, context);
		return secrets;
	}

	async remove(gstin: string, path: string, context?: TransactionContext): Promise<void> {
		await EDocKeysModel.deleteOne({ _id: `${gstin}:${path}` }, { session: within(context) }).exec();
	}
}

/** Without EDOC_KEYS_KEY: nothing is stored; the screens say automatic paths need the server key first. */
export class UnavailableEDocKeyStore implements EDocKeyStore {
	readonly available = false;
	put(): Promise<void> {
		return Promise.reject(new Error('edoc_keys_key_missing'));
	}
	get(): Promise<EDocSecrets | null> {
		return Promise.resolve(null);
	}
	remove(): Promise<void> {
		return Promise.resolve();
	}
}

const StoredSession = z.object({
	token: z.string().min(1),
	secret: z.string().min(1).nullable(),
	expiresAt: z.number(),
});

/**
 * The shared sign-ins (A-08), sealed with EDOC_KEYS_KEY exactly as the keys are, so a token and NIC's session key are
 * never readable in the database. A row that won't open reads as "no session", and the next call signs in again.
 */
export class MongoEDocSessionStore implements EDocSessionStore {
	private readonly key: Buffer;
	private readonly previousKey: Buffer | null;

	constructor(key: Uint8Array, previousKey?: Uint8Array) {
		if (key.length !== 32) throw new Error('EDOC_KEYS_KEY must be 32 bytes');
		if (previousKey && previousKey.length !== 32) throw new Error('EDOC_KEYS_KEY_PREVIOUS must be 32 bytes');
		this.key = Buffer.from(key);
		this.previousKey = previousKey ? Buffer.from(previousKey) : null;
	}

	async get(key: string): Promise<EDocSession | null> {
		const doc = await EDocSessionModel.findById(key).lean<EDocSessionDoc>().exec();
		if (!doc) return null;
		const current = open(this.key, doc.sealed);
		const text = current ?? (this.previousKey ? open(this.previousKey, doc.sealed) : null);
		if (text === null) return null;
		const parsed = StoredSession.safeParse(JSON.parse(text));
		if (!parsed.success) return null;
		// Opened only with the key before a planned change: sealed again under the new key.
		if (current === null) await this.put(key, parsed.data);
		return parsed.data;
	}

	async put(key: string, session: EDocSession): Promise<void> {
		await EDocSessionModel.updateOne(
			{ _id: key },
			{ $set: { sealed: seal(this.key, JSON.stringify(session)), expiresAt: new Date(session.expiresAt) } },
			{ upsert: true },
		).exec();
	}
}
