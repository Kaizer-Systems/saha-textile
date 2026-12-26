import { CommunicationSwitchModel, NotificationTemplateModel } from '../models/index';
import { PAYMENT_REMINDER_EMAIL_TEMPLATE } from '../seed/notification-templates';

/** The two emails about a tax invoice, by their switch in Settings › Communications, and the name each has there. */
const INVOICE_EMAILS: Readonly<Record<string, string>> = {
	'tax_invoice.email': 'Tax invoice',
	'payment_reminder.email': 'Payment reminder for an invoice on credit',
};

/**
 * Migration 0131 (owner, 25 Dec 2026: "yes" to both emails on from the start): the payment reminder's email row, which
 * 0072 wrote while MSG91 still looked at the template, becomes approved. MSG91 was checked that day: version 1.0 of the
 * payment reminder and version 1.1 of the tax invoice are approved and in use. The tax invoice's email row needs nothing
 * here: 0031 wrote it approved, under the same template name, and a new version keeps the name.
 *
 * No switch is written. `communicationSwitches` holds a row only for a switch a person changed, with who and when, and a
 * missing row reads the starting state in contracts (`COMMUNICATION_USES`), which is on now. So a switch nobody touched
 * is on by itself, and one a person switched off stays off; the answer names it, for a person to switch on.
 *
 * Safe to run twice, and by two runners at once: the row is changed by one guarded write, only while it waits for
 * approval and names our template, so a second run, a row staff disabled or gave another template and a missing row are
 * left alone. The status is then kept as set on purpose: staff change it in Settings › Notifications, and it does not
 * follow MSG91 afterwards.
 */
export async function approveInvoiceEmails(now: () => Date = () => new Date()): Promise<string> {
	const { key, channel, emailTemplateId } = PAYMENT_REMINDER_EMAIL_TEMPLATE;
	const result = await NotificationTemplateModel.collection.updateOne(
		{ key, channel, emailTemplateId, status: 'pending_approval' },
		{ $set: { status: 'approved', updatedAt: now() } },
	);
	const off = await CommunicationSwitchModel.find({ _id: { $in: Object.keys(INVOICE_EMAILS) }, on: false })
		.sort({ _id: -1 })
		.lean<{ _id: string }[]>()
		.exec();
	return [
		result.modifiedCount
			? 'approved the payment reminder email, as it is at MSG91'
			: 'no payment reminder email is waiting for approval here',
		off.length
			? `left as a person switched it off in Settings › Communications: ${off.map((row) => INVOICE_EMAILS[row._id]).join(', ')}`
			: 'Tax invoice and Payment reminder are on by email in Settings › Communications',
	].join('; ');
}
