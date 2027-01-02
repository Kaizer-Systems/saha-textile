import type { NotificationMessageUpsertRequest, NotificationPlanPeriod } from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export interface NotificationProviderStatus {
	provider: 'console' | 'msg91';
	configured: boolean;
	senderIdConfigured: boolean;
	emailFrom: string;
	emailDomainConfigured: boolean;
	whatsappNumberConfigured: boolean;
}

export interface NotificationChannelSettings {
	id: string;
	channel: 'email' | 'sms' | 'whatsapp';
	category: 'transactional' | 'marketing';
	enabled: boolean;
	planLimit: number | null;
	usedThisPeriod: number;
	warnThresholdPct: number;
	/** On: reaching the limit turns the channel off until a person turns it on. */
	autoDisableAtLimit: boolean;
	planPeriod: NotificationPlanPeriod;
	/** When the count starts again. */
	periodResetAt: string | null;
	/** When the limit turned it off; null once a person turned it on. */
	stoppedAtLimitAt: string | null;
	updatedAt?: string;
}

export interface NotificationChannelToggleInput {
	channel: 'email' | 'sms' | 'whatsapp';
	category: 'transactional' | 'marketing';
	enabled?: boolean;
	planLimit?: number | null;
	warnThresholdPct?: number;
	autoDisableAtLimit?: boolean;
	planPeriod?: NotificationPlanPeriod;
}

export interface NotificationTemplate {
	id: string;
	key: string;
	channel: 'email' | 'sms' | 'whatsapp';
	category: 'transactional' | 'marketing';
	name: string;
	description?: string;
	dltHeaderId: string | null;
	dltTemplateId: string | null;
	/** SMS: the MSG91 SMS template ID; null until the DLT-approved template is added at MSG91. */
	msg91SmsTemplateId?: string | null;
	whatsappTemplateId: string | null;
	/** The MSG91 email template ID (`saha_textile_email_<key>`); null until registered. */
	emailTemplateId: string | null;
	status: 'draft' | 'pending_approval' | 'approved' | 'disabled';
	updatedAt?: string;
}

/** The edit form of Settings › Notifications: one message, its SMS box, its Email box and the WhatsApp field. */
export type NotificationMessageInput = NotificationMessageUpsertRequest;

export interface NotificationTemplateUpsertInput {
	key: string;
	channel: 'email' | 'sms' | 'whatsapp';
	category: 'transactional' | 'marketing';
	name: string;
	description?: string;
	dltHeaderId?: string | null;
	dltTemplateId?: string | null;
	whatsappTemplateId?: string | null;
	/** Left out = the stored MSG91 email template ID stays. */
	emailTemplateId?: string | null;
	status?: 'draft' | 'pending_approval' | 'approved' | 'disabled';
	/** `updatedAt` of the row as it was read; null for a new one. */
	expectedUpdatedAt: string | null;
}

/**
 * Admin notification Settings gateway (non-secret surfaces only).
 */
export abstract class AdminNotificationsGateway {
	abstract providerStatus(): Observable<NotificationProviderStatus>;
	abstract listChannels(): Observable<{ items: NotificationChannelSettings[] }>;
	abstract toggleChannel(input: NotificationChannelToggleInput): Observable<NotificationChannelSettings>;
	abstract listTemplates(): Observable<{ items: NotificationTemplate[] }>;
	abstract upsertTemplate(input: NotificationTemplateUpsertInput): Observable<NotificationTemplate>;
	/** Saves one message's channel rows together; answers with the message's rows as stored. */
	abstract upsertMessage(input: NotificationMessageInput): Observable<{ items: NotificationTemplate[] }>;
}
