import type {
	AuditLog,
	AuditLogListQuery,
	DeliveryReport,
	DeliveryReportChannel,
	MessageOutboxEntry,
	NotificationCategory,
	NotificationChannel,
	NotificationChannelSettings,
	NotificationTemplate,
} from '@saha-textile/contracts';
import type {
	AuditLogRepository,
	DeliveryRecordOutcome,
	MessageDeliveryRecorder,
	MessageOutboxClaim,
	MessageOutboxFilter,
	MessageOutboxRepository,
	MessageOutcomes,
	NotificationPlanChoices,
	NotificationSettingsRepository,
	NotificationTemplateChanges,
	NotificationTemplateRepository,
	Paginated,
	TransactionContext,
} from '@saha-textile/core-domain';

import {
	AuditLogModel,
	type AuditLogDoc,
	MessageOutboxModel,
	type MessageOutboxDoc,
	NotificationChannelSettingsModel,
	type NotificationChannelSettingsDoc,
	NotificationTemplateModel,
	type NotificationTemplateDoc,
} from '../models/index';
import { insertInGroups } from '../insert-in-groups';
import { sessionFrom } from '../transaction-manager';

const iso = (value: Date): string => new Date(value).toISOString();
const isoOrNull = (value?: Date | null): string | null => (value ? new Date(value).toISOString() : null);

const toAuditLog = (doc: AuditLogDoc): AuditLog =>
	({
		id: doc._id,
		actorUserId: doc.actorUserId ?? null,
		targetUserId: doc.targetUserId ?? null,
		audience: doc.audience,
		action: doc.action,
		entityType: doc.entityType ?? null,
		entityId: doc.entityId ?? null,
		severity: doc.severity,
		retentionTier: doc.retentionTier,
		diffs: doc.diffs ?? [],
		metadata: doc.metadata ?? {},
		requestId: doc.requestId ?? null,
		ipHash: doc.ipHash ?? null,
		userAgentHash: doc.userAgentHash ?? null,
		createdAt: iso(doc.createdAt),
	}) as AuditLog;

export class MongoAuditLogRepository implements AuditLogRepository {
	/**
	 * Appends an audit row, joining the caller's transaction when there is one.
	 *
	 * That is the point of accepting a context: an admin mutation and its audit record
	 * commit together, so a change can never succeed while its evidence silently fails.
	 */
	async append(entry: AuditLog, context?: TransactionContext): Promise<AuditLog> {
		const { id, createdAt, ...rest } = entry;
		await AuditLogModel.create([{ _id: id, ...rest, createdAt: new Date(createdAt) }], {
			session: sessionFrom(context),
		});
		return entry;
	}

	async appendAll(entries: readonly AuditLog[], context: TransactionContext): Promise<void> {
		await insertInGroups(
			AuditLogModel,
			entries,
			({ id, createdAt, ...rest }) => ({ _id: id, ...rest, createdAt: new Date(createdAt) }),
			sessionFrom(context),
		);
	}

	async list(query: AuditLogListQuery): Promise<Paginated<AuditLog>> {
		const filter: Record<string, unknown> = {};
		if (query.actorUserId) filter.actorUserId = query.actorUserId;
		if (query.targetUserId) filter.targetUserId = query.targetUserId;
		if (query.action) filter.action = query.action;
		// Brief 26 AU1: a module is the action's first part (checked as letters by the contract).
		else if (query.module) filter.action = { $regex: `^${query.module}\\.` };
		if (query.entityType) filter.entityType = query.entityType;
		if (query.entityId) filter.entityId = query.entityId;
		if (query.severity) filter.severity = query.severity;
		if (query.audience) filter.audience = query.audience;
		if (query.from || query.to) {
			filter.createdAt = {
				...(query.from ? { $gte: new Date(query.from) } : {}),
				...(query.to ? { $lt: new Date(query.to) } : {}),
			};
		}

		const [docs, total] = await Promise.all([
			AuditLogModel.find(filter)
				// Entries of one moment stand by their id, so none is on two pages of the list and none is on no page.
				.sort({ createdAt: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AuditLogDoc[]>()
				.exec(),
			AuditLogModel.countDocuments(filter).exec(),
		]);

		return { items: docs.map(toAuditLog), total, page: query.page, pageSize: query.pageSize };
	}

	async findById(id: string): Promise<AuditLog | null> {
		const doc = await AuditLogModel.findById(id)
			.session(sessionFrom() ?? null)
			.lean<AuditLogDoc>()
			.exec();
		return doc ? toAuditLog(doc) : null;
	}

	/** Retention job: one tier at a time, because the windows differ (7 years vs 5). */
	async purgeOlderThan(input: { retentionTier: AuditLog['retentionTier']; before: string }): Promise<number> {
		const result = await AuditLogModel.deleteMany({
			retentionTier: input.retentionTier,
			createdAt: { $lt: new Date(input.before) },
		}).exec();
		return result.deletedCount ?? 0;
	}
}

const toSettings = (doc: NotificationChannelSettingsDoc): NotificationChannelSettings =>
	({
		id: doc._id,
		channel: doc.channel,
		category: doc.category,
		enabled: doc.enabled,
		planLimit: doc.planLimit ?? null,
		usedThisPeriod: doc.usedThisPeriod ?? 0,
		warnThresholdPct: doc.warnThresholdPct ?? 80,
		autoDisableAtLimit: doc.autoDisableAtLimit ?? false,
		planPeriod: doc.planPeriod ?? 'month',
		periodResetAt: isoOrNull(doc.periodResetAt),
		stoppedAtLimitAt: isoOrNull(doc.stoppedAtLimitAt),
		updatedAt: doc.updatedAt ? iso(doc.updatedAt) : undefined,
	}) as NotificationChannelSettings;

/** The row's times as the database keeps them; a field left out stays out. */
function withDates<T extends Partial<Pick<NotificationChannelSettings, 'periodResetAt' | 'stoppedAtLimitAt'>>>(row: T) {
	const { periodResetAt, stoppedAtLimitAt, ...rest } = row;
	return {
		...rest,
		...(periodResetAt === undefined ? {} : { periodResetAt: periodResetAt ? new Date(periodResetAt) : null }),
		...(stoppedAtLimitAt === undefined
			? {}
			: { stoppedAtLimitAt: stoppedAtLimitAt ? new Date(stoppedAtLimitAt) : null }),
	};
}

export class MongoNotificationSettingsRepository implements NotificationSettingsRepository {
	async findSettings(
		channel: NotificationChannel,
		category: NotificationCategory,
	): Promise<NotificationChannelSettings | null> {
		const doc = await NotificationChannelSettingsModel.findOne({ channel, category })
			.lean<NotificationChannelSettingsDoc>()
			.exec();
		return doc ? toSettings(doc) : null;
	}

	async listSettings(): Promise<NotificationChannelSettings[]> {
		const docs = await NotificationChannelSettingsModel.find().lean<NotificationChannelSettingsDoc[]>().exec();
		return docs.map(toSettings);
	}

	async upsertSettings(settings: NotificationChannelSettings): Promise<NotificationChannelSettings> {
		const { id, updatedAt: _updatedAt, ...rest } = settings;
		// Unique key is (channel, category), not _id — upserting by a fresh id for an
		// existing pair collides with E11000. Preserve the first _id via $setOnInsert.
		await NotificationChannelSettingsModel.findOneAndUpdate(
			{ channel: settings.channel, category: settings.category },
			{
				$set: withDates(rest),
				$setOnInsert: { _id: id },
			},
			{ upsert: true, setDefaultsOnInsert: true },
		).exec();
		const saved = await this.findSettings(settings.channel, settings.category);
		return saved ?? settings;
	}

	async addMissingSettings(settings: NotificationChannelSettings): Promise<void> {
		const { id, updatedAt: _updatedAt, channel, category, ...rest } = settings;
		// Only an insert writes anything: a row added meanwhile keeps its count and its choices.
		await NotificationChannelSettingsModel.updateOne(
			{ channel, category },
			{ $setOnInsert: { _id: id, ...withDates(rest) } },
			{ upsert: true },
		).exec();
	}

	async saveChoices(
		row: Pick<NotificationChannelSettings, 'channel' | 'category'>,
		choices: Partial<NotificationPlanChoices>,
		context?: TransactionContext,
	): Promise<NotificationChannelSettings | null> {
		const doc = await NotificationChannelSettingsModel.findOneAndUpdate(
			{ channel: row.channel, category: row.category },
			{ $set: withDates(choices) },
			{ returnDocument: 'after', session: sessionFrom(context) },
		)
			.lean<NotificationChannelSettingsDoc>()
			.exec();
		return doc ? toSettings(doc) : null;
	}

	async startPeriod(
		row: Pick<NotificationChannelSettings, 'channel' | 'category' | 'periodResetAt'>,
		nextResetAt: string,
		clear: boolean,
	): Promise<boolean> {
		const result = await NotificationChannelSettingsModel.updateOne(
			{
				channel: row.channel,
				category: row.category,
				periodResetAt: row.periodResetAt ? new Date(row.periodResetAt) : null,
			},
			{ $set: { periodResetAt: new Date(nextResetAt), ...(clear ? { usedThisPeriod: 0 } : {}) } },
		).exec();
		return result.modifiedCount === 1;
	}

	async stopAtLimit(
		row: Pick<NotificationChannelSettings, 'channel' | 'category'>,
		at: string,
		context?: TransactionContext,
	): Promise<boolean> {
		const result = await NotificationChannelSettingsModel.updateOne(
			{
				channel: row.channel,
				category: row.category,
				enabled: true,
				autoDisableAtLimit: true,
				planLimit: { $ne: null },
				$expr: { $gte: ['$usedThisPeriod', '$planLimit'] },
			},
			{ $set: { enabled: false, stoppedAtLimitAt: new Date(at) } },
			{ session: sessionFrom(context) },
		).exec();
		return result.modifiedCount === 1;
	}

	/** Atomic: usage decides whether a plan limit has been hit, so it cannot be raced. */
	async incrementUsage(input: {
		channel: NotificationChannel;
		category: NotificationCategory;
		by: number;
	}): Promise<number> {
		const doc = await NotificationChannelSettingsModel.findOneAndUpdate(
			{ channel: input.channel, category: input.category },
			{ $inc: { usedThisPeriod: input.by } },
			{ returnDocument: 'after' },
		)
			.lean<NotificationChannelSettingsDoc>()
			.exec();
		return doc?.usedThisPeriod ?? 0;
	}

	async reserveUsage(input: {
		channel: NotificationChannel;
		category: NotificationCategory;
		by: number;
	}): Promise<boolean> {
		const { channel, category, by } = input;
		const doc = await NotificationChannelSettingsModel.findOneAndUpdate(
			{
				channel,
				category,
				// Within the plan after this send, or no plan limit: one write, so parallel sends can't both take the last one.
				$or: [{ planLimit: null }, { $expr: { $lte: [{ $add: ['$usedThisPeriod', by] }, '$planLimit'] } }],
			},
			{ $inc: { usedThisPeriod: by } },
			{ returnDocument: 'after' },
		)
			.lean<NotificationChannelSettingsDoc>()
			.exec();
		if (doc) return true;
		return !(await NotificationChannelSettingsModel.exists({ channel, category }).exec());
	}

	async releaseUsage(input: {
		channel: NotificationChannel;
		category: NotificationCategory;
		by: number;
	}): Promise<void> {
		await NotificationChannelSettingsModel.updateOne(
			{ channel: input.channel, category: input.category, usedThisPeriod: { $gte: input.by } },
			{ $inc: { usedThisPeriod: -input.by } },
		).exec();
	}
}

const toTemplate = (doc: NotificationTemplateDoc): NotificationTemplate =>
	({
		id: doc._id,
		key: doc.key,
		channel: doc.channel,
		category: doc.category,
		name: doc.name,
		description: doc.description,
		dltHeaderId: doc.dltHeaderId ?? null,
		dltTemplateId: doc.dltTemplateId ?? null,
		msg91SmsTemplateId: doc.msg91SmsTemplateId ?? null,
		whatsappTemplateId: doc.whatsappTemplateId ?? null,
		emailTemplateId: doc.emailTemplateId ?? null,
		emailSubject: doc.emailSubject,
		emailBody: doc.emailBody,
		status: doc.status,
		createdAt: doc.createdAt ? iso(doc.createdAt) : undefined,
		updatedAt: doc.updatedAt ? iso(doc.updatedAt) : undefined,
	}) as NotificationTemplate;

export class MongoNotificationTemplateRepository implements NotificationTemplateRepository {
	async findByKey(
		key: string,
		channel: NotificationChannel,
		context?: TransactionContext,
	): Promise<NotificationTemplate | null> {
		const doc = await NotificationTemplateModel.findOne({ key, channel })
			.session(sessionFrom(context) ?? null)
			.lean<NotificationTemplateDoc>()
			.exec();
		return doc ? toTemplate(doc) : null;
	}

	async list(): Promise<NotificationTemplate[]> {
		const docs = await NotificationTemplateModel.find()
			.sort({ key: 1, channel: 1 })
			.lean<NotificationTemplateDoc[]>()
			.exec();
		return docs.map(toTemplate);
	}

	async upsert(template: NotificationTemplate, context?: TransactionContext): Promise<NotificationTemplate> {
		const { id, key, channel, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = template;
		return this.saveChanges({ id, key, channel }, rest, context);
	}

	/**
	 * Keyed by message and channel, the unique index (`once-per.ts`), so two saves of a new row racing end with one row:
	 * MongoDB retries an upsert that meets its own duplicate on that key, and a transaction runs again. A new row takes
	 * the id given, and what the changes don't name from the model's defaults.
	 */
	async saveChanges(
		{ id, key, channel }: Pick<NotificationTemplate, 'id' | 'key' | 'channel'>,
		changes: NotificationTemplateChanges,
		context?: TransactionContext,
	): Promise<NotificationTemplate> {
		const doc = await NotificationTemplateModel.findOneAndUpdate(
			{ key, channel },
			{ $set: changes, $setOnInsert: { _id: id } },
			{ upsert: true, setDefaultsOnInsert: true, returnDocument: 'after', session: sessionFrom(context) },
		)
			.lean<NotificationTemplateDoc>()
			.exec();
		return toTemplate(doc as NotificationTemplateDoc);
	}
}

const toOutboxEntry = (doc: MessageOutboxDoc): MessageOutboxEntry =>
	({
		id: doc._id,
		channel: doc.channel,
		category: doc.category,
		templateKey: doc.templateKey,
		destinationHash: doc.destinationHash,
		userId: doc.userId ?? null,
		status: doc.status,
		providerMessageId: doc.providerMessageId ?? null,
		errorMessage: doc.errorMessage ?? null,
		attempts: doc.attempts ?? 0,
		createdAt: iso(doc.createdAt),
		sentAt: isoOrNull(doc.sentAt),
		...(doc.deliveryReportedAt ? { deliveryReportedAt: iso(doc.deliveryReportedAt) } : {}),
	}) as MessageOutboxEntry;

export class MongoMessageOutboxRepository implements MessageOutboxRepository, MessageDeliveryRecorder, MessageOutcomes {
	async append(
		entry: MessageOutboxEntry & { idempotencyKey?: string | null },
		context?: TransactionContext,
	): Promise<MessageOutboxEntry> {
		const { id, createdAt, sentAt, ...rest } = entry;
		await MessageOutboxModel.create(
			[
				{
					_id: id,
					...rest,
					idempotencyKey: entry.idempotencyKey ?? null,
					createdAt: new Date(createdAt),
					sentAt: sentAt ? new Date(sentAt) : null,
				},
			],
			{ session: sessionFrom(context) },
		);
		return entry;
	}

	async claimSend(entry: MessageOutboxEntry, idempotencyKey: string, forMs: number): Promise<MessageOutboxClaim> {
		const { id, createdAt, sentAt: _sentAt, ...rest } = entry;
		try {
			// A fresh id never matches, so this inserts; a second row under the key is refused by its unique index.
			const doc = await MessageOutboxModel.findOneAndUpdate(
				{ _id: id },
				{
					$setOnInsert: {
						...rest,
						status: 'queued',
						idempotencyKey,
						createdAt: new Date(createdAt),
						sentAt: null,
					},
					$currentDate: { claimedAt: true },
				},
				{ upsert: true, returnDocument: 'after', timestamps: false },
			)
				.lean<MessageOutboxDoc>()
				.exec();
			return { claimed: toOutboxEntry(doc as MessageOutboxDoc) };
		} catch (error) {
			if ((error as { code?: number }).code !== 11000) throw error;
		}
		// Under the key already: a failed send is tried again, and a send left `queued` past its time by a copy that
		// stopped is taken over (database clock); anything else is the answer.
		const taken = await MessageOutboxModel.findOneAndUpdate(
			{
				idempotencyKey,
				$or: [
					{ status: 'failed' },
					{ status: 'queued', $expr: { $lt: [{ $add: ['$claimedAt', forMs] }, '$$NOW'] } },
				],
			},
			{
				$set: { status: 'queued', providerMessageId: null, errorMessage: null, sentAt: null },
				$currentDate: { claimedAt: true },
			},
			{ returnDocument: 'after' },
		)
			.lean<MessageOutboxDoc>()
			.exec();
		if (taken) return { claimed: toOutboxEntry(taken) };
		// The insert was refused for this key's row, and outbox rows are never deleted, so it is there.
		const existing = await MessageOutboxModel.findOne({ idempotencyKey }).lean<MessageOutboxDoc>().exec();
		return { existing: toOutboxEntry(existing as MessageOutboxDoc) };
	}

	/**
	 * A previous attempt under the same key, if any.
	 *
	 * This is what makes a retried send safe: the caller returns the recorded result
	 * instead of dispatching a second message — which for an OTP or an order confirmation
	 * is the difference between one message and two.
	 */
	async findByIdempotencyKey(key: string): Promise<MessageOutboxEntry | null> {
		const doc = await MessageOutboxModel.findOne({ idempotencyKey: key }).lean<MessageOutboxDoc>().exec();
		return doc ? toOutboxEntry(doc) : null;
	}

	async statusesOf(idempotencyKeys: readonly string[]): Promise<Record<string, MessageOutboxEntry['status']>> {
		const rows = await MessageOutboxModel.find(
			{ idempotencyKey: { $in: [...idempotencyKeys] } },
			{ idempotencyKey: 1, status: 1 },
		)
			.lean<Pick<MessageOutboxDoc, 'idempotencyKey' | 'status'>[]>()
			.exec();
		return Object.fromEntries(rows.map(({ idempotencyKey, status }) => [idempotencyKey, status]));
	}

	async updateStatus(input: {
		entryId: string;
		status: MessageOutboxEntry['status'];
		providerMessageId?: string | null;
		errorMessage?: string | null;
		sentAt?: string | null;
	}): Promise<void> {
		await MessageOutboxModel.updateOne(
			{ _id: input.entryId },
			{
				$set: {
					status: input.status,
					...(input.providerMessageId !== undefined ? { providerMessageId: input.providerMessageId } : {}),
					...(input.errorMessage !== undefined ? { errorMessage: input.errorMessage } : {}),
					...(input.sentAt !== undefined ? { sentAt: input.sentAt ? new Date(input.sentAt) : null } : {}),
				},
				$inc: { attempts: 1 },
			},
		).exec();
	}

	/**
	 * One conditional write on the row the report names (its channel and the provider's id): `sent` becomes the report's
	 * outcome, and `undelivered` becomes `delivered`. The time is the database's, never the report's. `errorMessage`
	 * holds the provider's reason for an undelivered message and is cleared by a delivery. Nothing else of the row
	 * changes: its send time, provider id and attempts stay as the send left them. A row the write did not change is
	 * `unchanged` when it exists (already reported, or never accepted by the provider) and `unknown` when no message
	 * on the channel has that id.
	 */
	async recordDelivery(report: DeliveryReport & { channel: DeliveryReportChannel }): Promise<DeliveryRecordOutcome> {
		const { channel, providerMessageId, outcome } = report;
		const changed = await MessageOutboxModel.updateOne(
			{
				providerMessageId,
				channel,
				status: { $in: outcome === 'delivered' ? ['sent', 'undelivered'] : ['sent'] },
			},
			{
				$set: { status: outcome, errorMessage: outcome === 'undelivered' ? report.reason : null },
				$currentDate: { deliveryReportedAt: true },
			},
		).exec();
		if (changed.modifiedCount === 1) return 'recorded';
		return (await MessageOutboxModel.exists({ providerMessageId, channel }).exec()) ? 'unchanged' : 'unknown';
	}

	async list(filter: MessageOutboxFilter): Promise<Paginated<MessageOutboxEntry>> {
		const query: Record<string, unknown> = {};
		if (filter.channel) query.channel = filter.channel;
		if (filter.category) query.category = filter.category;
		if (filter.status) query.status = filter.status;
		if (filter.userId) query.userId = filter.userId;
		if (filter.from || filter.to) {
			query.createdAt = {
				...(filter.from ? { $gte: new Date(filter.from) } : {}),
				...(filter.to ? { $lt: new Date(filter.to) } : {}),
			};
		}

		const page = filter.page && filter.page > 0 ? filter.page : 1;
		const pageSize = filter.pageSize && filter.pageSize > 0 ? filter.pageSize : 20;

		const [docs, total] = await Promise.all([
			MessageOutboxModel.find(query)
				.sort({ createdAt: -1, _id: -1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<MessageOutboxDoc[]>()
				.exec(),
			MessageOutboxModel.countDocuments(query).exec(),
		]);

		return { items: docs.map(toOutboxEntry), total, page, pageSize };
	}
}
