import { NotificationTemplateModel } from '../models/index';

/**
 * Migration 0033 (consent brief, approved 23 Dec 2026): the email row of `newsletter_confirm`, the "confirm your
 * email" message a guest gets after joining the newsletter. It is a transactional email (no offers, no Unsubscribe), sent
 * from the newsletter sender. Its MSG91 template (`saha_textile_email_newsletter_confirm`) is not registered yet, so the
 * row starts as a draft with no template ID: a send fails as "Provider template id missing" until staff enter the ID in
 * Settings › Notifications once MSG91 has it. Nothing is derived from the key.
 *
 * Safe to run twice: the row is inserted only when the message has no email row, and a row already there keeps
 * everything staff set.
 */
export async function addNewsletterConfirmTemplate(now: () => Date = () => new Date()): Promise<string> {
	const at = now();
	const result = await NotificationTemplateModel.collection.updateOne(
		{ key: 'newsletter_confirm', channel: 'email' },
		{
			$setOnInsert: {
				_id: 'tpl_newsletter_confirm_email' as never,
				category: 'transactional',
				name: 'Newsletter: confirm your email',
				dltHeaderId: null,
				dltTemplateId: null,
				msg91SmsTemplateId: null,
				whatsappTemplateId: null,
				emailTemplateId: null,
				status: 'draft',
				createdAt: at,
				updatedAt: at,
			},
		},
		{ upsert: true },
	);
	return result.upsertedCount
		? 'added the newsletter confirmation email row (draft, no MSG91 template ID yet)'
		: 'the newsletter confirmation email row is already there';
}
