import type { PaymentRequestStatus } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { isRequestOpen, nextRequestAsk, requestsBeyondDue } from '../src/orders/payment-policies';

/** A payment link ends with its order (audit R1-04, A-40, A-41). */
describe('the end of a payment request', () => {
	const asks = (id: string, amountINR: number, status: PaymentRequestStatus = 'active') => ({
		id,
		amountINR,
		status,
	});
	const came = (requestId: string | null, amountINR: number) => ({
		amountINR,
		gateway:
			requestId === null ? null : { id: 'ccavenue' as const, requestId, attemptId: 'patt_1', reference: 'r' },
	});

	it('comes for each open request that asks for more than is due, to the paisa', () => {
		const rows = [asks('a', 300.5), asks('b', 300.51), asks('c', 900, 'making'), asks('d', 900, 'paid')];
		expect(requestsBeyondDue(rows, [], 300.5).map((row) => row.id)).toEqual(['b', 'c']);
		// A cancelled order owes nothing: every open one ends.
		expect(requestsBeyondDue(rows, [], 0).map((row) => row.id)).toEqual(['a', 'b', 'c']);
	});

	it('counts what a request has brought in, not other money', () => {
		const paid = [came('a', 100.1), came('a', 0.2), came('b', 50), came(null, 1_000)];
		expect(requestsBeyondDue([asks('a', 500.3)], paid, 400)).toEqual([]);
		expect(requestsBeyondDue([asks('a', 500.31)], paid, 400)).toHaveLength(1);
	});

	it('is not here while it is being made, or open within its days', () => {
		const now = new Date('2026-12-24T06:00:00.000Z');
		const ends = (status: PaymentRequestStatus, expiresAt: string) => isRequestOpen({ status, expiresAt }, now);
		expect(ends('making', '2026-12-23T06:00:00.000Z')).toBe(true);
		expect(ends('active', '2026-12-25T06:00:00.000Z')).toBe(true);
		expect(ends('active', '2026-12-23T06:00:00.000Z')).toBe(false);
		expect(ends('cancelled', '2026-12-25T06:00:00.000Z')).toBe(false);
	});

	it('is asked about every half hour, at a gateway that can’t stop it until just after its last minute', () => {
		const request = { expiresAt: '2026-12-24T07:00:00.000Z' };
		const at = (time: string, stops: boolean) =>
			nextRequestAsk(request, stops, new Date(`2026-12-24T${time}:00.000Z`));
		expect(at('06:00', false)).toBe('2026-12-24T06:30:00.000Z');
		expect(at('06:50', false)).toBe('2026-12-24T07:10:00.000Z');
		expect(at('07:10', false)).toBeNull();
		expect(at('07:10', true)).toBe('2026-12-24T07:40:00.000Z');
	});
});
