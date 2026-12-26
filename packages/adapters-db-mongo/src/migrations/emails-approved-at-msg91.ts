import { NotificationTemplateModel } from '../models/index';

/**
 * The email rows still waiting here whose MSG91 template is approved and in use: checked at MSG91 on 24 Dec 2026, when
 * each template's active version was approved and its body was the one we registered. The sale and new collection
 * announcements share one template.
 */
export const EMAILS_APPROVED_AT_MSG91: readonly { key: string; emailTemplateId: string }[] = [
	{ key: 'newsletter_confirm', emailTemplateId: 'saha_textile_email_newsletter_confirm' },
	{ key: 'newsletter_issue', emailTemplateId: 'saha_textile_email_newsletter_issue' },
	{ key: 'sale_announcement', emailTemplateId: 'saha_textile_email_shop_event_announcement' },
	{ key: 'new_launch_announcement', emailTemplateId: 'saha_textile_email_shop_event_announcement' },
];

/**
 * Migration 0094 (24 Dec 2026): the email row of each of these messages becomes approved, so the newsletter and the offer
 * emails may go out: a marketing message is sent only from an approved row. It still goes only to people who said yes.
 *
 * Safe to run twice: a row is changed only while it waits for approval and names our template, so a second run, a row
 * staff disabled or gave another template, an SMS row and a missing row are all left alone. The status is written once and
 * then kept as set on purpose: staff change it in Settings › Notifications, and it does not follow MSG91 afterwards.
 */
export async function approveEmailsMsg91Approved(now: () => Date = () => new Date()): Promise<string> {
	const at = now();
	const approved: string[] = [];
	for (const email of EMAILS_APPROVED_AT_MSG91) {
		const result = await NotificationTemplateModel.collection.updateOne(
			{ ...email, channel: 'email', status: 'pending_approval' },
			{ $set: { status: 'approved', updatedAt: at } },
		);
		if (result.modifiedCount) approved.push(email.key);
	}
	return approved.length
		? `approved ${approved.length} emails MSG91 has approved: ${approved.join(', ')}`
		: 'no email approved at MSG91 is still waiting here';
}
