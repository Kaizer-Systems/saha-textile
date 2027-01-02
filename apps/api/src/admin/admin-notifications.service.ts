import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	type AuditLog,
	messageSavedAt,
	type NotificationChannelSettings,
	type NotificationChannelToggleRequest,
	type NotificationProviderStatus,
	type NotificationMessageUpsertRequest,
	type NotificationTemplate,
	type NotificationTemplateUpsertRequest,
	type NotificationUsageRow,
} from '@saha-textile/contracts';
import {
	planPeriodAfter,
	type AuditLogRepository,
	type NotificationPlanChoices,
	type NotificationSettingsRepository,
	type NotificationTemplateRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import {
	AUDIT_LOG_REPOSITORY,
	NOTIFICATION_SETTINGS_REPOSITORY,
	NOTIFICATION_TEMPLATE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

const CHANNELS = ['email', 'sms', 'whatsapp'] as const;
const CATEGORIES = ['transactional', 'marketing'] as const;

/** A box's text, trimmed; an empty box is no ID at all. */
const idOrNull = (value: string | null): string | null => value?.trim() || null;

/** The fields a request carries, the ones left out dropped, so a save writes nothing nobody chose. */
const definedOf = <T extends object>(row: T): Partial<T> =>
	Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as Partial<T>;

type ChannelValues = Partial<
	Pick<
		NotificationTemplate,
		'status' | 'dltHeaderId' | 'dltTemplateId' | 'msg91SmsTemplateId' | 'emailTemplateId' | 'whatsappTemplateId'
	>
>;

/**
 * Admin non-secret notification configuration.
 *
 * Authkey stays in API env (`MSG91_AUTH_KEY`). This service only toggles kill-switches,
 * plan limits, and template / Flow / WhatsApp ids.
 */
@Injectable()
export class AdminNotificationsService {
	constructor(
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(NOTIFICATION_SETTINGS_REPOSITORY)
		private readonly settings: NotificationSettingsRepository,
		@Inject(NOTIFICATION_TEMPLATE_REPOSITORY)
		private readonly templates: NotificationTemplateRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	providerStatus(): NotificationProviderStatus {
		const n = this.config.notifications;
		return {
			provider: n.provider,
			configured: n.provider === 'msg91' && Boolean(n.msg91AuthKey),
			senderIdConfigured: Boolean(n.msg91SenderId),
			// The page shows the automatic sender (codes and account emails); orders, shop and
			// marketing have their own (`MSG91_EMAIL_FROM_*`).
			emailFrom: n.msg91EmailFrom.account,
			emailDomainConfigured: Boolean(n.msg91EmailDomain),
			whatsappNumberConfigured: Boolean(n.msg91WhatsappNumber),
		};
	}

	async listChannels(): Promise<NotificationChannelSettings[]> {
		await this.ensureDefaultChannelSettings();
		return this.settings.listSettings();
	}

	async usage(): Promise<NotificationUsageRow[]> {
		const rows = await this.listChannels();
		return rows.map((row) => {
			const nearLimit =
				row.planLimit !== null &&
				row.planLimit > 0 &&
				(row.usedThisPeriod / row.planLimit) * 100 >= row.warnThresholdPct;
			return {
				channel: row.channel,
				category: row.category,
				enabled: row.enabled,
				planLimit: row.planLimit,
				usedThisPeriod: row.usedThisPeriod,
				warnThresholdPct: row.warnThresholdPct,
				nearLimit,
			};
		});
	}

	/**
	 * What a person changed on one channel and category, and only that: the count a send may be adding to at the same
	 * moment is never written back (NB-15). A new period starts its count's next start from today; turning a channel on
	 * or off takes off the mark its limit left, so a channel a person turned off carries nothing at all, security
	 * messages included (one its limit turned off still carries those). One still used up and set to turn off at its
	 * limit is not turned on: it would be turned off again within the minute.
	 */
	async toggle(
		actorUserId: string,
		body: NotificationChannelToggleRequest,
		requestId: string | null,
		now = new Date(),
	): Promise<NotificationChannelSettings> {
		await this.ensureDefaultChannelSettings();
		const existing = await this.settings.findSettings(body.channel, body.category);
		if (!existing) {
			throw new NotFoundException('Channel settings missing');
		}
		const { channel, category, ...chosen } = body;
		const next = { ...existing, ...definedOf(chosen) };
		const usedUp = next.planLimit !== null && next.usedThisPeriod >= next.planLimit;
		if (body.enabled && !existing.enabled && next.autoDisableAtLimit && usedUp)
			throw new BadRequestException(
				codedRefusal('notification_limit_reached', 'Its limit is used up. Raise the limit first.'),
			);
		const choices: Partial<NotificationPlanChoices> = {
			...definedOf(chosen),
			...(body.enabled === undefined ? {} : { stoppedAtLimitAt: null }),
			...(body.planPeriod && body.planPeriod !== existing.planPeriod
				? { periodResetAt: planPeriodAfter(body.planPeriod, now).toISOString() }
				: {}),
		};
		return this.transactions.withTransaction(async (context) => {
			const saved = await this.settings.saveChoices({ channel, category }, choices, context);
			if (!saved) throw new NotFoundException('Channel settings missing');
			await this.audit.append(
				this.entry(actorUserId, 'notification.channel.toggle', saved.id, requestId, [
					{ field: 'channel', after: saved.channel },
					{ field: 'category', after: saved.category },
					{ field: 'enabled', before: existing.enabled, after: saved.enabled },
					{ field: 'stoppedAtLimitAt', before: existing.stoppedAtLimitAt, after: saved.stoppedAtLimitAt },
					{ field: 'planLimit', before: existing.planLimit, after: saved.planLimit },
					{ field: 'planPeriod', before: existing.planPeriod, after: saved.planPeriod },
					{
						field: 'autoDisableAtLimit',
						before: existing.autoDisableAtLimit,
						after: saved.autoDisableAtLimit,
					},
				]),
				context,
			);
			return saved;
		});
	}

	listTemplates(): Promise<NotificationTemplate[]> {
		return this.templates.list();
	}

	async upsertTemplate(
		actorUserId: string,
		body: NotificationTemplateUpsertRequest,
		requestId: string | null,
	): Promise<NotificationTemplate> {
		const { key, channel, category, name, expectedUpdatedAt, ...chosen } = body;
		return this.transactions.withTransaction(async (context) => {
			// Read in this step, so the edit log says what this save itself replaced.
			const existing = await this.templates.findByKey(key, channel, context);
			refuseOlderCopy(expectedUpdatedAt, existing?.updatedAt ?? null);
			// A field left out = the stored one stays.
			const saved = await this.templates.saveChanges(
				{ id: existing?.id ?? `ntpl_${randomUUID()}`, key, channel },
				{ category, name, ...definedOf(chosen) },
				context,
			);
			await this.audit.append(this.templateEntry(actorUserId, existing, saved, requestId), context);
			return saved;
		});
	}

	/**
	 * The edit form of Settings › Notifications (templates brief question f): one message with its SMS box, its Email
	 * box and the WhatsApp field, saved in one transaction with an audit row per channel row written. The name and
	 * category are copied onto every channel row of the message, in the same transaction, so the rows never disagree. A
	 * box left "Not used" (null) adds nothing and leaves a stored row as it is; a WhatsApp row is added only for an ID.
	 * Returns the message's rows as stored.
	 */
	upsertMessage(
		actorUserId: string,
		body: NotificationMessageUpsertRequest,
		requestId: string | null,
	): Promise<NotificationTemplate[]> {
		const boxes: Record<(typeof CHANNELS)[number], (stored: NotificationTemplate | null) => ChannelValues | null> =
			{
				email: () =>
					body.email && { status: body.email.status, emailTemplateId: idOrNull(body.email.emailTemplateId) },
				sms: () =>
					body.sms && {
						status: body.sms.status,
						dltHeaderId: idOrNull(body.sms.dltHeaderId),
						dltTemplateId: idOrNull(body.sms.dltTemplateId),
						msg91SmsTemplateId: idOrNull(body.sms.msg91SmsTemplateId),
					},
				whatsapp: (stored) => {
					const whatsappTemplateId = idOrNull(body.whatsappTemplateId);
					return stored || whatsappTemplateId ? { whatsappTemplateId } : null;
				},
			};
		return this.transactions.withTransaction(async (context) => {
			const rows = new Map<(typeof CHANNELS)[number], NotificationTemplate | null>();
			for (const channel of CHANNELS)
				rows.set(channel, await this.templates.findByKey(body.key, channel, context));
			refuseOlderCopy(body.expectedUpdatedAt, messageSavedAt([...rows.values()]));
			const saved: NotificationTemplate[] = [];
			for (const [channel, stored] of rows) {
				const values = boxes[channel](stored);
				if (!stored && !values) continue;
				const row = await this.templates.saveChanges(
					{ id: stored?.id ?? `ntpl_${randomUUID()}`, key: body.key, channel },
					{ category: body.category, name: body.name, ...values },
					context,
				);
				await this.audit.append(this.templateEntry(actorUserId, stored, row, requestId), context);
				saved.push(row);
			}
			return saved;
		});
	}

	private templateEntry(
		actorUserId: string,
		before: NotificationTemplate | null,
		after: NotificationTemplate,
		requestId: string | null,
	): AuditLog {
		const field = (name: keyof NotificationTemplate) => ({
			field: name,
			before: before?.[name],
			after: after[name],
		});
		return this.entry(actorUserId, 'notification.template.upsert', after.id, requestId, [
			{ field: 'key', after: after.key },
			{ field: 'channel', after: after.channel },
			field('name'),
			field('status'),
			field('dltTemplateId'),
			field('msg91SmsTemplateId'),
			field('whatsappTemplateId'),
			field('emailTemplateId'),
		]);
	}

	private async ensureDefaultChannelSettings(): Promise<void> {
		const existing = await this.settings.listSettings();
		const have = new Set(existing.map((row) => `${row.channel}:${row.category}`));
		const now = new Date().toISOString();
		for (const channel of CHANNELS) {
			for (const category of CATEGORIES) {
				const key = `${channel}:${category}`;
				if (have.has(key)) continue;
				await this.settings.addMissingSettings({
					id: `ncs_${channel}_${category}`,
					channel,
					category,
					enabled: true,
					planLimit: null,
					usedThisPeriod: 0,
					warnThresholdPct: 80,
					autoDisableAtLimit: false,
					planPeriod: 'month',
					periodResetAt: planPeriodAfter('month', new Date(now)).toISOString(),
					stoppedAtLimitAt: null,
					updatedAt: now,
				});
			}
		}
	}

	private entry(
		actorUserId: string,
		action: string,
		entityId: string,
		requestId: string | null,
		diffs: AuditLog['diffs'],
	): AuditLog {
		return {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'notification',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs,
			metadata: {},
			requestId,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
	}
}
