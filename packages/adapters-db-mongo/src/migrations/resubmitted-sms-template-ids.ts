import { NotificationTemplateModel } from '../models/index';

/** One SMS whose DLT template was rejected and re-submitted with new words: the rejected ID and the new one. */
interface ResubmittedSms {
	key: string;
	rejected: string;
	resubmitted: string;
}

/**
 * The five SMS the DLT portal rejected on 23 Dec 2026 as promotional, re-submitted the same day as Service Implicit with
 * new words (owner's answers of 23 Dec); SmartPing gave each re-submission a new template ID. The variables are the same
 * in number, kind and order, so the senders send what they sent before. Migration 0031 (`REGISTERED_MESSAGES`) writes
 * the new IDs on a new database.
 */
export const RESUBMITTED_SMS: readonly ResubmittedSms[] = [
	// "Saha Textile: {#var#} has bought you a gift card of Rs {#var#}. See your card: {#var#} It is also in your email."
	{ key: 'gift_card_received', rejected: '1777179797662897834', resubmitted: '1777179800789709626' },
	// "Saha Textile: Rs {#var#} of your gift card balance expires on {#var#}. See your balance: {#var#} You added this
	// card to your account."
	{ key: 'gift_card_reminder', rejected: '1777179797677112440', resubmitted: '1777179800802148133' },
	// "Saha Textile: we have replied to the question you sent us. Read our reply here: {#var#} Our reply is also in your
	// email."
	{ key: 'product_question_answered', rejected: '1777179795524258161', resubmitted: '1777179800811003947' },
	// "Saha Textile: the item you asked us to tell you about is available again: {#var#} We will not message you about it
	// again."
	{ key: 'back_in_stock', rejected: '1777179795529958055', resubmitted: '1777179800818703844' },
	// "Saha Textile: please confirm your account on our website using this link: {#var#} The link works for 48 hours. Do
	// not share it."
	{ key: 'customer_activation', rejected: '1777179795499047975', resubmitted: '1777179800828788389' },
];

/**
 * Migration 0041 (23 Dec 2026): each SMS row of the five re-submitted messages that still holds its rejected DLT template
 * ID takes the re-submitted one. Its status and MSG91 SMS template ID are left as they are: the new template is still
 * under DLT review, and nothing can be in MSG91 for a rejected one.
 *
 * Safe to run twice: a row is changed only while it holds its own message's rejected ID, so a second run, a row staff set
 * to another ID in Settings › Notifications, an email row and a missing row are all left alone. The ID is written once
 * and then kept as set on purpose: it names a template registered on the DLT portal, not a copy of another record.
 */
export async function replaceResubmittedSmsTemplateIds(now: () => Date = () => new Date()): Promise<string> {
	const at = now();
	const replaced: string[] = [];
	for (const sms of RESUBMITTED_SMS) {
		const result = await NotificationTemplateModel.collection.updateOne(
			{ key: sms.key, channel: 'sms', dltTemplateId: sms.rejected },
			{ $set: { dltTemplateId: sms.resubmitted, updatedAt: at } },
		);
		if (result.modifiedCount) replaced.push(sms.key);
	}
	return replaced.length
		? `gave ${replaced.join(', ')} the re-submitted DLT template ID`
		: 'no SMS row holds a rejected DLT template ID';
}
