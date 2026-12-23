import type { ShopEvent } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { heldOfferSmsEventCheck, offerSmsKey } from '../src/consent/held-offer-sms';
import {
	PROMOTIONAL_SMS_HOURS,
	type PromotionalHoursEntry,
	nextPromotionalHoursStart,
} from '../src/templates/promotional-hours';

const at = (iso: string) => new Date(iso);
const iso = (date: Date | null) => date?.toISOString() ?? null;

describe('when a held offer SMS may go (dated rule data)', () => {
	it('goes at once inside the hours', () => {
		const noon = at('2026-12-23T06:30:00.000Z'); // 12:00 India time
		expect(nextPromotionalHoursStart(noon)).toBe(noon);
	});

	it('waits for the same day’s 09:00 before the hours, and the next day’s 09:00 after them', () => {
		// 07:00 India time on 23 Dec → 09:00 the same day.
		expect(iso(nextPromotionalHoursStart(at('2026-12-23T01:30:00.000Z')))).toBe('2026-12-23T03:30:00.000Z');
		// 22:00 India time on 23 Dec → 09:00 on 24 Dec.
		expect(iso(nextPromotionalHoursStart(at('2026-12-23T16:30:00.000Z')))).toBe('2026-12-24T03:30:00.000Z');
		// 21:00 sharp is outside; 00:30 India time is already the next India day, so its own 09:00.
		expect(iso(nextPromotionalHoursStart(at('2026-12-23T15:30:00.000Z')))).toBe('2026-12-24T03:30:00.000Z');
		expect(iso(nextPromotionalHoursStart(at('2026-12-23T19:00:00.000Z')))).toBe('2026-12-24T03:30:00.000Z');
		// The hours in force are TRAI's 2018 window.
		expect(PROMOTIONAL_SMS_HOURS[0]).toMatchObject({ from: '2018-07-19', startMinute: 540, endMinute: 1260 });
	});

	it('reads each day’s opening from that day’s own entry', () => {
		const entries: PromotionalHoursEntry[] = [
			{ from: '2026-01-01', to: '2026-12-23', startMinute: 9 * 60, endMinute: 21 * 60, source: 'old' },
			{ from: '2026-12-24', to: null, startMinute: 10 * 60, endMinute: 20 * 60, source: 'new' },
		];
		// 22:00 on 23 Dec under the old window → 10:00 on 24 Dec, the new window's opening.
		expect(iso(nextPromotionalHoursStart(at('2026-12-23T16:30:00.000Z'), entries))).toBe(
			'2026-12-24T04:30:00.000Z',
		);
		// 09:30 on 24 Dec is before the new opening: 10:00 the same day.
		expect(iso(nextPromotionalHoursStart(at('2026-12-24T04:00:00.000Z'), entries))).toBe(
			'2026-12-24T04:30:00.000Z',
		);
	});

	it('skips days with no entry in force, and holds nothing when no later day has one', () => {
		const gap: PromotionalHoursEntry[] = [
			{ from: '2026-01-01', to: '2026-12-23', startMinute: 9 * 60, endMinute: 21 * 60, source: 'a' },
			{ from: '2027-01-10', to: null, startMinute: 9 * 60, endMinute: 21 * 60, source: 'b' },
		];
		expect(iso(nextPromotionalHoursStart(at('2026-12-23T16:30:00.000Z'), gap))).toBe('2027-01-10T03:30:00.000Z');
		// A day inside the gap: none today, so the next entry's first day.
		expect(iso(nextPromotionalHoursStart(at('2027-01-01T06:30:00.000Z'), gap))).toBe('2027-01-10T03:30:00.000Z');
		const ended: PromotionalHoursEntry[] = [{ ...(gap[0] as PromotionalHoursEntry) }];
		expect(nextPromotionalHoursStart(at('2026-12-23T16:30:00.000Z'), ended)).toBeNull();
		expect(nextPromotionalHoursStart(at('2026-12-23T16:30:00.000Z'), [])).toBeNull();
	});
});

describe('a held offer SMS and its event', () => {
	const event = (patch: Partial<ShopEvent>): ShopEvent =>
		({
			id: 'evt_1',
			type: 'sale',
			name: 'Puja Sale',
			startsAt: '2026-12-24T04:30:00.000Z',
			endsAt: '2026-12-27T18:29:00.000Z',
			status: 'scheduled',
			...patch,
		}) as ShopEvent;
	const now = at('2026-12-24T03:30:00.000Z');

	it('carries the key the send would carry at once', () => {
		expect(offerSmsKey('evt_1', 'mc_1')).toBe('event:evt_1:sms:mc_1');
	});

	it('goes while the event is published and not over', () => {
		expect(heldOfferSmsEventCheck(event({}), now)).toBeNull();
		expect(heldOfferSmsEventCheck(event({ status: 'live' }), now)).toBeNull();
		expect(heldOfferSmsEventCheck(event({ type: 'launch', endsAt: null, status: 'live' }), now)).toBeNull();
	});

	it('is dropped when the event is gone, back in draft, ended, cancelled or past its end', () => {
		expect(heldOfferSmsEventCheck(null, now)).toBe('event_not_published');
		expect(heldOfferSmsEventCheck(event({ status: 'draft' }), now)).toBe('event_not_published');
		expect(heldOfferSmsEventCheck(event({ status: 'ended' }), now)).toBe('event_ended');
		expect(heldOfferSmsEventCheck(event({ status: 'cancelled' }), now)).toBe('event_ended');
		// An overnight sale that ended at 08:00, before the clock marked it.
		expect(heldOfferSmsEventCheck(event({ status: 'live', endsAt: '2026-12-24T02:30:00.000Z' }), now)).toBe(
			'event_ended',
		);
	});
});
