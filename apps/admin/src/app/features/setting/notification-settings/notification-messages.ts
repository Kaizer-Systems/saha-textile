/**
 * The groups Settings › Notifications lists its messages in (templates brief question f, approved 23 Dec 2026).
 * `offers` holds the marketing messages, sent only to customers who agreed.
 */
export type NotificationMessageGroup = 'account' | 'orders' | 'shop' | 'offers';

export const NOTIFICATION_MESSAGE_GROUPS: readonly NotificationMessageGroup[] = ['account', 'orders', 'shop', 'offers'];

/**
 * Every message the shop sends, in the order the screen lists them (the order their templates were registered in).
 * One row of the screen per message; the message's channel rows hold the IDs. A stored key not listed here (added by
 * staff) is listed after these, in `offers` when it is marketing, otherwise in `account`, the group a template that
 * belongs to no approved message sends as.
 */
export const NOTIFICATION_MESSAGES: readonly { key: string; group: NotificationMessageGroup }[] = [
	{ key: 'otp_register', group: 'account' },
	{ key: 'otp_login', group: 'account' },
	{ key: 'otp_step_up', group: 'account' },
	{ key: 'otp_change_contact', group: 'account' },
	{ key: 'contact_change_requested', group: 'account' },
	{ key: 'customer_activation', group: 'account' },
	{ key: 'password_reset', group: 'account' },
	{ key: 'verify_email', group: 'account' },
	{ key: 'admin_invite', group: 'account' },
	{ key: 'order_confirmed', group: 'orders' },
	{ key: 'payment_not_completed', group: 'orders' },
	{ key: 'order_on_backorder', group: 'orders' },
	{ key: 'order_refunded_sold_out', group: 'orders' },
	{ key: 'order_shipped', group: 'orders' },
	{ key: 'order_shipped_part', group: 'orders' },
	{ key: 'order_delivered', group: 'orders' },
	{ key: 'order_delivered_part', group: 'orders' },
	{ key: 'order_cancelled', group: 'orders' },
	{ key: 'refund_processed', group: 'orders' },
	{ key: 'tax_invoice', group: 'orders' },
	{ key: 'payment_reminder', group: 'orders' },
	{ key: 'order_payment_link', group: 'orders' },
	{ key: 'order_extra_delivery', group: 'orders' },
	{ key: 'payment_receipt', group: 'orders' },
	{ key: 'product_question_answered', group: 'shop' },
	{ key: 'back_in_stock', group: 'shop' },
	{ key: 'gift_card_received', group: 'shop' },
	{ key: 'gift_card_to_give', group: 'shop' },
	{ key: 'gift_card_reminder', group: 'shop' },
	{ key: 'sale_announcement', group: 'offers' },
	{ key: 'new_launch_announcement', group: 'offers' },
	{ key: 'newsletter_issue', group: 'offers' },
];
