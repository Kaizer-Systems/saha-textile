import type { OrderStatus } from '@saha-textile/contracts';

import { STATUS_MESSAGES } from './status-machine';

/**
 * Which customer messages an order change sends, and by which channel (orders brief 2026-11-20:
 * the status table, od06 "Customer told · Email · SMS", od08 the receipt email). Pure: the API
 * sends them after the change is saved, through `NotificationPort`, and Settings › Communications
 * can still switch any of them off per channel. WhatsApp is on hold (owner, 19 Nov), so it is
 * never planned here.
 */
export type OrderNoticeChannel = 'email' | 'sms';

export interface OrderNotice {
	channel: OrderNoticeChannel;
	template: string;
}

/** The customer's contact for order messages: the billing contact, never the India invoice address. */
export interface OrderNoticeContact {
	email: string | null;
	mobile: string | null;
}

/**
 * The channels each message has a template for: the message-templates document (updated 20 Nov)
 * registers an SMS for every order message except the receipt, which is email only (od08: "The
 * customer gets a receipt email").
 */
const CHANNELS: Readonly<Record<string, readonly OrderNoticeChannel[]>> = {
	order_confirmed: ['email', 'sms'],
	order_shipped: ['email', 'sms'],
	order_delivered: ['email', 'sms'],
	order_cancelled: ['email', 'sms'],
	order_refunded_sold_out: ['email', 'sms'],
	refund_processed: ['email', 'sms'],
	payment_not_completed: ['email', 'sms'],
	payment_receipt: ['email'],
};

/**
 * OD11 Q4 (brief approved 28 Nov): an earlier parcel of a split order has SMS texts of its own ("2 of 5 items in your
 * order … have been shipped / delivered"), two new DLT templates. Until DLT and MSG91 approve them, those parcels send
 * email only; the last parcel, and an order in one parcel, keep the approved texts.
 */
export const PARCEL_SMS_AWAITING_DLT: ReadonlySet<string> = new Set(['order_shipped', 'order_delivered']);

/** An Indian mobile number: +91 and ten digits starting 6–9, also typed without +91 or with spaces and dashes. */
export function isIndianMobile(value: string | null | undefined): boolean {
	const digits = (value ?? '').replace(/[\s-]/g, '');
	return /^(\+?91)?[6-9]\d{9}$/.test(digits);
}

/**
 * Where an SMS to this number goes, as `+` and digits, or null when it cannot take one. Country-blind (owner, 24 Dec
 * 2026: SMS go "to every number MSG91 allows"; Indian numbers through DLT, others through MSG91's international route):
 * `+` and 8–15 digits of any country, with an Indian number still held to +91 and ten digits starting 6–9, and a bare
 * Indian mobile (ten digits starting 6–9, or 91 and those ten) read as +91 as before. Spaces, dashes, dots and brackets
 * are ignored. Each country's own number lengths are checked where the number is typed (the address book, the gift card
 * form), with the geo data core does not hold.
 */
export function smsDestination(value: string | null | undefined): string | null {
	const typed = (value ?? '').replace(/[\s\-().]/g, '');
	if (/^(91)?[6-9]\d{9}$/.test(typed)) return `+91${typed.slice(-10)}`;
	if (!/^\+[1-9]\d{7,14}$/.test(typed)) return null;
	return !typed.startsWith('+91') || /^\+91[6-9]\d{9}$/.test(typed) ? typed : null;
}

/** The messages a move between two statuses tells the customer; nothing when the status stays. */
export function statusNotices(from: OrderStatus, to: OrderStatus): string[] {
	return from === to ? [] : [...STATUS_MESSAGES[to]];
}

/**
 * The messages that will actually be tried for these templates: email when the customer has an
 * email address, SMS when the billing mobile can take one, in India or abroad (`smsDestination`). The order history lists
 * exactly these, so it never claims a message that had nowhere to go. `earlierParcel`: a parcel of a split order
 * before the last (OD11 Q4).
 */
export function plannedNotices(
	templates: readonly string[],
	contact: OrderNoticeContact,
	earlierParcel = false,
): OrderNotice[] {
	return templates.flatMap((template) =>
		(CHANNELS[template] ?? []).flatMap((channel): OrderNotice[] => {
			if (channel === 'email') return contact.email ? [{ channel, template }] : [];
			if (earlierParcel && PARCEL_SMS_AWAITING_DLT.has(template)) return [];
			return smsDestination(contact.mobile) ? [{ channel, template }] : [];
		}),
	);
}
