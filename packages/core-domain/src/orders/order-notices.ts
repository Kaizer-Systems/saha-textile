import type { Order, OrderPayment, OrderStatus, RefundVoucher, ShipmentStatus } from '@saha-textile/contracts';

import { parcelOnTheWay } from './shipments';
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

/** A message in the order's history: `place` is the last part of its key, by which the page finds what became of it. */
export interface PlacedOrderNotice extends OrderNotice {
	place: string;
}

/** The key an order's message is sent under, the same from every server copy. */
export const orderNoticeKey = (orderId: string, { template, channel, place }: PlacedOrderNotice): string =>
	`order:${orderId}:${template}:${channel}:${place}`;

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

/**
 * Where a status message stands in the order's life: the place of the status that tells it, counted from 1. It is the
 * last part of the message's key, so every server copy names one message alike however far the order has moved since.
 */
export function statusNoticePlace(order: Pick<Order, 'statusTimeline'>, template: string): string {
	return String(order.statusTimeline.findLastIndex(({ status }) => STATUS_MESSAGES[status].includes(template)) + 1);
}

/** The place (`statusNoticePlace`) of the messages of the status this order is about to take. */
export const nextStatusPlace = (order: Pick<Order, 'statusTimeline'>): string =>
	String(order.statusTimeline.length + 1);

/** What a message about an order is judged by when it is sent late: the order now, and what the message names. */
export interface LateNoticeFacts {
	status: OrderStatus;
	/** The parcel it names, null once it is gone; left out when it speaks for the whole order. */
	parcel?: ShipmentStatus | null;
	payment?: OrderPayment['state'] | null;
	refund?: Pick<RefundVoucher, 'status' | 'how'> | null;
	/** The shopper has started another payment since the one that failed. */
	paidAgain?: boolean;
}

/**
 * Whether a message a stopped server left behind still tells the truth: `send` it, look again `later`, or `drop` it.
 *
 * - Order confirmed: not once the order is cancelled, or back to waiting for its money.
 * - Shipped: while the parcel is on its way. Delivered: while it stands as delivered (a wrong mark may be set back).
 * - Cancelled: while the order is.
 * - Payment received: while the payment stands (a cheque may bounce).
 * - Refund: once the gateway or the wallet has given the money back. One without an answer waits for it; one that was
 *   refused, or paid by hand instead, is told in another way.
 * - Payment not completed: while the order still waits for its money and nobody is paying it again.
 */
export function lateNotice(template: string, facts: LateNoticeFacts): 'send' | 'later' | 'drop' {
	const { status, parcel, payment, refund, paidAgain } = facts;
	const when = (holds: boolean) => (holds ? 'send' : 'drop');
	switch (template) {
		case 'order_confirmed':
			return when(status !== 'open' && status !== 'awaiting_payment' && status !== 'cancelled');
		case 'order_shipped':
			return when(!!parcel && parcelOnTheWay(parcel));
		case 'order_delivered':
			return when((parcel === undefined ? status : parcel) === 'delivered');
		case 'order_cancelled':
			return when(status === 'cancelled');
		case 'payment_receipt':
			return when(payment === 'received');
		case 'order_refunded_sold_out':
		case 'refund_processed':
			if (refund?.status === 'to_send' || refund?.status === 'waiting_for_gateway') return 'later';
			return when(refund?.status === 'refunded' && refund.how !== 'bank_transfer');
		case 'payment_not_completed':
			return when(status === 'awaiting_payment' && !paidAgain);
		default:
			return 'drop';
	}
}
