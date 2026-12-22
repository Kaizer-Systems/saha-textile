import { randomUUID } from 'node:crypto';

import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	AuditLog,
	NotificationChannelSettings,
	NotificationChannelToggleRequest,
	NotificationProviderStatus,
	NotificationMessageUpsertRequest,
	NotificationTemplate,
	NotificationTemplateUpsertRequest,
	NotificationUsageRow,
} from '@saha-textile/contracts';
import type {
	AuditLogRepository,
	NotificationSettingsRepository,
	NotificationTemplateRepository,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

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

	async toggle(
		actorUserId: string,
		body: NotificationChannelToggleRequest,
		requestId: string | null,
	): Promise<NotificationChannelSettings> {
		await this.ensureDefaultChannelSettings();
		const existing = await this.settings.findSettings(body.channel, body.category);
		if (!existing) {
			throw new NotFoundException('Channel settings missing');
		}
		const updated: NotificationChannelSettings = {
			...existing,
			enabled: body.enabled ?? existing.enabled,
			planLimit: body.planLimit !== undefined ? body.planLimit : existing.planLimit,
			warnThresholdPct: body.warnThresholdPct ?? existing.warnThresholdPct,
			autoDisableAtLimit: body.autoDisableAtLimit ?? existing.autoDisableAtLimit,
			updatedAt: new Date().toISOString(),
		};
		const saved = await this.settings.upsertSettings(updated);
		await this.audit.append(
			this.entry(actorUserId, 'notification.channel.toggle', saved.id, requestId, [
				{ field: 'channel', after: saved.channel },
				{ field: 'category', after: saved.category },
				{ field: 'enabled', before: existing.enabled, after: saved.enabled },
				{ field: 'planLimit', before: existing.planLimit, after: saved.planLimit },
			]),
		);
		return saved;
	}

	listTemplates(): Promise<NotificationTemplate[]> {
		return this.templates.list();
	}

	async upsertTemplate(
		actorUserId: string,
		body: NotificationTemplateUpsertRequest,
		requestId: string | null,
	): Promise<NotificationTemplate> {
		const existing = await this.templates.findByKey(body.key, body.channel);
		const now = new Date().toISOString();
		const template: NotificationTemplate = {
			id: existing?.id ?? `ntpl_${randomUUID()}`,
			key: body.key,
			channel: body.channel,
			category: body.category,
			name: body.name,
			description: body.description ?? existing?.description,
			dltHeaderId: body.dltHeaderId !== undefined ? body.dltHeaderId : (existing?.dltHeaderId ?? null),
			dltTemplateId: body.dltTemplateId !== undefined ? body.dltTemplateId : (existing?.dltTemplateId ?? null),
			msg91SmsTemplateId:
				body.msg91SmsTemplateId !== undefined
					? body.msg91SmsTemplateId
					: (existing?.msg91SmsTemplateId ?? null),
			whatsappTemplateId:
				body.whatsappTemplateId !== undefined
					? body.whatsappTemplateId
					: (existing?.whatsappTemplateId ?? null),
			// Left out = the stored MSG91 email template ID stays.
			emailTemplateId:
				body.emailTemplateId !== undefined ? body.emailTemplateId : (existing?.emailTemplateId ?? null),
			emailSubject: body.emailSubject ?? existing?.emailSubject,
			emailBody: body.emailBody ?? existing?.emailBody,
			status: body.status ?? existing?.status ?? 'draft',
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};
		const saved = await this.templates.upsert(template);
		await this.audit.append(this.templateEntry(actorUserId, existing, saved, requestId));
		return saved;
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
			const now = new Date().toISOString();
			const saved: NotificationTemplate[] = [];
			for (const channel of CHANNELS) {
				const stored = await this.templates.findByKey(body.key, channel);
				const values = boxes[channel](stored);
				if (!stored && !values) continue;
				const row = await this.templates.upsert(
					{
						id: stored?.id ?? `ntpl_${randomUUID()}`,
						key: body.key,
						channel,
						category: body.category,
						name: body.name,
						description: stored?.description,
						dltHeaderId: stored?.dltHeaderId ?? null,
						dltTemplateId: stored?.dltTemplateId ?? null,
						msg91SmsTemplateId: stored?.msg91SmsTemplateId ?? null,
						whatsappTemplateId: stored?.whatsappTemplateId ?? null,
						emailTemplateId: stored?.emailTemplateId ?? null,
						emailSubject: stored?.emailSubject,
						emailBody: stored?.emailBody,
						status: stored?.status ?? 'draft',
						...values,
						createdAt: stored?.createdAt ?? now,
						updatedAt: now,
					},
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
				await this.settings.upsertSettings({
					id: `ncs_${channel}_${category}`,
					channel,
					category,
					enabled: true,
					planLimit: null,
					usedThisPeriod: 0,
					warnThresholdPct: 80,
					autoDisableAtLimit: false,
					periodResetAt: null,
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
