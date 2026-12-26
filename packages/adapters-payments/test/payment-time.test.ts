import { PaymentRequestAttempt } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { paymentTime } from '../src/payment-time';

/** Half past midnight on 24 December in India: still 23 December on the UTC clock. */
const READ = new Date('2026-12-23T19:00:00.000Z');

describe('when a gateway says a payment was made', () => {
	it.each([
		['PayPal, a day alone that is today in India', '2026-12-24', READ.toISOString()],
		['PayPal, a day alone that is still today in California', '2026-12-23', READ.toISOString()],
		['PayPal, an earlier day: noon of that day in India', '2026-12-22', '2026-12-22T06:30:00.000Z'],
		['PayPal, its full time in UTC', '2026-12-23T18:45:10Z', '2026-12-23T18:45:10.000Z'],
		['CCAvenue, its time in India', '2015-09-16 15:05:55.573', '2015-09-16T09:35:55.573Z'],
		['CCAvenue, two figures after the second', '2015-03-31 11:20:44.47', '2015-03-31T05:50:44.470Z'],
		['CCAvenue, just after midnight', '2026-12-24 00:10:00', '2026-12-23T18:40:00.000Z'],
		['a full time stays the same moment', '2026-12-20T07:00:00.000Z', '2026-12-20T07:00:00.000Z'],
		['a full time with its zone', '2026-12-20T12:30:00+05:30', '2026-12-20T07:00:00.000Z'],
		['a day ahead of our clock', '2026-12-25', READ.toISOString()],
		['a time ahead of our clock', '2026-12-24 09:00:00', READ.toISOString()],
		['a day that is no day', '2026-13-45', READ.toISOString()],
		['words', 'yesterday', READ.toISOString()],
		['nothing', '', READ.toISOString()],
		['no field', undefined, READ.toISOString()],
	])('%s', (_case, written, at) => {
		expect(paymentTime(written, READ)).toBe(at);
		expect(PaymentRequestAttempt.parse({ at, state: 'captured' }).at).toBe(at);
	});
});
