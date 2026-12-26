import { describe, expect, it } from 'vitest';

import { HeldOfferSms } from '../src/marketing-consent';

describe('a held offer SMS', () => {
	const row = {
		id: 'hos_1',
		idempotencyKey: 'event:evt_1:sms:mc_1',
		eventId: 'evt_1',
		consentRecordId: 'mc_1',
		dueAt: '2026-12-24T03:30:00.000Z',
		status: 'held',
		createdAt: '2026-12-23T16:30:00.000Z',
	};

	it('waits with no outcome, no outbox row and no finish time', () => {
		expect(HeldOfferSms.parse(row)).toEqual({
			...row,
			country: null,
			timeZones: [],
			outcome: null,
			outboxEntryId: null,
			doneAt: null,
		});
	});

	it('keeps the country and zones it was batched by', () => {
		const batched = HeldOfferSms.parse({ ...row, country: 'us', timeZones: ['America/New_York'] });
		expect(batched).toMatchObject({ country: 'US', timeZones: ['America/New_York'] });
		expect(HeldOfferSms.safeParse({ ...row, country: 'USA' }).success).toBe(false);
	});

	it('ends with the sender’s answer or a reason it was dropped', () => {
		const done = { doneAt: '2026-12-24T03:30:05.000Z' };
		expect(
			HeldOfferSms.parse({ ...row, ...done, status: 'sent', outcome: 'sent', outboxEntryId: 'ob_1' }).outcome,
		).toBe('sent');
		expect(HeldOfferSms.parse({ ...row, ...done, status: 'dropped', outcome: 'event_ended' }).outcome).toBe(
			'event_ended',
		);
		expect(HeldOfferSms.parse({ ...row, ...done, status: 'dropped', outcome: 'no_time_zone' }).outcome).toBe(
			'no_time_zone',
		);
		expect(HeldOfferSms.safeParse({ ...row, outcome: 'lost' }).success).toBe(false);
		expect(HeldOfferSms.safeParse({ ...row, status: 'waiting' }).success).toBe(false);
	});
});
