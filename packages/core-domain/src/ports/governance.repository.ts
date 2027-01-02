import type {
	AuditLog,
	AuditLogListQuery,
	ConsentEvent,
	DeliveryReport,
	DeliveryReportChannel,
	MessageOutboxEntry,
	NotificationCategory,
	NotificationChannel,
	NotificationChannelSettings,
	NotificationTemplate,
} from '@saha-textile/contracts';

import type { PageQuery, Paginated } from './pagination';
import type { TransactionContext } from './transaction-manager.port';

/**
 * Audit trail (`auditLogs`).
 *
 * Append-only at the application level — there is no update or delete, because an audit
 * record that can be edited is not evidence. Deletion happens only through the retention
 * job, by tier (financial/security 7 years, catalog/admin 5).
 *
 * `append` takes a transaction context so an admin mutation and its audit row commit
 * together: a change that succeeded without its audit entry would be a silent gap.
 */
export interface AuditLogRepository {
	append(entry: AuditLog, context?: TransactionContext): Promise<AuditLog>;
	/** Several rows of one step, in one go. */
	appendAll(entries: readonly AuditLog[], context: TransactionContext): Promise<void>;
	list(query: AuditLogListQuery): Promise<Paginated<AuditLog>>;
	findById(id: string): Promise<AuditLog | null>;
	/** Retention job: removes rows of one tier older than the cutoff. */
	purgeOlderThan(input: { retentionTier: AuditLog['retentionTier']; before: string }): Promise<number>;
}

/**
 * Consent history (`consentEvents`) — append-only; the latest event per subject is the
 * effective consent. A guest is identified by a hashed guest id, so consent survives
 * login and can be attributed once the guest becomes a user.
 */
export interface ConsentRepository {
	findLatestForUser(userId: string): Promise<ConsentEvent | null>;
	findLatestForGuest(guestIdHash: string): Promise<ConsentEvent | null>;
	append(event: ConsentEvent, context?: TransactionContext): Promise<ConsentEvent>;
	/** Privacy export: the full consent history for one subject. */
	listForUser(userId: string, page: PageQuery): Promise<Paginated<ConsentEvent>>;
}

/** What a person chooses for one channel and category of messages, with the marks those choices set. */
export type NotificationPlanChoices = Pick<
	NotificationChannelSettings,
	| 'enabled'
	| 'planLimit'
	| 'warnThresholdPct'
	| 'autoDisableAtLimit'
	| 'planPeriod'
	| 'periodResetAt'
	| 'stoppedAtLimitAt'
>;

/**
 * Notification configuration and delivery record.
 *
 * Settings live in the DB rather than env because they are admin/RBAC controlled and
 * audited; they contain NO provider secrets (those stay in API env). The outbox is what
 * makes a send idempotent and auditable — `findByIdempotencyKey` lets a retried request
 * return the original result instead of sending twice.
 */
export interface NotificationSettingsRepository {
	findSettings(
		channel: NotificationChannel,
		category: NotificationCategory,
	): Promise<NotificationChannelSettings | null>;
	listSettings(): Promise<NotificationChannelSettings[]>;
	upsertSettings(settings: NotificationChannelSettings): Promise<NotificationChannelSettings>;
	/** Adds a row where its channel and category has none; a stored row, its count included, is left as it is. */
	addMissingSettings(settings: NotificationChannelSettings): Promise<void>;
	/** Writes only what a person chose, never the count a send may be adding to; null when there is no such row. */
	saveChoices(
		row: Pick<NotificationChannelSettings, 'channel' | 'category'>,
		choices: Partial<NotificationPlanChoices>,
		context?: TransactionContext,
	): Promise<NotificationChannelSettings | null>;
	/**
	 * Starts a plan's next period, only while the row still carries the start it was read with: the count goes back to
	 * nothing (`clear`) and the next start is set. False when another copy already did it.
	 */
	startPeriod(
		row: Pick<NotificationChannelSettings, 'channel' | 'category' | 'periodResetAt'>,
		nextResetAt: string,
		clear: boolean,
	): Promise<boolean>;
	/**
	 * Turns a plan off at its limit, only while it is on, set to turn off, and used up as the database holds it now.
	 * False when it is not, or already off.
	 */
	stopAtLimit(
		row: Pick<NotificationChannelSettings, 'channel' | 'category'>,
		at: string,
		context?: TransactionContext,
	): Promise<boolean>;
	/** Atomically adds to the period counter and returns the new usage. */
	incrementUsage(input: {
		channel: NotificationChannel;
		category: NotificationCategory;
		by: number;
	}): Promise<number>;
	/**
	 * Takes `by` sends from the period's plan before sending, so parallel sends on several API copies never pass the
	 * limit: one atomic write adds to the counter only while it stays within `planLimit` (no limit: always). False when
	 * the plan is used up. No settings row: true, with nothing counted, as `incrementUsage` counts nothing there.
	 */
	reserveUsage(input: { channel: NotificationChannel; category: NotificationCategory; by: number }): Promise<boolean>;
	/** Gives back sends taken with `reserveUsage` that were not sent; never below zero (a period reset meanwhile). */
	releaseUsage(input: { channel: NotificationChannel; category: NotificationCategory; by: number }): Promise<void>;
}

/**
 * Message templates (`notificationTemplates`): one row per message and channel (templates brief question f, approved
 * 23 Dec 2026), so a message has at most one SMS row, one email row and one WhatsApp row.
 */
export interface NotificationTemplateRepository {
	/** The message's row on one channel; a send reads the row of the channel it goes by. */
	findByKey(
		key: string,
		channel: NotificationChannel,
		context?: TransactionContext,
	): Promise<NotificationTemplate | null>;
	list(): Promise<NotificationTemplate[]>;
	/**
	 * Writes the row of the template's message and channel (a new row takes the template's id; a stored row keeps its
	 * own), inside the transaction when one is given, and returns the row as stored.
	 */
	upsert(template: NotificationTemplate, context?: TransactionContext): Promise<NotificationTemplate>;
	/**
	 * Writes on the row of a message and channel only what a form changes, so what another person saved on it meanwhile
	 * stays. A message with no row on that channel gets one under `row.id`, as a draft without the IDs not named.
	 * Returns the row as stored.
	 */
	saveChanges(
		row: Pick<NotificationTemplate, 'id' | 'key' | 'channel'>,
		changes: NotificationTemplateChanges,
		context?: TransactionContext,
	): Promise<NotificationTemplate>;
}

/** What a form changes of a message's row: its name and category always, anything else only when it carries it. */
export type NotificationTemplateChanges = Pick<NotificationTemplate, 'category' | 'name'> &
	Partial<Omit<NotificationTemplate, 'id' | 'key' | 'channel' | 'createdAt' | 'updatedAt'>>;

export interface MessageOutboxFilter extends PageQuery {
	channel?: NotificationChannel;
	category?: NotificationCategory;
	status?: MessageOutboxEntry['status'];
	userId?: string;
	from?: string;
	to?: string;
}

/** Who sends under an idempotency key: this caller (`claimed`), or another caller whose row answers (`existing`). */
export type MessageOutboxClaim = { claimed: MessageOutboxEntry } | { existing: MessageOutboxEntry };

export interface MessageOutboxRepository {
	append(entry: MessageOutboxEntry, context?: TransactionContext): Promise<MessageOutboxEntry>;
	/**
	 * Takes the send under `idempotencyKey`, so two API copies sending with one key reach the provider once: the row is
	 * written first, `queued` (being sent), under the key's unique index. A row already under the key is taken over only
	 * when it `failed` (a retry), or when it is still `queued` more than `forMs` after it was claimed, on the database's
	 * clock (a copy that stopped mid-send); the row taken over keeps its id. Otherwise it comes back as `existing`.
	 */
	claimSend(entry: MessageOutboxEntry, idempotencyKey: string, forMs: number): Promise<MessageOutboxClaim>;
	/** Returns a previous attempt for the same idempotency key, if any. */
	findByIdempotencyKey(key: string): Promise<MessageOutboxEntry | null>;
	updateStatus(input: {
		entryId: string;
		status: MessageOutboxEntry['status'];
		providerMessageId?: string | null;
		errorMessage?: string | null;
		sentAt?: string | null;
	}): Promise<void>;
	list(filter: MessageOutboxFilter): Promise<Paginated<MessageOutboxEntry>>;
}

/**
 * Reads what became of messages by the keys they were sent under; a key nothing was sent under is left out. Its own
 * port, apart from `MessageOutboxRepository`, as what sends messages does not have to know of it.
 */
export interface MessageOutcomes {
	statusesOf(idempotencyKeys: readonly string[]): Promise<Record<string, MessageOutboxEntry['status']>>;
}

/** What one delivery report did: changed the message's row, found it already there, or named no message sent. */
export type DeliveryRecordOutcome = 'recorded' | 'unchanged' | 'unknown';

/**
 * Writes a provider's delivery report on the outbox row of the message it names (by channel and the provider's id),
 * in one conditional write, so the same report twice, or two copies with it at once, change the row once. Only a
 * message the provider accepted moves: `sent` becomes `delivered` or `undelivered`, and `undelivered` becomes
 * `delivered` (a later delivery outranks an earlier failure; never the other way), whatever order the reports come
 * in. A `failed`, `queued` or suppressed row never moves, and the send's attempts are not counted again.
 *
 * Its own port, apart from `MessageOutboxRepository`, so that what sends messages does not have to know of reports.
 */
export interface MessageDeliveryRecorder {
	recordDelivery(report: DeliveryReport & { channel: DeliveryReportChannel }): Promise<DeliveryRecordOutcome>;
}
