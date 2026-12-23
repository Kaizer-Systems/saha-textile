import type { NotificationCategory, NotificationTemplateStatus } from '@saha-textile/contracts';

import { NotificationTemplateModel } from '../models/index';

/** One channel of a registered message, as the DLT portal and MSG91 showed it on 23 Dec 2026. */
interface RegisteredSms {
	status: NotificationTemplateStatus;
	dltTemplateId: string;
	msg91SmsTemplateId: string | null;
}

interface RegisteredMessage {
	key: string;
	name: string;
	category: NotificationCategory;
	sms: RegisteredSms | null;
	email: { status: NotificationTemplateStatus; emailTemplateId: string };
}

/** The DLT header every SMS of ours is registered under (owner, 22 Dec 2026). */
const DLT_HEADER = 'SAHAT';

const approved = 'approved' as const;
const waiting = 'pending_approval' as const;

/** An SMS submitted on the DLT portal and not yet in MSG91: it waits, and sends nothing until its MSG91 ID is entered. */
const smsWaiting = (dltTemplateId: string): RegisteredSms => ({
	status: waiting,
	dltTemplateId,
	msg91SmsTemplateId: null,
});
const email = (registered: string, status: NotificationTemplateStatus = approved) => ({
	status,
	emailTemplateId: `saha_textile_email_${registered}`,
});

/**
 * Every message of Settings › Notifications with the templates registered for it on 23 Dec 2026 (templates brief
 * question f): the 28 emails `saha_textile_email_<key>` (26 approved; the newsletter and the shop event email wait for
 * their version 1.1 after a rejection), the sale and the new-collection announcements sharing the shop event email,
 * the two earlier-parcel SMS sharing the shipped and delivered emails, and the SMS submitted on the DLT portal. An SMS
 * is approved here only once it is in MSG91 (mobile_change_alert, the contact change warning); "otp login" is
 * DLT-approved but not yet in MSG91, so it waits like the ones still under DLT review. The five SMS rejected on 23 Dec
 * and re-submitted the same day (gift card received and reminder, question answered, back in stock, account activation)
 * carry their re-submitted IDs; migration 0041 gives those to rows written here with the rejected ones.
 */
export const REGISTERED_MESSAGES: readonly RegisteredMessage[] = [
	{
		key: 'otp_register',
		name: 'Sign-up code',
		category: 'transactional',
		sms: smsWaiting('1777179795393787514'),
		email: email('otp_register'),
	},
	{
		key: 'otp_login',
		name: 'Sign-in code',
		category: 'transactional',
		sms: smsWaiting('1777179795237915356'),
		email: email('otp_login'),
	},
	{
		key: 'otp_step_up',
		name: 'Code to confirm a change',
		category: 'transactional',
		sms: smsWaiting('1777179795409258353'),
		email: email('otp_step_up'),
	},
	{
		key: 'otp_change_contact',
		name: 'Code for a new email or mobile',
		category: 'transactional',
		sms: smsWaiting('1777179795418564462'),
		email: email('otp_change_contact'),
	},
	{
		key: 'contact_change_requested',
		name: 'Contact change warning',
		category: 'transactional',
		sms: { status: approved, dltTemplateId: '1777179604061255868', msg91SmsTemplateId: '6b2a490febc674636b0e7e53' },
		email: email('contact_change_requested'),
	},
	{
		key: 'customer_activation',
		name: 'Account made by staff',
		category: 'transactional',
		sms: smsWaiting('1777179800828788389'),
		email: email('customer_activation'),
	},
	{
		key: 'password_reset',
		name: 'Password reset',
		category: 'transactional',
		sms: smsWaiting('1777179795504971450'),
		email: email('password_reset'),
	},
	{ key: 'verify_email', name: 'Verify email', category: 'transactional', sms: null, email: email('verify_email') },
	{
		key: 'admin_invite',
		name: 'Staff invitation',
		category: 'transactional',
		sms: null,
		email: email('admin_invite'),
	},
	{
		key: 'order_confirmed',
		name: 'Order confirmed',
		category: 'transactional',
		sms: smsWaiting('1777179795426183551'),
		email: email('order_confirmed'),
	},
	{
		key: 'payment_not_completed',
		name: 'Payment not completed',
		category: 'transactional',
		sms: smsWaiting('1777179795434420476'),
		email: email('payment_not_completed'),
	},
	{
		key: 'order_on_backorder',
		name: 'On backorder',
		category: 'transactional',
		sms: smsWaiting('1777179795440885610'),
		email: email('order_on_backorder'),
	},
	{
		key: 'order_refunded_sold_out',
		name: 'Sold out, refunded',
		category: 'transactional',
		sms: smsWaiting('1777179795447158166'),
		email: email('order_refunded_sold_out'),
	},
	{
		key: 'order_shipped',
		name: 'Shipped',
		category: 'transactional',
		sms: smsWaiting('1777179795511148022'),
		email: email('order_shipped'),
	},
	{
		key: 'order_shipped_part',
		name: 'Shipped, earlier parcel',
		category: 'transactional',
		sms: smsWaiting('1777179795542599160'),
		email: email('order_shipped'),
	},
	{
		key: 'order_delivered',
		name: 'Delivered',
		category: 'transactional',
		sms: smsWaiting('1777179795453083459'),
		email: email('order_delivered'),
	},
	{
		key: 'order_delivered_part',
		name: 'Delivered, earlier parcel',
		category: 'transactional',
		sms: smsWaiting('1777179795472535216'),
		email: email('order_delivered'),
	},
	{
		key: 'order_cancelled',
		name: 'Cancelled',
		category: 'transactional',
		sms: smsWaiting('1777179795458815627'),
		email: email('order_cancelled'),
	},
	{
		key: 'refund_processed',
		name: 'Refund processed',
		category: 'transactional',
		sms: smsWaiting('1777179795466039365'),
		email: email('refund_processed'),
	},
	{
		key: 'tax_invoice',
		name: 'Tax invoice',
		category: 'transactional',
		sms: smsWaiting('1777179795518633344'),
		email: email('tax_invoice'),
	},
	{
		key: 'order_payment_link',
		name: 'Payment link',
		category: 'transactional',
		sms: smsWaiting('1777179795535792912'),
		email: email('order_payment_link'),
	},
	{
		key: 'order_extra_delivery',
		name: 'Extra delivery charge',
		category: 'transactional',
		sms: smsWaiting('1777179795548804129'),
		email: email('order_extra_delivery'),
	},
	{
		key: 'payment_receipt',
		name: 'Payment received',
		category: 'transactional',
		sms: null,
		email: email('payment_receipt'),
	},
	{
		key: 'product_question_answered',
		name: 'Question answered',
		category: 'transactional',
		sms: smsWaiting('1777179800811003947'),
		email: email('product_question_answered'),
	},
	{
		key: 'back_in_stock',
		name: 'Back in stock',
		category: 'transactional',
		sms: smsWaiting('1777179800818703844'),
		email: email('back_in_stock'),
	},
	{
		key: 'gift_card_received',
		name: 'Gift card received',
		category: 'transactional',
		sms: smsWaiting('1777179800789709626'),
		email: email('gift_card_received'),
	},
	{
		key: 'gift_card_to_give',
		name: 'Gift card to give',
		category: 'transactional',
		sms: null,
		email: email('gift_card_to_give'),
	},
	{
		key: 'gift_card_reminder',
		name: 'Gift card reminder',
		category: 'transactional',
		sms: smsWaiting('1777179800802148133'),
		email: email('gift_card_reminder'),
	},
	{
		key: 'sale_announcement',
		name: 'Sale announcement',
		category: 'marketing',
		sms: smsWaiting('1777179797473759513'),
		email: email('shop_event_announcement', waiting),
	},
	{
		key: 'new_launch_announcement',
		name: 'New collection',
		category: 'marketing',
		sms: smsWaiting('1777179797489181115'),
		email: email('shop_event_announcement', waiting),
	},
	{
		key: 'newsletter_issue',
		name: 'Newsletter',
		category: 'marketing',
		sms: null,
		email: email('newsletter_issue', waiting),
	},
];

/** The words first-run setup named the question-answered email with before 23 Dec; a row still carrying them takes the new name. */
const OLD_SEED_NAMES: Readonly<Record<string, string>> = { product_question_answered: 'Product question answered' };

/** The key-only unique index this migration replaces. */
const KEY_ONLY_INDEX = 'key_1';

/** A DLT template ID is all digits; anything else typed into the old "MSG91 Flow ID (SMS)" field is MSG91's own ID. */
const DLT_TEMPLATE_ID = /^\d+$/;

/**
 * Migration 0031 (templates brief question f, approved 23 Dec 2026): one message template row per message and
 * channel, so a message can have an SMS row and an email row.
 *
 * 1. The key-only unique index goes and the "once per message and channel" one (`once-per.ts`) comes, whichever the
 *    database-indexes step has not done yet.
 * 2. An SMS row whose "DLT template ID" holds a value that is not all digits got it from the old "MSG91 Flow ID (SMS)"
 *    field: it moves to `msg91SmsTemplateId`, where sends now read it.
 * 3. Each registered message gets the rows it lacks: an email row for every message, an SMS row where a DLT template
 *    exists, with the IDs and statuses of 23 Dec. A row already stored keeps its status and every value set; only an
 *    empty ID is filled, and a name still carrying first-run setup's old words takes the new ones.
 *
 * Safe to run twice: the index is dropped only while it exists and created only while it is missing, a moved value
 * leaves nothing to move, rows are inserted only when their message and channel have none, and only empty fields are
 * filled. The IDs are written once and then kept as set on purpose: they name templates registered on the DLT portal
 * and at MSG91, and are not copies of another record; staff change them in Settings › Notifications.
 */
export async function splitMessageTemplatesByChannel(now: () => Date = () => new Date()): Promise<string> {
	const collection = NotificationTemplateModel.collection;
	const indexes = await collection.indexes().catch((error: unknown) => {
		// A collection never written to has no indexes to read yet (NamespaceNotFound).
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	const dropped = indexes.some((index) => index.name === KEY_ONLY_INDEX);
	if (dropped) await collection.dropIndex(KEY_ONLY_INDEX);
	await collection.createIndex({ key: 1, channel: 1 }, { unique: true, name: 'key_1_channel_1' });

	const at = now();
	const flows = await collection
		.find({ channel: 'sms', msg91SmsTemplateId: null, dltTemplateId: { $type: 'string', $not: DLT_TEMPLATE_ID } })
		.project<{ key: string; dltTemplateId: string }>({ _id: 0, key: 1, dltTemplateId: 1 })
		.toArray();
	for (const row of flows) {
		await collection.updateOne(
			{ key: row.key, channel: 'sms', msg91SmsTemplateId: null, dltTemplateId: row.dltTemplateId },
			{ $set: { msg91SmsTemplateId: row.dltTemplateId, dltTemplateId: null, updatedAt: at } },
		);
	}

	const counts = { email: 0, sms: 0, filled: 0, renamed: 0 };
	for (const message of REGISTERED_MESSAGES) {
		const rows = [
			{
				channel: 'email' as const,
				ids: { emailTemplateId: message.email.emailTemplateId },
				status: message.email.status,
			},
			...(message.sms
				? [
						{
							channel: 'sms' as const,
							ids: {
								dltHeaderId: DLT_HEADER,
								dltTemplateId: message.sms.dltTemplateId,
								msg91SmsTemplateId: message.sms.msg91SmsTemplateId,
							},
							status: message.sms.status,
						},
					]
				: []),
		];
		for (const row of rows) {
			const where = { key: message.key, channel: row.channel };
			const inserted = await collection.updateOne(
				where,
				{
					$setOnInsert: {
						_id: `tpl_${message.key}_${row.channel}` as never,
						category: message.category,
						name: message.name,
						dltHeaderId: null,
						dltTemplateId: null,
						msg91SmsTemplateId: null,
						whatsappTemplateId: null,
						emailTemplateId: null,
						...row.ids,
						status: row.status,
						createdAt: at,
						updatedAt: at,
					},
				},
				{ upsert: true },
			);
			if (inserted.upsertedCount) {
				counts[row.channel] += 1;
				continue;
			}
			for (const [field, value] of Object.entries(row.ids)) {
				if (value === null) continue;
				const filled = await collection.updateOne(
					{ ...where, [field]: null },
					{ $set: { [field]: value, updatedAt: at } },
				);
				counts.filled += filled.modifiedCount;
			}
			const oldName = OLD_SEED_NAMES[message.key];
			if (oldName) {
				const renamed = await collection.updateOne(
					{ ...where, name: oldName },
					{ $set: { name: message.name, updatedAt: at } },
				);
				counts.renamed += renamed.modifiedCount;
			}
		}
	}

	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	return [
		dropped
			? 'replaced the key-only unique index with message and channel'
			: 'index on message and channel in place',
		`added ${plural(counts.email, 'email row')} and ${plural(counts.sms, 'SMS row')}`,
		`filled ${plural(counts.filled, 'empty ID')}`,
		`moved ${plural(flows.length, 'MSG91 SMS template ID')}`,
		`renamed ${plural(counts.renamed, 'row')}`,
	].join('; ');
}
