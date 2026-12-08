import { describe, expect, it } from 'vitest';

import { alertTimeline } from './fleet-alerts';

import type { Alert, AlertDelivery } from '@saha-textile/release-console-contracts';

/** An alert's timeline with its deliveries (Servers Anywhere brief D2.6 desktop, P8 phone). */
const alert = (deliveries?: AlertDelivery[], acknowledgedAt: string | null = null): Alert => ({
	id: 1042,
	rule: 'container-memory',
	subject: 'production/app-1/saha-textile-production-worker-1',
	level: 'amber',
	title: 'Memory near limit',
	detail: 'worker memory 91% for 60 s',
	firedAt: '2026-12-07T09:58:00.000Z',
	resolvedAt: null,
	acknowledgedAt,
	snoozedUntil: null,
	...(deliveries ? { deliveries } : {}),
});
const told = (
	device: string,
	sentAt: string | null,
	acknowledgedAt: string | null = null,
	method: string | null = null,
) => ({
	device,
	sentAt,
	clearedAt: null,
	acknowledgedAt,
	method,
});
const DELIVERIES = [
	told('iPhone', '2026-12-07T09:58:02.000Z', '2026-12-07T10:00:00.000Z', 'Face ID'),
	told('MacBook', '2026-12-07T09:58:03.000Z'),
	told('Windows PC', '2026-12-07T09:58:04.000Z'),
];

describe('an alert’s timeline names the devices told and where it was acknowledged', () => {
	it('on the desktop: raised with its figure, pushed to each device, acknowledged on one with its check (D2.6)', () => {
		expect(alertTimeline(alert(DELIVERIES, '2026-12-07T10:00:00.000Z')).map((e) => [e.tone, e.text])).toEqual([
			['a', 'raised · worker memory 91% for 60 s'],
			['c', 'pushed to iPhone, MacBook, Windows PC'],
			['v', 'acknowledged on iPhone · Face ID'],
		]);
	});

	it('on the phone: raised with how many devices were told (P8)', () => {
		expect(alertTimeline(alert(DELIVERIES), true).map((e) => e.text)).toEqual(['raised · 3 devices told']);
		expect(alertTimeline(alert([told('iPhone', '2026-12-07T09:58:02.000Z')]), true)[0]?.text).toBe(
			'raised · 1 device told',
		);
	});

	it('says only what the console knows: no push, an acknowledgement with no named check, or none at all', () => {
		// Acknowledged on a device push never reached (push off there), with no check named.
		const quiet = alert([told('Pixel', null, '2026-12-07T10:00:00.000Z', null)], '2026-12-07T10:00:00.000Z');
		expect(alertTimeline(quiet, true).map((e) => e.text)).toEqual([
			'raised · worker memory 91% for 60 s',
			'acknowledged on Pixel',
		]);
		// An older console API sends no deliveries.
		expect(alertTimeline(alert(undefined, '2026-12-07T10:00:00.000Z')).map((e) => e.text)).toEqual([
			'raised · worker memory 91% for 60 s',
			'acknowledged in the console',
		]);
		expect(alertTimeline({ ...alert([]), detail: '' }).map((e) => e.text)).toEqual(['raised · Memory near limit']);
	});
});
