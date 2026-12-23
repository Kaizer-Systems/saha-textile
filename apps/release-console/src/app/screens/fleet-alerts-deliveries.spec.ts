import { describe, expect, it } from 'vitest';

import { alertTimeline, toldRows } from './fleet-alerts';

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
	held: null,
});
const DELIVERIES = [
	told('iPhone', '2026-12-07T09:58:02.000Z', '2026-12-07T10:00:00.000Z', 'Face ID'),
	told('MacBook', '2026-12-07T09:58:03.000Z'),
	told('Windows PC', '2026-12-07T09:58:04.000Z'),
];

describe('an alert’s timeline names the devices told and where it was acknowledged', () => {
	it('raised with its figure, pushed to each device with how many, acknowledged on one with its check (G-06, G-P2)', () => {
		expect(alertTimeline(alert(DELIVERIES, '2026-12-07T10:00:00.000Z')).map((e) => [e.tone, e.text])).toEqual([
			['a', 'raised · worker memory 91% for 60 s'],
			['c', 'pushed to iPhone, MacBook, Windows PC · 3 devices told'],
			['v', 'acknowledged on iPhone · Face ID'],
		]);
		expect(alertTimeline(alert([told('iPhone', '2026-12-07T09:58:02.000Z')]))[1]?.text).toBe(
			'pushed to iPhone · 1 device told',
		);
	});

	it('says only what the console knows: no push, an acknowledgement with no named check, or none at all', () => {
		// Acknowledged on a device push never reached (push off there), with no check named.
		const quiet = alert([told('Pixel', null, '2026-12-07T10:00:00.000Z', null)], '2026-12-07T10:00:00.000Z');
		expect(alertTimeline(quiet).map((e) => e.text)).toEqual([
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

describe('Told: what happened on each device (round-7 brief G-06, G-P2)', () => {
	const clock = (iso: string) => iso.slice(11, 16);
	it('one line a device: acknowledged with how, shown, critical only, or waiting for quiet hours', () => {
		const held = (device: string, why: 'critical-only' | 'quiet-hours') => ({ ...told(device, null), held: why });
		const rows = toldRows(
			alert([
				told('iPhone 16 Pro', '2026-12-07T08:39:00.000Z', '2026-12-07T08:41:00.000Z', 'Face ID'),
				told('MacBook Pro', '2026-12-07T08:39:00.000Z'),
				told('Pixel 9', null, '2026-12-07T08:45:00.000Z', null),
				held('Windows PC', 'critical-only'),
				held('Ubuntu desktop', 'quiet-hours'),
				told('Old tablet', null),
			]),
			clock,
		);
		expect(rows.map((r) => [r.chip, r.meta, r.word, r.tone])).toEqual([
			['iPhone 16 Pro · shown · acknowledged', 'acknowledged 08:41 · Face ID', 'acknowledged', 'g'],
			['MacBook Pro · shown', 'shown 08:39', 'shown', 'c'],
			['Pixel 9 · acknowledged', 'acknowledged 08:45', 'acknowledged', 'g'],
			['Windows PC · critical only, not sent', 'critical only, not sent', 'not sent', 'm'],
			['Ubuntu desktop · quiet hours, waits', 'quiet hours, waits', 'waits', 'm'],
		]);
		expect(toldRows(alert(undefined), clock)).toEqual([]);
	});
});

describe('Told on an alert that ended, or was acknowledged, before it was pushed (review R7 L3)', () => {
	const clock = (iso: string) => iso.slice(11, 16);
	const held = (device: string, why: 'critical-only' | 'quiet-hours') => ({ ...told(device, null), held: why });
	it('says it was never sent and why, not that it still waits', () => {
		const devices = [held('Ubuntu desktop', 'quiet-hours'), held('Windows PC', 'critical-only')];
		const ended = { ...alert(devices), resolvedAt: '2026-12-07T10:30:00.000Z' };
		expect(toldRows(ended, clock).map((r) => [r.chip, r.meta, r.word, r.tone])).toEqual([
			[
				'Ubuntu desktop · not sent: quiet hours, ended first',
				'not sent: quiet hours, ended first',
				'not sent',
				'm',
			],
			[
				'Windows PC · not sent: critical only, ended first',
				'not sent: critical only, ended first',
				'not sent',
				'm',
			],
		]);
		const seen = alert(devices, '2026-12-07T10:00:00.000Z');
		expect(toldRows(seen, clock).map((r) => r.meta)).toEqual([
			'not sent: quiet hours, acknowledged first',
			'not sent: critical only, acknowledged first',
		]);
	});
});
