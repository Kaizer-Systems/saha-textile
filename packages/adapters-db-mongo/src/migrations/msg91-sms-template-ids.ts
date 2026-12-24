import type { NotificationTemplateStatus } from '@saha-textile/contracts';

import { NotificationTemplateModel } from '../models/index';

/** One SMS added to MSG91: the DLT template it carries, the ID MSG91 gave it, and whether MSG91 has matched the two. */
interface Msg91Sms {
	key: string;
	dltTemplateId: string;
	msg91SmsTemplateId: string;
	status: Extract<NotificationTemplateStatus, 'approved' | 'pending_approval'>;
}

const verified = (key: string, dltTemplateId: string, msg91SmsTemplateId: string): Msg91Sms => ({
	key,
	dltTemplateId,
	msg91SmsTemplateId,
	status: 'approved',
});

/** In MSG91, but its check of the DLT details has not passed yet: the ID is kept and the row goes on waiting. */
const beingChecked = (key: string, dltTemplateId: string, msg91SmsTemplateId: string): Msg91Sms => ({
	...verified(key, dltTemplateId, msg91SmsTemplateId),
	status: 'pending_approval',
});

/**
 * The SMS added to MSG91 on 24 Dec 2026 (owner: "add the other 19 templates to msg91 too"), each with the DLT template
 * it was approved under on 23 Dec. MSG91 showed them "Verified by DLT", except the two offers: DLT checks a promotional
 * template only inside its sending hours. The contact change warning was in MSG91 before (migration 0031).
 */
export const SMS_IN_MSG91: readonly Msg91Sms[] = [
	verified('otp_register', '1777179795393787514', '6b2c653416b8c1470601a062'),
	verified('otp_login', '1777179795237915356', '6b2c626a1f4052a4c50b50d4'),
	verified('otp_step_up', '1777179795409258353', '6b2c654371aa0d45ce034f84'),
	verified('otp_change_contact', '1777179795418564462', '6b2c6547f141e69f5e0c96f2'),
	verified('password_reset', '1777179795504971450', '6b2c64e99a22f1c0470c5a93'),
	verified('order_confirmed', '1777179795426183551', '6b2c654bc898684bd20e40d3'),
	verified('payment_not_completed', '1777179795434420476', '6b2c654ede92e18ab305f692'),
	verified('order_on_backorder', '1777179795440885610', '6b2c655fc16979d48b0be2f2'),
	verified('order_refunded_sold_out', '1777179795447158166', '6b2c6563ff67300359064d52'),
	verified('order_shipped', '1777179795511148022', '6b2c6567dac4d7b61c0c7af2'),
	verified('order_shipped_part', '1777179795542599160', '6b2c65dec5461f324b0a2382'),
	verified('order_delivered', '1777179795453083459', '6b2c656b01ebb2f97703e2a2'),
	verified('order_delivered_part', '1777179795472535216', '6b2c65e24dc3286c6d0c1f32'),
	verified('order_cancelled', '1777179795458815627', '6b2c656f393e7ab7a40160a2'),
	verified('refund_processed', '1777179795466039365', '6b2c657363296f0e8c048c52'),
	verified('tax_invoice', '1777179795518633344', '6b2c657a7a3c65ac5109b9e2'),
	verified('order_payment_link', '1777179795535792912', '6b2c65db74c7fca741017483'),
	verified('order_extra_delivery', '1777179795548804129', '6b2c65e63a641114b007d112'),
	beingChecked('sale_announcement', '1777179797473759513', '6b2c65d3d17e9c230d06dba3'),
	beingChecked('new_launch_announcement', '1777179797489181115', '6b2c65d75373cc6151090372'),
];

/**
 * Migration 0087 (24 Dec 2026): each SMS row that carries one of these DLT templates and has no MSG91 SMS template ID
 * gets it, so the message can be sent (`message-templates-per-channel.ts` wrote the rows waiting for it). A row still
 * waiting for approval becomes approved once MSG91 has verified the template; a row staff disabled keeps its status.
 *
 * Safe to run twice: a row is changed only while its MSG91 ID is empty, so a second run, an ID staff entered in Settings ›
 * Notifications, a row given another DLT template, an email row and a missing row are all left alone. The IDs are
 * written once and then kept as set on purpose: they name templates held at MSG91, not copies of another record.
 */
export async function fillMsg91SmsTemplateIds(now: () => Date = () => new Date()): Promise<string> {
	const at = now();
	const filled: string[] = [];
	for (const sms of SMS_IN_MSG91) {
		const empty = {
			key: sms.key,
			channel: 'sms',
			dltTemplateId: sms.dltTemplateId,
			msg91SmsTemplateId: null,
		};
		const id = { msg91SmsTemplateId: sms.msg91SmsTemplateId, updatedAt: at };
		const waiting = await NotificationTemplateModel.collection.updateOne(
			{ ...empty, status: 'pending_approval' },
			{ $set: { ...id, status: sms.status } },
		);
		const others = await NotificationTemplateModel.collection.updateOne(empty, { $set: id });
		if (waiting.modifiedCount + others.modifiedCount) filled.push(sms.key);
	}
	return filled.length
		? `gave ${filled.length} SMS their MSG91 template ID: ${filled.join(', ')}`
		: 'every SMS in MSG91 already has its template ID here';
}
