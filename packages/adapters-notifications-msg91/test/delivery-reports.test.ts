import { describe, expect, it } from 'vitest';

import { MSG91_DELIVERY_REPORT_FORMAT, msg91DeliveryReports } from '../src/index.js';

describe('MSG91’s delivery-report calls', () => {
	it('reads an SMS that reached the phone, its state a number or the same number as text', () => {
		for (const status of [1, '1', ' 1 '])
			expect(msg91DeliveryReports.read('sms', { requestId: ' 65f0aa ', status })).toEqual([
				{ providerMessageId: '65f0aa', outcome: 'delivered', reason: null },
			]);
	});

	it.each([
		['sms', { requestId: 'm1', status: 16, failureReason: ' Rejected by the carrier ' }, 'Rejected by the carrier'],
		['sms', { requestId: 'm1', status: '2' }, null],
		['email', { requestId: 'm1', eventId: 9, reason: 'Mailbox full' }, 'Mailbox full'],
		['email', { requestId: 'm1', eventId: 9, reason: { code: 5 } }, null],
	] as const)('reads a message not delivered by %s with MSG91’s words for it', (channel, body, reason) => {
		expect(msg91DeliveryReports.read(channel, body)).toEqual([
			{ providerMessageId: 'm1', outcome: 'undelivered', reason },
		]);
	});

	it('keeps no failure words of a message that was delivered', () => {
		expect(msg91DeliveryReports.read('email', { requestId: 'm1', eventId: 4, reason: 'an older bounce' })).toEqual([
			{ providerMessageId: 'm1', outcome: 'delivered', reason: null },
		]);
	});

	it('reads a list, leaving out the states that are not final', () => {
		expect(
			msg91DeliveryReports.read('email', [
				{ requestId: 'queued', eventId: 1 },
				{ requestId: 'delivered', eventId: 4 },
				{ requestId: 'opened', eventId: 5 },
				{ requestId: 'failed', eventId: '9' },
			]),
		).toEqual([
			{ providerMessageId: 'delivered', outcome: 'delivered', reason: null },
			{ providerMessageId: 'failed', outcome: 'undelivered', reason: null },
		]);
		expect(msg91DeliveryReports.read('sms', [])).toEqual([]);
		expect(msg91DeliveryReports.read('sms', { requestId: 'm1', status: 0 })).toEqual([]);
	});

	it.each([
		['nothing', null],
		['text', 'delivered'],
		['a list inside the list', [[{ requestId: 'm1', status: 1 }]]],
		['no id', { status: 1 }],
		['an empty id', { requestId: '  ', status: 1 }],
		['no state', { requestId: 'm1' }],
		['a state that is no number', { requestId: 'm1', status: Number.NaN }],
		['a state that is neither a number nor text', { requestId: 'm1', status: true }],
		['an id longer than any MSG91 gives', { requestId: 'm'.repeat(201), status: 1 }],
		['one good report beside one without an id', [{ requestId: 'm1', status: 1 }, { status: 1 }]],
	])('refuses the whole call when it holds %s', (_what, body) => {
		expect(msg91DeliveryReports.read('sms', body)).toBeNull();
	});

	it('never counts one state as both delivered and not delivered', () => {
		for (const { delivered, undelivered } of Object.values(MSG91_DELIVERY_REPORT_FORMAT))
			expect(delivered.filter((code) => undelivered.includes(code))).toEqual([]);
	});
});
