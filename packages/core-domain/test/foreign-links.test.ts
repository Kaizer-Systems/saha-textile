import { describe, expect, it } from 'vitest';

import { foreignLinkNote, indiaDateTime, requestExpiryHours } from '../src/orders/payment-policies';

/** £ and $ payment links (owner, 1 Dec 2026): one price for 24 hours, the end named in India time (Q1 A). */
describe('pound and dollar links', () => {
	it('ends a set number of hours after it is sent', () => {
		expect(requestExpiryHours(new Date('2026-12-01T11:41:00.000Z'), 24)).toBe('2026-12-02T11:41:00.000Z');
		expect(requestExpiryHours(new Date('2026-12-01T11:41:00.000Z'), 1)).toBe('2026-12-01T12:41:00.000Z');
	});

	it('names the end in India time, on the day India is on', () => {
		expect(indiaDateTime('2026-12-02T11:41:00.000Z')).toBe('2 Dec 2026, 17:11');
		// 20:00 UTC on 31 Dec is 01:30 on 1 Jan in India.
		expect(indiaDateTime('2026-12-31T20:00:00.000Z')).toBe('1 Jan 2027, 01:30');
	});

	it('writes PayPal’s note as the brief does', () => {
		expect(foreignLinkNote('ST-2611-100002', 24, '2026-12-02T11:41:00.000Z')).toBe(
			"Order ST-2611-100002. This request is open for 24 hours, until 2 Dec 2026, 17:11 India time. If it isn't paid by then, it is cancelled; ask us and we'll send a new one straight away.",
		);
	});
});
