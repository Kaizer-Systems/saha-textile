import { z } from 'zod';

import { filledFrom, Id, IsoDateTime } from './common';
import { NOTIFICATION_PLAN_PERIODS } from './values';

/** Outbound customer-messaging channels (provider = MSG91 primary, adapter-swappable). */
export const NotificationChannel = z.enum(['email', 'sms', 'whatsapp']);
export type NotificationChannel = z.infer<typeof NotificationChannel>;

/**
 * Kill-switch category split (owner lock 2026-07-05): transactional/utility
 * (OTP, order/status, payment, security) vs marketing (consent-gated,
 * independently capped). A disabled (channel × category) short-circuits every
 * outbound call on it across all flows.
 */
export const NotificationCategory = z.enum(['transactional', 'marketing']);
export type NotificationCategory = z.infer<typeof NotificationCategory>;

/** `NOTIFICATION_PLAN_PERIODS`, as the API takes one. */
export const NotificationPlanPeriod = z.enum(NOTIFICATION_PLAN_PERIODS);
export type NotificationPlanPeriod = z.infer<typeof NotificationPlanPeriod>;

/**
 * Per-(channel × category) settings entity (`notificationChannelSettings`).
 * Lives in DB (not env) — admin/RBAC controlled, server-authorized, audited.
 * Contains NO provider secrets (those are API env only).
 */
export const NotificationChannelSettings = z.object({
	id: Id,
	channel: NotificationChannel,
	category: NotificationCategory,
	enabled: z.boolean().default(true),
	/** Purchased plan/wallet limit for the period; null = untracked. */
	planLimit: z.number().int().nonnegative().nullable().default(null),
	usedThisPeriod: z.number().int().nonnegative().default(0),
	/** Warn threshold as a percentage of `planLimit` (spend control). */
	warnThresholdPct: z.number().int().min(1).max(100).default(80),
	/**
	 * What reaching the limit does. Off: messages wait and go again by themselves when the count starts again. On: the
	 * channel and category is turned off, and stays off until a person turns it on.
	 */
	autoDisableAtLimit: z.boolean().default(false),
	planPeriod: NotificationPlanPeriod.default('month'),
	/** When the count starts again next; null until the first round has set it. */
	periodResetAt: IsoDateTime.nullable().default(null),
	/** When the limit turned it off; null once a person turned it on. */
	stoppedAtLimitAt: IsoDateTime.nullable().default(null),
	updatedAt: IsoDateTime.optional(),
});
export type NotificationChannelSettings = z.infer<typeof NotificationChannelSettings>;

/** `PATCH /admin/notifications/channels` — high-privilege RBAC only; every change audited. */
export const NotificationChannelToggleRequest = z.object({
	channel: NotificationChannel,
	category: NotificationCategory,
	enabled: z.boolean().optional(),
	planLimit: z.number().int().nonnegative().nullable().optional(),
	warnThresholdPct: z.number().int().min(1).max(100).optional(),
	autoDisableAtLimit: z.boolean().optional(),
	planPeriod: NotificationPlanPeriod.optional(),
});
export type NotificationChannelToggleRequest = z.infer<typeof NotificationChannelToggleRequest>;

export const NotificationTemplateStatus = z.enum(['draft', 'pending_approval', 'approved', 'disabled']);
export type NotificationTemplateStatus = z.infer<typeof NotificationTemplateStatus>;

/**
 * Message template entity (`notificationTemplates`): one row per message and channel (templates brief question f,
 * approved 23 Dec 2026), so a message can have an SMS row and an email row, each with its own status and template ID.
 * SMS/WhatsApp bodies live with the provider (DLT/WhatsApp approval); we store the approved IDs. Email templates may
 * store localized subject/body here.
 */
export const NotificationTemplate = z.object({
	id: Id,
	/** Stable message key, e.g. `otp_login`, `order_confirmed`; with `channel` it names one row. */
	key: z.string().min(1),
	channel: NotificationChannel,
	category: NotificationCategory,
	name: z.string().min(1),
	description: z.string().optional(),
	/** TRAI DLT header (sender, e.g. `SAHAT`) and the DLT template ID (India SMS), as registered on the DLT portal. */
	dltHeaderId: z.string().nullable().default(null),
	dltTemplateId: z.string().nullable().default(null),
	/**
	 * SMS: the MSG91 SMS template's ID, sent as `template_id`. MSG91 gives it when a DLT-approved template is added
	 * there; null until then, and a send without it fails before reaching MSG91.
	 */
	msg91SmsTemplateId: z.string().nullable().default(null),
	/** Approved WhatsApp template name/id. */
	whatsappTemplateId: z.string().nullable().default(null),
	/**
	 * Email: the MSG91 email template's ID, sent as `template_id` (owner, 22 Dec 2026: `saha_textile_email_<key>`, such as
	 * `saha_textile_email_otp_login`, so an email template's name always says it is an email). Null until the template is
	 * registered; a send never derives it from the key.
	 */
	emailTemplateId: z.string().nullable().default(null),
	/** Email-only: localized subject/body keyed by locale code. */
	emailSubject: z.record(z.string(), z.string()).optional(),
	emailBody: z.record(z.string(), z.string()).optional(),
	status: NotificationTemplateStatus.default('draft'),
	createdAt: IsoDateTime.optional(),
	updatedAt: IsoDateTime.optional(),
});
export type NotificationTemplate = z.infer<typeof NotificationTemplate>;

/**
 * Delivery lifecycle of one outbound message. `sent`: the provider accepted it. `delivered` and `undelivered` come
 * later, from the provider's delivery report: it reached the phone or mailbox, or the carrier or mail server did not
 * take it. `failed`: the provider never accepted it, so a send under the same key tries again; an `undelivered`
 * message was accepted and is never sent again under its key.
 */
export const MessageOutboxStatus = z.enum([
	'queued',
	'sent',
	'delivered',
	'undelivered',
	'failed',
	'suppressed_channel_disabled',
	'suppressed_no_consent',
	'suppressed_plan_limit',
	/** Settings › Communications has this message switched off on this channel. */
	'suppressed_use_disabled',
	/** An SMS to a number of a country on Settings › Countries we don't offer: MSG91 has no route there. */
	'suppressed_country_not_offered',
]);
export type MessageOutboxStatus = z.infer<typeof MessageOutboxStatus>;

/**
 * What became of a message, as the admin says it to the person who caused it. `waiting`: not known yet (another copy is
 * sending it, or it is tried again by itself), so it is never called failed. `failed`: the provider refused it, or took
 * it and could not deliver it. `not_sent`: none went on purpose (switched off, no consent, nothing to say).
 */
export const MessageWent = z.enum(['sent', 'waiting', 'failed', 'not_sent']);
export type MessageWent = z.infer<typeof MessageWent>;

const WENT: Readonly<Partial<Record<MessageOutboxStatus, MessageWent>>> = {
	queued: 'waiting',
	sent: 'sent',
	delivered: 'sent',
	undelivered: 'failed',
	failed: 'failed',
};

/** What a status of the message outbox says to staff: every `suppressed_…` one is a message held back on purpose. */
export const messageWent = (status: MessageOutboxStatus): MessageWent => WENT[status] ?? 'not_sent';

/**
 * Per-message audit/outbox entity (`messageOutbox` / `notificationLog`).
 * Destination is stored as a hash — never a raw phone/email in logs.
 */
export const MessageOutboxEntry = z.object({
	id: Id,
	channel: NotificationChannel,
	category: NotificationCategory,
	templateKey: z.string().min(1),
	destinationHash: z.string().min(1),
	userId: Id.nullable().default(null),
	status: MessageOutboxStatus.default('queued'),
	providerMessageId: z.string().nullable().default(null),
	errorMessage: z.string().nullable().default(null),
	attempts: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	sentAt: IsoDateTime.nullable().default(null),
	/** When the provider's delivery report that set `delivered` or `undelivered` arrived (database clock). */
	deliveryReportedAt: IsoDateTime.nullable().optional(),
});
export type MessageOutboxEntry = z.infer<typeof MessageOutboxEntry>;

/** The channels whose delivery reports the API takes: WhatsApp has no delivery report route. */
export const DeliveryReportChannel = NotificationChannel.extract(['email', 'sms']);
export type DeliveryReportChannel = z.infer<typeof DeliveryReportChannel>;

/** How a message the provider accepted ended: it reached the person, or the carrier or mail server did not take it. */
export const DeliveryOutcome = z.enum(['delivered', 'undelivered']);
export type DeliveryOutcome = z.infer<typeof DeliveryOutcome>;

/**
 * One delivery report in the shop's own words: the message, by the id the provider's send answer gave it, and how it
 * ended. `reason` is the provider's words for an undelivered message, cut to 200 characters. A provider whose report
 * has another shape is read into this one by its adapter.
 */
export const DeliveryReport = z.object({
	providerMessageId: z.string().trim().min(1).max(200),
	outcome: DeliveryOutcome,
	reason: z
		.string()
		.trim()
		.transform((text) => text.slice(0, 200) || null)
		.nullable()
		.default(null),
});
export type DeliveryReport = z.infer<typeof DeliveryReport>;

/** A call in the shop's own shape: one report, or a list of 1 to 100. */
export const DeliveryReportCall = z.union([DeliveryReport, z.array(DeliveryReport).min(1).max(100)]);
export type DeliveryReportCall = z.infer<typeof DeliveryReportCall>;

/**
 * The body `POST /notifications/delivery-reports/:channel` accepts before any provider's format is read: a JSON
 * object, or a list of 1 to 100 objects (a report per message). Which fields they hold is the reader's business.
 */
export const DeliveryReportBody = z.union([
	z.record(z.string(), z.unknown()),
	z.array(z.record(z.string(), z.unknown())).min(1).max(100),
]);
export type DeliveryReportBody = z.infer<typeof DeliveryReportBody>;

/** The route's path: the channel the reports are about. */
export const DeliveryReportPath = z.object({ channel: DeliveryReportChannel });
export type DeliveryReportPath = z.infer<typeof DeliveryReportPath>;

/** The route's answer: how many reports the call held. Whether each named a known message is never said. */
export const DeliveryReportsReceived = z.object({ received: z.number().int().nonnegative() });
export type DeliveryReportsReceived = z.infer<typeof DeliveryReportsReceived>;

/** `GET /admin/notifications/usage` response row — usage vs plan per (channel × category). */
export const NotificationUsageRow = z.object({
	channel: NotificationChannel,
	category: NotificationCategory,
	enabled: z.boolean(),
	planLimit: z.number().int().nonnegative().nullable(),
	usedThisPeriod: z.number().int().nonnegative(),
	warnThresholdPct: z.number().int().min(1).max(100),
	nearLimit: z.boolean(),
});
export type NotificationUsageRow = z.infer<typeof NotificationUsageRow>;

/**
 * `GET /admin/notifications/provider` — non-secret provider status for admin Settings.
 * Authkey never appears here (owner lock: env-only).
 */
export const NotificationProviderStatus = z.object({
	provider: z.enum(['console', 'msg91']),
	/** True when provider is msg91 and `MSG91_AUTH_KEY` is present in API env. */
	configured: z.boolean(),
	senderIdConfigured: z.boolean(),
	emailFrom: z.string(),
	emailDomainConfigured: z.boolean(),
	whatsappNumberConfigured: z.boolean(),
});
export type NotificationProviderStatus = z.infer<typeof NotificationProviderStatus>;

/** `PUT /admin/notifications/templates` — upsert one row (message and channel): metadata / provider ids (no secrets). */
export const NotificationTemplateUpsertRequest = z.object({
	key: z.string().min(1),
	channel: NotificationChannel,
	category: NotificationCategory,
	name: z.string().min(1),
	description: z.string().optional(),
	dltHeaderId: z.string().nullable().optional(),
	/** SMS: the DLT template ID. */
	dltTemplateId: z.string().nullable().optional(),
	/** SMS: the MSG91 SMS template ID. Left out = the stored one stays. */
	msg91SmsTemplateId: z.string().nullable().optional(),
	whatsappTemplateId: z.string().nullable().optional(),
	/** Email: the MSG91 email template ID (`saha_textile_email_<key>`). Left out = the stored one stays. */
	emailTemplateId: z.string().nullable().optional(),
	emailSubject: z.record(z.string(), z.string()).optional(),
	emailBody: z.record(z.string(), z.string()).optional(),
	status: NotificationTemplateStatus.optional(),
	...filledFrom,
});
export type NotificationTemplateUpsertRequest = z.infer<typeof NotificationTemplateUpsertRequest>;

/** The SMS box of `PUT /admin/notifications/messages`. */
export const NotificationMessageSms = z
	.object({
		status: NotificationTemplateStatus,
		dltHeaderId: z.string().trim().max(32).nullable(),
		dltTemplateId: z.string().trim().max(64).nullable(),
		msg91SmsTemplateId: z.string().trim().max(64).nullable(),
	})
	.strict();
export type NotificationMessageSms = z.infer<typeof NotificationMessageSms>;

/** The Email box of `PUT /admin/notifications/messages`. */
export const NotificationMessageEmail = z
	.object({
		status: NotificationTemplateStatus,
		emailTemplateId: z.string().trim().max(128).nullable(),
	})
	.strict();
export type NotificationMessageEmail = z.infer<typeof NotificationMessageEmail>;

/**
 * `PUT /admin/notifications/messages` — the edit form of Settings › Notifications: one message, all its channels,
 * saved in one transaction. Name and category go on every channel row of the message. A box sent as null means
 * "Not used": nothing is added on that channel, and a row it already has stays as it is (a row is never deleted
 * here; set its status to disabled to stop it). WhatsApp is on hold and keeps its one field: it is saved on the
 * message's WhatsApp row, which is added only when an ID is given. Its copy is the message's newest row
 * (`messageSavedAt`), null for a message that has none.
 */
export const NotificationMessageUpsertRequest = z
	.object({
		key: z
			.string()
			.trim()
			.min(1)
			.max(64)
			.regex(/^[a-z][a-z0-9_]*$/),
		name: z.string().trim().min(1).max(120),
		category: NotificationCategory,
		sms: NotificationMessageSms.nullable(),
		email: NotificationMessageEmail.nullable(),
		whatsappTemplateId: z.string().trim().max(128).nullable(),
		...filledFrom,
	})
	.strict();
export type NotificationMessageUpsertRequest = z.infer<typeof NotificationMessageUpsertRequest>;

export const NotificationChannelSettingsListResponse = z.object({
	items: z.array(NotificationChannelSettings),
});
export type NotificationChannelSettingsListResponse = z.infer<typeof NotificationChannelSettingsListResponse>;

export const NotificationTemplateListResponse = z.object({
	items: z.array(NotificationTemplate),
});
export type NotificationTemplateListResponse = z.infer<typeof NotificationTemplateListResponse>;

export const NotificationUsageListResponse = z.object({
	items: z.array(NotificationUsageRow),
});
export type NotificationUsageListResponse = z.infer<typeof NotificationUsageListResponse>;
