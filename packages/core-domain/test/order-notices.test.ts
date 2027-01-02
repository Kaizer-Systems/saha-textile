import { describe, expect, it } from 'vitest';

import {
	isIndianMobile,
	type LateNoticeFacts,
	lateNotice,
	nextStatusPlace,
	orderNoticeKey,
	plannedNotices,
	smsDestination,
	statusNoticePlace,
	statusNotices,
} from '../src/orders/order-notices';

describe('order messages (orders brief: status table, od06, od08)', () => {
	it('tells the customer only at the steps the brief names, and nothing when the status stays', () => {
		expect(statusNotices('awaiting_payment', 'placed')).toEqual(['order_confirmed']);
		expect(statusNotices('packed', 'shipped')).toEqual(['order_shipped']);
		expect(statusNotices('shipped', 'delivered')).toEqual(['order_delivered']);
		expect(statusNotices('placed', 'cancelled')).toEqual(['order_cancelled']);
		expect(statusNotices('placed', 'processing')).toEqual([]);
		expect(statusNotices('processing', 'packed')).toEqual([]);
		expect(statusNotices('placed', 'placed')).toEqual([]);
	});

	it('plans email when there is an address and SMS for a mobile in India or abroad (owner, 24 Dec 2026)', () => {
		const both = { email: 'rina@example.com', mobile: '+919830012345' };
		expect(plannedNotices(['order_shipped'], both)).toEqual([
			{ channel: 'email', template: 'order_shipped' },
			{ channel: 'sms', template: 'order_shipped' },
		]);
		expect(plannedNotices(['order_shipped'], { email: 'a@b.co', mobile: '+447946000000' })).toEqual([
			{ channel: 'email', template: 'order_shipped' },
			{ channel: 'sms', template: 'order_shipped' },
		]);
		expect(plannedNotices(['order_shipped'], { email: 'a@b.co', mobile: '+9112345' })).toEqual([
			{ channel: 'email', template: 'order_shipped' },
		]);
		expect(plannedNotices(['order_shipped'], { email: null, mobile: '9830012345' })).toEqual([
			{ channel: 'sms', template: 'order_shipped' },
		]);
		expect(plannedNotices(['order_shipped'], { email: null, mobile: null })).toEqual([]);
		// OD11 Q4: an earlier parcel of a split order sends email only until its own SMS texts are approved.
		expect(plannedNotices(['order_shipped', 'order_cancelled'], both, true)).toEqual([
			{ channel: 'email', template: 'order_shipped' },
			{ channel: 'email', template: 'order_cancelled' },
			{ channel: 'sms', template: 'order_cancelled' },
		]);
	});

	it('sends the receipt by email only, and plans nothing for a template it doesn’t know', () => {
		const both = { email: 'rina@example.com', mobile: '+919830012345' };
		expect(plannedNotices(['payment_receipt'], both)).toEqual([{ channel: 'email', template: 'payment_receipt' }]);
		expect(plannedNotices(['tax_invoice', 'order_payment_link'], both)).toEqual([]);
	});

	it('knows an Indian mobile number in every way staff type it', () => {
		for (const value of ['+919830012345', '+91 98300 12345', '919830012345', '9830012345', '98300-12345']) {
			expect(isIndianMobile(value)).toBe(true);
		}
		for (const value of ['+447946000000', '5830012345', '+91983001234', '', null, undefined]) {
			expect(isIndianMobile(value)).toBe(false);
		}
	});

	it('finds where an SMS goes for a number of any country, and nowhere for one that cannot take it', () => {
		expect(smsDestination('+91 98300-12345')).toBe('+919830012345');
		expect(smsDestination('919830012345')).toBe('+919830012345');
		expect(smsDestination('9830012345')).toBe('+919830012345');
		expect(smsDestination('+44 (20) 7946.0000')).toBe('+442079460000');
		expect(smsDestination('+1 202-555-0143')).toBe('+12025550143');
		expect(smsDestination('+2975601234')).toBe('+2975601234');
		expect(smsDestination('+12345678')).toBe('+12345678');
		expect(smsDestination('+123456789012345')).toBe('+123456789012345');
		for (const value of [
			'+1234567', // 7 digits: too short for any country
			'+1234567890123456', // 16 digits: longer than E.164 allows
			'+0442079460000', // no country code starts with 0
			'447946000000', // a foreign number needs its +
			'+913322223333', // +91 but not a mobile (a Kolkata landline)
			'+91983001234', // +91 with nine digits
			'5830012345',
			'rina@example.com',
			'',
			null,
			undefined,
		]) {
			expect(smsDestination(value)).toBeNull();
		}
	});
});

describe('a message a stopped server left behind', () => {
	const at = '2026-12-31T06:00:00.000Z';
	/** The answer for each of these facts, one letter each: Send, Later, Drop. */
	const answers = (template: string, ...cases: Partial<LateNoticeFacts>[]) =>
		cases.map((facts) => lateNotice(template, { status: 'placed', ...facts })[0]).join('');

	it('is named by the place of the status that tells it, wherever the order has got to', () => {
		const life = ['awaiting_payment', 'placed', 'processing', 'shipped'] as const;
		const statusTimeline = life.map((status) => ({ status, at }));
		expect(statusNoticePlace({ statusTimeline }, 'order_confirmed')).toBe('2');
		expect(statusNoticePlace({ statusTimeline }, 'order_shipped')).toBe('4');
		expect(statusNoticePlace({ statusTimeline }, 'order_cancelled')).toBe('0');
	});

	it('has one key, and its place is known before the order takes the status', () => {
		const statusTimeline = [{ status: 'awaiting_payment' as const, at }];
		const place = nextStatusPlace({ statusTimeline });
		const placed = [...statusTimeline, { status: 'placed' as const, at }];
		expect(place).toBe(statusNoticePlace({ statusTimeline: placed }, 'order_confirmed'));
		expect(orderNoticeKey('ord_1', { channel: 'sms', template: 'order_confirmed', place })).toBe(
			'order:ord_1:order_confirmed:sms:2',
		);
	});

	it('says an order is confirmed or cancelled only while it is', () => {
		const statuses = ['placed', 'shipped', 'open', 'awaiting_payment', 'cancelled'] as const;
		expect(answers('order_confirmed', ...statuses.map((status) => ({ status })))).toBe('ssddd');
		expect(answers('order_cancelled', ...statuses.map((status) => ({ status })))).toBe('dddds');
	});

	it('says a parcel is on its way or has come only while that is so', () => {
		const parcels = ['shipped', 'out_for_delivery', 'delivered', 'returned', null] as const;
		expect(answers('order_shipped', ...parcels.map((parcel) => ({ parcel })), {})).toBe('ssdddd');
		expect(answers('order_delivered', ...parcels.map((parcel) => ({ parcel })))).toBe('ddsdd');
		// With no parcel named, the order itself says so.
		expect(answers('order_delivered', { status: 'delivered' }, { status: 'shipped' })).toBe('sd');
	});

	it('says money has come only while its payment stands', () => {
		expect(answers('payment_receipt', { payment: 'received' }, { payment: 'void' }, { payment: null })).toBe('sdd');
	});

	it.each(['refund_processed', 'order_refunded_sold_out'])(
		'waits with %s until the money has gone back',
		(template) => {
			const refunds = [
				{ status: 'refunded', how: 'gateway' },
				{ status: 'refunded', how: 'wallet' },
				{ status: 'to_send', how: 'gateway' },
				{ status: 'waiting_for_gateway', how: 'gateway' },
				{ status: 'failed', how: 'gateway' },
				{ status: 'refunded', how: 'bank_transfer' },
			] as const;
			expect(answers(template, ...refunds.map((refund) => ({ refund })), { refund: null })).toBe('ssllddd');
		},
	);

	it('says a payment did not go through only while the order waits for one and nobody is paying again', () => {
		const status = 'awaiting_payment' as const;
		expect(answers('payment_not_completed', { status }, { status, paidAgain: true }, {})).toBe('sdd');
	});

	it('knows no other message', () => {
		expect(answers('something_else', {})).toBe('d');
	});
});
