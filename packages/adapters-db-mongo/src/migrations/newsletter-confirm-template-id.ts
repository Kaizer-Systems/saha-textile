import { NotificationTemplateModel } from '../models/index';

/**
 * The MSG91 email template the newsletter's "confirm your email" message is sent as: registered at MSG91 on 23 Dec 2026
 * (template 84542, version 121589), waiting for MSG91's approval since 06:50 IST. First-run setup's row
 * (`seed/notification-templates.ts`) names the same template, so a new database starts where this leaves an old one.
 */
const NEWSLETTER_CONFIRM_EMAIL_TEMPLATE_ID = 'saha_textile_email_newsletter_confirm';

/**
 * Migration 0034 (23 Dec 2026): the newsletter confirmation email row that migration 0033 added as a draft with no MSG91
 * template ID takes the template registered for it, so a guest's confirmation email stops failing as "Provider template id
 * missing". A draft becomes "pending_approval", the status of every template still waiting at MSG91; staff mark it approved
 * in Settings › Notifications once MSG91 approves it. A status staff chose (approved or disabled) is kept.
 *
 * Safe to run twice: only a row whose ID is still empty is changed, so a second run, or a row where staff already entered
 * an ID, changes nothing. The ID is written once and then kept as set on purpose: it names a template registered at MSG91,
 * not a copy of another record, and staff change it in Settings › Notifications.
 */
export async function fillNewsletterConfirmTemplateId(now: () => Date = () => new Date()): Promise<string> {
	const result = await NotificationTemplateModel.collection.updateOne(
		{ key: 'newsletter_confirm', channel: 'email', emailTemplateId: { $in: [null, ''] } },
		[
			{
				$set: {
					emailTemplateId: NEWSLETTER_CONFIRM_EMAIL_TEMPLATE_ID,
					status: { $cond: [{ $eq: ['$status', 'draft'] }, 'pending_approval', '$status'] },
					updatedAt: now(),
				},
			},
		],
	);
	return result.modifiedCount
		? `gave the newsletter confirmation email its MSG91 template ID (${NEWSLETTER_CONFIRM_EMAIL_TEMPLATE_ID})`
		: 'no newsletter confirmation email row without an MSG91 template ID';
}
