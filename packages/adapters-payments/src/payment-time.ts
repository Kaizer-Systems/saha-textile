import { istDay } from '@saha-textile/core-domain';

/**
 * A gateway's own day or time of a payment, as the full time our records take (`PaymentRequestAttempt.at`). Neither
 * gateway writes one: PayPal's invoice gives a day alone (`payment_date`, "2026-12-24") and CCAvenue's records give a time
 * in India without its zone (`order_date_time`, "2015-09-16 15:05:55.573").
 *
 * A day alone is the time it was read when that is still the day (a paid link is noticed within the hour), else noon of
 * that day in India, so the day stays the gateway's. What can't be read, or lies ahead of our clock, is the time it was
 * read: the money came, whatever the gateway wrote beside it.
 */
export function paymentTime(written: unknown, readAt: Date): string {
	const text = typeof written === 'string' ? written.trim() : '';
	const [, day, time] =
		/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?))?$/.exec(text) ?? [];
	if (!day || (!time && day === istDay(readAt))) return readAt.toISOString();
	const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(time ?? '');
	const at = Date.parse(`${day}T${time ?? '12:00'}${zoned ? '' : '+05:30'}`);
	return Number.isNaN(at) || at > readAt.getTime() ? readAt.toISOString() : new Date(at).toISOString();
}
