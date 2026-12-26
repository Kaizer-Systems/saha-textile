import type { ShopEvent } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { heldOfferSmsEventCheck, offerSmsKey } from '../src/consent/held-offer-sms';

const at = (iso: string) => new Date(iso);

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
