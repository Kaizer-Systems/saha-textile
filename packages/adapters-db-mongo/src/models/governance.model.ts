import {
	AuditAudience,
	AuditRetentionTier,
	AuditSeverity,
	MessageOutboxStatus,
	NotificationCategory,
	NotificationPlanPeriod,
	NotificationChannel,
	NotificationTemplateStatus,
} from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { IS_TEXT } from './is-text';

/**
 * Audit trail (`auditLogs`) — append-only at the application level.
 *
 * There is no update or delete path here: a record that can be edited is not evidence.
 * Removal happens only through the retention job, by tier (financial/security 7 years,
 * catalog/admin 5).
 */
export interface AuditLogDoc {
	_id: string;
	actorUserId: string | null;
	targetUserId: string | null;
	audience: string;
	action: string;
	entityType: string | null;
	entityId: string | null;
	severity: string;
	retentionTier: string;
	diffs: unknown[];
	metadata: Record<string, unknown>;
	requestId: string | null;
	ipHash: string | null;
	userAgentHash: string | null;
	createdAt: Date;
}

const AuditLogSchema = new Schema<AuditLogDoc>(
	{
		_id: { type: String, required: true },
		actorUserId: { type: String, default: null },
		targetUserId: { type: String, default: null },
		audience: { type: String, enum: AuditAudience.options, required: true },
		action: { type: String, required: true },
		entityType: { type: String, default: null },
		entityId: { type: String, default: null },
		severity: { type: String, enum: AuditSeverity.options, default: 'info' },
		retentionTier: { type: String, enum: AuditRetentionTier.options, default: 'catalog_admin' },
		diffs: { type: [Schema.Types.Mixed], default: [] },
		metadata: { type: Schema.Types.Mixed, default: {} },
		requestId: { type: String, default: null },
		ipHash: { type: String, default: null },
		userAgentHash: { type: String, default: null },
	},
	{ collection: 'auditLogs', timestamps: { createdAt: true, updatedAt: false } },
);

/**
 * The whole trail, "what did this admin do", "what happened to this record" and "who did this". Each holds the list's own
 * order to the end, the entry's id for entries of one moment included, so no page of it is sorted in memory.
 */
AuditLogSchema.index({ createdAt: -1, _id: -1 });
AuditLogSchema.index({ actorUserId: 1, createdAt: -1, _id: -1 });
AuditLogSchema.index({ entityType: 1, entityId: 1, createdAt: -1, _id: -1 });
AuditLogSchema.index({ action: 1, createdAt: -1, _id: -1 });
/** Accounts › Keyed late: only the lines of entries keyed late carry what the list shows of them (`metadata.late`). */
AuditLogSchema.index(
	{ 'metadata.lateKind': 1, createdAt: -1, _id: -1 },
	{ partialFilterExpression: { 'metadata.late': { $exists: true } } },
);
/** The retention job sweeps one tier at a time; no TTL, because the window differs by tier. */
AuditLogSchema.index({ retentionTier: 1, createdAt: 1 });

export const AuditLogModel: Model<AuditLogDoc> =
	(models.AuditLog as Model<AuditLogDoc>) ?? model<AuditLogDoc>('AuditLog', AuditLogSchema);

/**
 * Who looked at a line of Accounts › Keyed late, and when (`keyedLateMarks`). `_id` is the audit line's own id, so a line
 * is marked once however often Seen is pressed; the line itself is never touched.
 */
export interface KeyedLateMarkDoc {
	_id: string;
	by: string | null;
	at: string;
}

const KeyedLateMarkSchema = new Schema<KeyedLateMarkDoc>(
	{
		_id: { type: String, required: true },
		by: { type: String, default: null },
		at: { type: String, required: true },
	},
	{ collection: 'keyedLateMarks', timestamps: false, versionKey: false },
);

export const KeyedLateMarkModel: Model<KeyedLateMarkDoc> =
	(models.KeyedLateMark as Model<KeyedLateMarkDoc>) ?? model<KeyedLateMarkDoc>('KeyedLateMark', KeyedLateMarkSchema);

/** Per-(channel × category) kill switch and spend guard (`notificationChannelSettings`). */
export interface NotificationChannelSettingsDoc {
	_id: string;
	channel: string;
	category: string;
	enabled: boolean;
	planLimit: number | null;
	usedThisPeriod: number;
	warnThresholdPct: number;
	autoDisableAtLimit: boolean;
	planPeriod: string;
	periodResetAt: Date | null;
	stoppedAtLimitAt: Date | null;
	updatedAt?: Date;
}

const NotificationChannelSettingsSchema = new Schema<NotificationChannelSettingsDoc>(
	{
		_id: { type: String, required: true },
		channel: { type: String, enum: NotificationChannel.options, required: true },
		category: { type: String, enum: NotificationCategory.options, required: true },
		enabled: { type: Boolean, default: true },
		planLimit: { type: Number, default: null },
		usedThisPeriod: { type: Number, default: 0 },
		warnThresholdPct: { type: Number, default: 80 },
		autoDisableAtLimit: { type: Boolean, default: false },
		planPeriod: { type: String, enum: NotificationPlanPeriod.options, default: 'month' },
		periodResetAt: { type: Date, default: null },
		stoppedAtLimitAt: { type: Date, default: null },
	},
	{ collection: 'notificationChannelSettings', timestamps: { createdAt: false, updatedAt: true } },
);

/** Exactly one settings row per channel × category — the kill switch must be unambiguous. */
NotificationChannelSettingsSchema.index({ channel: 1, category: 1 }, { unique: true });

export const NotificationChannelSettingsModel: Model<NotificationChannelSettingsDoc> =
	(models.NotificationChannelSettings as Model<NotificationChannelSettingsDoc>) ??
	model<NotificationChannelSettingsDoc>('NotificationChannelSettings', NotificationChannelSettingsSchema);

/**
 * Message templates (`notificationTemplates`) — provider ids, never provider secrets. One row per message and channel
 * (templates brief question f, approved 23 Dec 2026).
 */
export interface NotificationTemplateDoc {
	_id: string;
	key: string;
	channel: string;
	category: string;
	name: string;
	description?: string;
	dltHeaderId: string | null;
	dltTemplateId: string | null;
	/** SMS: the MSG91 SMS template ID; null until the DLT-approved template is added at MSG91. */
	msg91SmsTemplateId?: string | null;
	whatsappTemplateId: string | null;
	/** The MSG91 email template ID (`saha_textile_email_<key>`); null until registered. */
	emailTemplateId: string | null;
	emailSubject?: Record<string, string>;
	emailBody?: Record<string, string>;
	status: string;
	createdAt?: Date;
	updatedAt?: Date;
}

const NotificationTemplateSchema = new Schema<NotificationTemplateDoc>(
	{
		_id: { type: String, required: true },
		key: { type: String, required: true },
		channel: { type: String, enum: NotificationChannel.options, required: true },
		category: { type: String, enum: NotificationCategory.options, required: true },
		name: { type: String, required: true },
		description: { type: String },
		dltHeaderId: { type: String, default: null },
		dltTemplateId: { type: String, default: null },
		msg91SmsTemplateId: { type: String, default: null },
		whatsappTemplateId: { type: String, default: null },
		emailTemplateId: { type: String, default: null },
		emailSubject: { type: Schema.Types.Mixed },
		emailBody: { type: Schema.Types.Mixed },
		status: { type: String, enum: NotificationTemplateStatus.options, default: 'draft' },
	},
	{ collection: 'notificationTemplates', timestamps: true },
);

/** Once per message and channel (`once-per.ts`): a message has one SMS row, one email row, one WhatsApp row at most. */
export const MESSAGE_CHANNEL_KEY = { key: 1, channel: 1 } as const;
NotificationTemplateSchema.index(MESSAGE_CHANNEL_KEY, { unique: true });

export const NotificationTemplateModel: Model<NotificationTemplateDoc> =
	(models.NotificationTemplate as Model<NotificationTemplateDoc>) ??
	model<NotificationTemplateDoc>('NotificationTemplate', NotificationTemplateSchema);

/**
 * Per-message delivery record (`messageOutbox`).
 *
 * The destination is stored HASHED — this collection must never become a list of customer
 * phone numbers. `idempotencyKey` is what makes a retried send return the original result
 * instead of dispatching twice.
 */
export interface MessageOutboxDoc {
	_id: string;
	channel: string;
	category: string;
	templateKey: string;
	destinationHash: string;
	userId: string | null;
	status: string;
	providerMessageId: string | null;
	errorMessage: string | null;
	attempts: number;
	idempotencyKey: string | null;
	/** When a send under the idempotency key was claimed, on the database's clock (`claimSend`). */
	claimedAt?: Date;
	createdAt: Date;
	sentAt: Date | null;
	/** When the provider's delivery report that set `delivered` or `undelivered` arrived (database clock). */
	deliveryReportedAt?: Date | null;
}

const MessageOutboxSchema = new Schema<MessageOutboxDoc>(
	{
		_id: { type: String, required: true },
		channel: { type: String, enum: NotificationChannel.options, required: true },
		category: { type: String, enum: NotificationCategory.options, required: true },
		templateKey: { type: String, required: true },
		destinationHash: { type: String, required: true },
		userId: { type: String, default: null },
		status: {
			type: String,
			enum: MessageOutboxStatus.options,
			default: 'queued',
		},
		providerMessageId: { type: String, default: null },
		errorMessage: { type: String, default: null },
		attempts: { type: Number, default: 0 },
		idempotencyKey: { type: String, default: null },
		claimedAt: { type: Date },
		sentAt: { type: Date, default: null },
		deliveryReportedAt: { type: Date, default: null },
	},
	{ collection: 'messageOutbox', timestamps: { createdAt: true, updatedAt: false } },
);

/** Retry safety: one row per idempotency key. Partial, because most sends have none. */
MessageOutboxSchema.index(
	{ idempotencyKey: 1 },
	{ unique: true, partialFilterExpression: { idempotencyKey: IS_TEXT } },
);
/** The message log, whole and by what it is filtered by: its own order to its end, so no page is sorted in memory. */
MessageOutboxSchema.index({ createdAt: -1, _id: -1 });
MessageOutboxSchema.index({ channel: 1, category: 1, createdAt: -1, _id: -1 });
MessageOutboxSchema.index({ userId: 1, createdAt: -1, _id: -1 });
MessageOutboxSchema.index({ status: 1, createdAt: -1, _id: -1 });
/** A delivery report finds its message by the provider's id on its channel (`recordDelivery`). Most rows have none. */
MessageOutboxSchema.index(
	{ providerMessageId: 1, channel: 1 },
	{ partialFilterExpression: { providerMessageId: IS_TEXT } },
);

export const MessageOutboxModel: Model<MessageOutboxDoc> =
	(models.MessageOutbox as Model<MessageOutboxDoc>) ?? model<MessageOutboxDoc>('MessageOutbox', MessageOutboxSchema);
