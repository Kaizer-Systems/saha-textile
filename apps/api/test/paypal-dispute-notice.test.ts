import { describe, expect, it } from 'vitest';

import { isDisputeEvent, paypalDisputeNotice } from '../src/disputes/paypal-dispute-notice';

/** What PayPal's dispute and reversal notices say (30 Nov 2026). */
const NOW = new Date('2026-11-30T10:00:00.000Z');

describe('PayPal dispute notices', () => {
	it('knows the dispute and reversal events, and no others', () => {
		expect(
			['CUSTOMER.DISPUTE.CREATED', 'CUSTOMER.DISPUTE.RESOLVED', 'PAYMENT.CAPTURE.REVERSED'].map(isDisputeEvent),
		).toEqual([true, true, true]);
		expect(isDisputeEvent('PAYMENT.CAPTURE.COMPLETED')).toBe(false);
	});

	it('reads a dispute: its case, the capture it is about, the amount, and a chargeback stage', () => {
		const event = {
			event_type: 'CUSTOMER.DISPUTE.CREATED',
			resource: {
				dispute_id: 'PP-D-1',
				reason: 'UNAUTHORISED',
				create_time: '2026-11-29T08:00:00.000Z',
				dispute_life_cycle_stage: 'CHARGEBACK',
				dispute_amount: { currency_code: 'USD', value: '120.50' },
				disputed_transactions: [{ seller_transaction_id: 'CAP-9' }],
			},
		};
		expect(paypalDisputeNotice(event, NOW)).toEqual({
			gateway: 'paypal',
			caseId: 'PP-D-1',
			paymentReference: 'CAP-9',
			amount: 120.5,
			currency: 'USD',
			reason: 'UNAUTHORISED',
			kind: 'chargeback',
			source: 'webhook',
			openedOn: '2026-11-29',
		});
		const inquiry = {
			...event,
			resource: {
				...event.resource,
				dispute_life_cycle_stage: 'INQUIRY',
				reason: undefined,
				create_time: undefined,
			},
		};
		expect(paypalDisputeNotice(inquiry, NOW)).toMatchObject({
			kind: 'dispute',
			reason: '',
			openedOn: '2026-11-30',
		});
	});

	it('reads a capture reversal (a bank chargeback) through its link up to the capture', () => {
		const reversal = {
			event_type: 'PAYMENT.CAPTURE.REVERSED',
			resource: {
				id: 'REV-1',
				amount: { currency_code: 'GBP', value: '100.00' },
				links: [
					{ rel: 'self', href: 'https://api.paypal.com/v2/payments/refunds/REV-1' },
					{ rel: 'up', href: 'https://api.paypal.com/v2/payments/captures/CAP-1' },
				],
			},
		};
		expect(paypalDisputeNotice(reversal, NOW)).toMatchObject({
			caseId: 'REV-1',
			paymentReference: 'CAP-1',
			kind: 'chargeback',
			reason: 'CHARGEBACK',
		});
	});

	it('gives nothing when a notice lacks its case, capture, currency or a real amount', () => {
		const base = {
			event_type: 'CUSTOMER.DISPUTE.CREATED',
			resource: {
				dispute_id: 'PP-D-1',
				dispute_amount: { currency_code: 'USD', value: '10' },
				disputed_transactions: [{ seller_transaction_id: 'CAP-9' }],
			},
		};
		for (const resource of [
			{ ...base.resource, dispute_id: undefined },
			{ ...base.resource, disputed_transactions: [] },
			{ ...base.resource, dispute_amount: { value: '10' } },
			{ ...base.resource, dispute_amount: { currency_code: 'USD', value: '0' } },
		])
			expect(paypalDisputeNotice({ ...base, resource }, NOW)).toBeNull();
		expect(paypalDisputeNotice({ event_type: 'PAYMENT.CAPTURE.REVERSED' }, NOW)).toBeNull();
		expect(
			paypalDisputeNotice(
				{ event_type: 'PAYMENT.CAPTURE.REVERSED', resource: { id: 'R', links: [{ rel: 'self' }] } },
				NOW,
			),
		).toBeNull();
	});
});
