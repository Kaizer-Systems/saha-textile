import { NotificationTemplateModel } from '../models/index';

/**
 * Migration 0030 (owner, 22 Dec 2026): each email message template names the MSG91 email template it is sent as.
 * Every email row with no ID yet takes `saha_textile_email_<key>`, the name its template is registered under at MSG91 (the owner:
 * "make sure email template names are stored with the word email in their names of template so that there is no
 * confusion while using them"). An ID already set, by staff or by first-run setup, is never changed, so running it
 * again changes nothing; SMS and WhatsApp rows are not touched.
 *
 * The ID is written once and then kept as set on purpose: it names a template registered at MSG91 and is not a copy
 * that follows the key. A template registered under another name later is entered through
 * `PUT /admin/notifications/templates`; a send never works it out from the key.
 */
export async function fillEmailTemplateIds(): Promise<string> {
	const result = await NotificationTemplateModel.updateMany(
		{ channel: 'email', emailTemplateId: null },
		[{ $set: { emailTemplateId: { $concat: ['saha_textile_email_', '$key'] } } }],
		{ updatePipeline: true },
	).exec();
	const n = result.modifiedCount;
	return `named the MSG91 email template of ${n} email template${n === 1 ? '' : 's'}`;
}
