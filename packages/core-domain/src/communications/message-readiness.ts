import type {
	CommunicationSwitch,
	CommunicationUse,
	NotificationChannel,
	NotificationTemplate,
} from '@saha-textile/contracts';

import { communicationCellOn, communicationUseForTemplate } from './communication-rules';

const EMAIL = ['email'] as const;
const EMAIL_AND_SMS = ['email', 'sms'] as const;

/**
 * Every message the shop sends, by the template it sends it with, and the channels it goes on. A message sent on a new
 * channel, or a new message, is added here, so the go-live check asks for its template. A message that has a template
 * and a Communications row but that nothing sends (`order_on_backorder`, `newsletter_issue`) is not here, so its
 * template holds nothing up. WhatsApp is on hold (owner, 19 Nov 2026) and carries none of them.
 */
export const SENT_MESSAGES: Readonly<Record<string, readonly NotificationChannel[]>> = {
	otp_register: EMAIL_AND_SMS,
	otp_login: EMAIL_AND_SMS,
	otp_step_up: EMAIL_AND_SMS,
	otp_change_contact: EMAIL_AND_SMS,
	contact_change_requested: EMAIL_AND_SMS,
	customer_activation: EMAIL_AND_SMS,
	password_reset: EMAIL,
	verify_email: EMAIL,
	admin_invite: EMAIL,
	order_confirmed: EMAIL_AND_SMS,
	order_shipped: EMAIL_AND_SMS,
	order_delivered: EMAIL_AND_SMS,
	order_cancelled: EMAIL_AND_SMS,
	order_refunded_sold_out: EMAIL_AND_SMS,
	refund_processed: EMAIL_AND_SMS,
	payment_not_completed: EMAIL_AND_SMS,
	payment_receipt: EMAIL,
	order_payment_link: EMAIL_AND_SMS,
	tax_invoice: EMAIL,
	payment_reminder: EMAIL,
	product_question_answered: EMAIL,
	back_in_stock: EMAIL,
	gift_card_received: EMAIL_AND_SMS,
	gift_card_to_give: EMAIL,
	gift_card_reminder: EMAIL_AND_SMS,
	sale_announcement: EMAIL_AND_SMS,
	new_launch_announcement: EMAIL_AND_SMS,
	newsletter_confirm: EMAIL,
};

type TemplateIds = Pick<
	NotificationTemplate,
	'channel' | 'emailTemplateId' | 'msg91SmsTemplateId' | 'whatsappTemplateId'
>;

/**
 * The provider's own id of a stored template, on the template's channel; null until it is entered. The email's is the
 * registered email template's (`emailTemplateId`), never worked out from the key, so a template not yet registered is
 * known here instead of being refused by the provider. The SMS's is MSG91's (`msg91SmsTemplateId`), never the DLT id
 * in `dltTemplateId`: MSG91 knows a template by the id it gives when the DLT-approved template is added there.
 */
export function templateProviderId(template: TemplateIds): string | null {
	const ids: Record<NotificationChannel, string | null> = {
		email: template.emailTemplateId,
		sms: template.msg91SmsTemplateId,
		whatsapp: template.whatsappTemplateId,
	};
	return ids[template.channel] || null;
}

/** The messages of one channel that cannot go, each named as Settings › Communications names it. */
export interface MessagesNotReady {
	readonly channel: NotificationChannel;
	/** The message's Communications row, or its template key when it has no row there (gift cards). */
	readonly messages: readonly string[];
}

/**
 * The go-live check on messages: every message that is switched on for a channel and has no approved template, or no
 * provider id, there. Such a message is recorded as failed and never reaches anybody. A message switched off on a
 * channel (Settings › Communications) is not sent there, so it is not asked for.
 */
export function messagesNotReady(input: {
	readonly uses: readonly CommunicationUse[];
	readonly switches: readonly Pick<CommunicationSwitch, 'use' | 'channel' | 'on'>[];
	readonly templates: readonly (TemplateIds & Pick<NotificationTemplate, 'key' | 'status'>)[];
}): MessagesNotReady[] {
	const cell = (use: string, channel: string) => `${use}.${channel}`;
	const uses = new Map(input.uses.map((use) => [use.key, use]));
	const switches = new Map(input.switches.map((row) => [cell(row.use, row.channel), row]));
	const ready = new Set(
		input.templates
			.filter((row) => row.status === 'approved' && templateProviderId(row))
			.map((row) => cell(row.key, row.channel)),
	);
	const missing = new Map<NotificationChannel, Set<string>>();
	for (const [template, channels] of Object.entries(SENT_MESSAGES)) {
		const name = communicationUseForTemplate(template) ?? template;
		const use = uses.get(name);
		for (const channel of channels) {
			if (ready.has(cell(template, channel))) continue;
			if (use && !communicationCellOn(use, channel, switches.get(cell(use.key, channel)))) continue;
			missing.set(channel, (missing.get(channel) ?? new Set()).add(name));
		}
	}
	return [...missing].map(([channel, messages]) => ({ channel, messages: [...messages] }));
}
