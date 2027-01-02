import type { AdminUser, Paginated } from '@saha-textile/contracts';
import {
	AccountAlreadyExistsError,
	type AdminUserListFilter,
	type AdminUserRepository,
	type StaffIdReservationRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { toAdminUser } from '../mappers';
import {
	AdminInviteModel,
	type AdminUserDoc,
	AdminUserModel,
	IS_TEXT,
	PinCredentialModel,
	StaffIdReservationModel,
} from '../models/index';
import { sessionFrom } from '../transaction-manager';

/** MongoDB's duplicate-key error: the only collision a unique index can raise. */
const DUPLICATE_KEY = 11000;
const isDuplicateKey = (error: unknown): boolean =>
	typeof error === 'object' && error !== null && (error as { code?: unknown }).code === DUPLICATE_KEY;

/** A write joins a transaction only when the caller hands its context over (see `role.repository.ts`). */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);

async function pinConfiguredFor(ids: string[], context?: TransactionContext): Promise<Set<string>> {
	if (ids.length === 0) return new Set();
	const rows = await PinCredentialModel.find({ adminUserId: { $in: ids } })
		.select({ adminUserId: 1 })
		.session(within(context) ?? null)
		.lean<{ adminUserId: string }[]>()
		.exec();
	return new Set(rows.map((row) => row.adminUserId));
}

/** The public account, with the staff ID and the names the Users and Roles build added to the record. */
const toRow = (doc: AdminUserDoc, pinConfigured: boolean): AdminUser => ({
	...toAdminUser(doc, pinConfigured),
	staffId: doc.staffId ?? null,
	firstName: doc.firstName ?? null,
	surname: doc.surname ?? null,
});

async function mapAdmin(doc: AdminUserDoc, context?: TransactionContext): Promise<AdminUser> {
	const configured = await pinConfiguredFor([doc._id], context);
	return toRow(doc, configured.has(doc._id));
}

/** Letters, digits and the few marks of an email or a name, taken as typed; anything else is matched as itself. */
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class MongoAdminUserRepository implements AdminUserRepository {
	async findById(id: string): Promise<AdminUser | null> {
		const doc = await AdminUserModel.findById(id).lean<AdminUserDoc>().exec();
		return doc ? mapAdmin(doc) : null;
	}

	async findByEmail(email: string): Promise<AdminUser | null> {
		const doc = await AdminUserModel.findOne({ email }).lean<AdminUserDoc>().exec();
		return doc ? mapAdmin(doc) : null;
	}

	async findByUsername(username: string): Promise<AdminUser | null> {
		const doc = await AdminUserModel.findOne({ username }).lean<AdminUserDoc>().exec();
		return doc ? mapAdmin(doc) : null;
	}

	async list(query: AdminUserListFilter): Promise<Paginated<AdminUser>> {
		const page = query.page;
		const pageSize = query.pageSize;
		const filter: Record<string, unknown> = {};
		if (query.status) filter['status'] = query.status;
		// "Only these people": an empty list lists nobody, it never means "everybody".
		if (query.ids) filter['_id'] = { $in: [...query.ids] };
		const search = query.search?.trim();
		if (search) {
			const words = { $regex: literal(search), $options: 'i' };
			filter['$or'] = [
				{ displayName: words },
				{ firstName: words },
				{ surname: words },
				{ email: words },
				{ staffId: words },
			];
		}
		const [total, docs] = await Promise.all([
			AdminUserModel.countDocuments(filter).exec(),
			AdminUserModel.find(filter)
				// People added in one moment stand by their id, so each is on one page of the list, never two.
				.sort({ createdAt: -1, _id: -1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<AdminUserDoc[]>()
				.exec(),
		]);
		const configured = await pinConfiguredFor(docs.map((doc) => doc._id));
		const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;
		return {
			items: docs.map((doc) => toRow(doc, configured.has(doc._id))),
			meta: {
				page,
				pageSize,
				total,
				totalPages,
				hasNext: page < totalPages,
				hasPrev: page > 1,
			},
		};
	}

	async namesOf(ids: readonly string[], context?: TransactionContext): Promise<Map<string, string>> {
		if (!ids.length) return new Map();
		const docs = await AdminUserModel.find({ _id: { $in: [...ids] } })
			.select({ displayName: 1, email: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<Pick<AdminUserDoc, '_id' | 'displayName' | 'email'>[]>()
			.exec();
		return new Map(docs.map((doc) => [doc._id, doc.displayName?.trim() || doc.email || doc._id]));
	}

	async save(adminUser: AdminUser): Promise<AdminUser> {
		const { id, pinConfigured: _pinConfigured, ...rest } = adminUser;
		const doc = await AdminUserModel.findByIdAndUpdate(
			id,
			{ $set: rest },
			{ upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
		)
			.lean<AdminUserDoc>()
			.exec();
		return mapAdmin(doc as AdminUserDoc);
	}

	/** An insert, never an upsert: an account that already exists is refused by the unique indexes, not overwritten. */
	async create(adminUser: AdminUser, context?: TransactionContext): Promise<AdminUser> {
		const { id, pinConfigured: _pinConfigured, createdAt: _createdAt, ...rest } = adminUser;
		try {
			await AdminUserModel.create([{ _id: id, ...rest }], { session: within(context) });
		} catch (error) {
			if (isDuplicateKey(error)) throw new AccountAlreadyExistsError();
			throw error;
		}
		return { ...adminUser, pinConfigured: false };
	}

	async setProfile(
		id: string,
		fields: { displayName: string; phone?: string | null },
		context?: TransactionContext,
	): Promise<AdminUser | null> {
		const doc = await AdminUserModel.findOneAndUpdate(
			{ _id: id },
			{
				$set: {
					displayName: fields.displayName,
					...(fields.phone !== undefined ? { phone: fields.phone } : {}),
				},
			},
			{ returnDocument: 'after', session: within(context) },
		)
			.lean<AdminUserDoc>()
			.exec();
		return doc ? mapAdmin(doc, context) : null;
	}

	async setName(
		id: string,
		fields: { firstName: string; surname: string; displayName: string },
		context?: TransactionContext,
	): Promise<AdminUser | null> {
		const doc = await AdminUserModel.findOneAndUpdate(
			{ _id: id },
			{ $set: { firstName: fields.firstName, surname: fields.surname, displayName: fields.displayName } },
			{ returnDocument: 'after', session: within(context) },
		)
			.lean<AdminUserDoc>()
			.exec();
		return doc ? mapAdmin(doc, context) : null;
	}

	/** Guarded by "has none yet" in the filter, so an ID is written once and never changed. */
	async setStaffId(id: string, staffId: string, context?: TransactionContext): Promise<boolean> {
		const result = await AdminUserModel.updateOne(
			{ _id: id, $or: [{ staffId: null }, { staffId: { $exists: false } }] },
			{ $set: { staffId } },
			{ session: within(context) },
		).exec();
		return result.modifiedCount === 1;
	}

	async listWithoutStaffId(): Promise<AdminUser[]> {
		const docs = await AdminUserModel.find({ $or: [{ staffId: null }, { staffId: { $exists: false } }] })
			.sort({ createdAt: 1 })
			.lean<AdminUserDoc[]>()
			.exec();
		const configured = await pinConfiguredFor(docs.map((doc) => doc._id));
		return docs.map((doc) => toRow(doc, configured.has(doc._id)));
	}
}

export class MongoStaffIdReservationRepository implements StaffIdReservationRepository {
	/**
	 * One insert keyed by the ID itself. Never inside a transaction and never deleted: a claim that turns out unused
	 * (the invitation then failed) only leaves a number nobody gets, which is what "never reused" asks for anyway.
	 */
	async reserve(input: {
		staffId: string;
		reservedFor: 'invite' | 'account';
		refId: string;
		at: string;
	}): Promise<boolean> {
		try {
			await StaffIdReservationModel.create([
				{
					_id: input.staffId,
					reservedFor: input.reservedFor,
					refId: input.refId,
					reservedAt: new Date(input.at),
				},
			]);
			return true;
		} catch (error) {
			if (isDuplicateKey(error)) return false;
			throw error;
		}
	}

	async signInNameTaken(candidate: string): Promise<boolean> {
		// An email's part before the @, matched from the start of the address in any letter case.
		const localPart = { $regex: `^${literal(candidate)}@`, $options: 'i' };
		const account = await AdminUserModel.exists({
			// `IS_TEXT` lets the addresses be read from their index, and only the matching accounts themselves.
			$or: [{ username: candidate }, { staffId: candidate }, { email: { ...IS_TEXT, ...localPart } }],
		}).exec();
		if (account) return true;
		const invite = await AdminInviteModel.exists({
			acceptedAt: null,
			revokedAt: null,
			emailNormalized: localPart,
		}).exec();
		return invite !== null;
	}
}
