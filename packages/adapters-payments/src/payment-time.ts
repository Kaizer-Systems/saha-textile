import { istDay } from '@saha-textile/core-domain';

/**
 * The day in California at a moment, 12 hours 30 minutes behind India (13:30 in winter). PayPal's documents say no zone
 * for `payment_date`, so reading a day that is still today there as "just now" is our own allowance, not PayPal's word:
 * California is where PayPal is, and no zone a payment's day is likely to be written in lies further behind India.
 */
const paypalDay = (at: Date): string =>
	new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(at);

/**
 * A gateway's own day or time of a payment, as the full time our records take (`PaymentRequestAttempt.at`). PayPal's
 * invoice gives a full time with its zone (`payment_date_time`) or only a day (`payment_date`, "2026-12-24"); CCAvenue's
 * records give a time in India without its zone (`order_date_time`, "2015-09-16 15:05:55.573").
 *
 * A day alone is the time it was read while that is still the day, in India or at PayPal (a paid link is noticed within
 * the hour, and after midnight here PayPal still writes the day before), else noon of that day in India, so the day stays
 * the gateway's. What can't be read, or lies ahead of our clock, is the time it was read: the money came, whatever the
 * gateway wrote beside it.
 */
export function paymentTime(written: unknown, readAt: Date): string {
	const text = typeof written === 'string' ? written.trim() : '';
	const [, day, time] =
		/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?))?$/.exec(text) ?? [];
	if (!day || (!time && (day === istDay(readAt) || day === paypalDay(readAt)))) return readAt.toISOString();
	const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(time ?? '');
	const at = Date.parse(`${day}T${time ?? '12:00'}${zoned ? '' : '+05:30'}`);
	return Number.isNaN(at) || at > readAt.getTime() ? readAt.toISOString() : new Date(at).toISOString();
}
