import { describe, expect, it } from 'vitest';

import {
	SPACES_PLAN_BYTES,
	billingAnswerSchema,
	policiesAnswerSchema,
	securityEventsAnswerSchema,
	spacesUsageAnswerSchema,
} from './families-g2.js';
import { macSnapshotSchema } from './local.js';

const AT = '2026-12-07T06:05:00.000Z';

describe('the R2 reads of the round of 7 December', () => {
	it('carries bucket sizes, with null where a list could not be read', () => {
		expect(SPACES_PLAN_BYTES).toBe(268_435_456_000);
		const a = spacesUsageAnswerSchema.parse({
			state: 'ok',
			readAt: AT,
			data: {
				buckets: [
					{ name: 'a', region: 'sgp1', cdn: true, bytes: 10, objects: 2, partial: false, error: '' },
					{ name: 'b', region: 'sgp1', cdn: false, bytes: null, objects: null, partial: false, error: '403' },
				],
			},
		});
		expect(a.state === 'ok' && a.data.buckets[1]?.bytes).toBeNull();
	});

	it('carries at most 60 checks a policy, each one of four states', () => {
		const row = { uuid: 'u', description: 'd', rule: 'r', on: 'o', tell: '', enabled: true, note: '' };
		expect(
			policiesAnswerSchema.safeParse({
				state: 'ok',
				readAt: AT,
				data: { policies: [{ ...row, beats: ['ok', 'none'] }] },
			}).success,
		).toBe(true);
		expect(
			policiesAnswerSchema.safeParse({
				state: 'ok',
				readAt: AT,
				data: { policies: [{ ...row, beats: ['late'] }] },
			}).success,
		).toBe(false);
		expect(
			policiesAnswerSchema.safeParse({
				state: 'ok',
				readAt: AT,
				data: { policies: [{ ...row, beats: Array(61).fill('ok') }] },
			}).success,
		).toBe(false);
	});

	it('carries security events and the threats count, which may be missing', () => {
		const e = {
			at: AT,
			country: 'US',
			action: 'block',
			ip: '203.0.113.7',
			method: 'GET',
			path: '/',
			source: 'firewallManaged',
			rule: '',
		};
		const a = securityEventsAnswerSchema.parse({
			state: 'ok',
			readAt: AT,
			data: { zone: 'z', threats: null, events: [e] },
		});
		expect(a.state === 'ok' && a.data.events[0]?.country).toBe('US');
	});

	it('carries the bill by service and by month, with no month before its preview exists', () => {
		const a = billingAnswerSchema.parse({
			state: 'ok',
			readAt: AT,
			data: { month: null, parts: [], months: [{ period: '2026-11', amount: 5 }] },
		});
		expect(a.state === 'ok' && a.data.months[0]?.amount).toBe(5);
		expect(billingAnswerSchema.parse({ state: 'error', message: 'Refused.' }).state).toBe('error');
	});

	it('reads the Mac’s cores, none from a helper that sends none (G-13)', () => {
		const mac = {
			at: AT,
			cpu: null,
			memory: { total: null, used: 0, compressed: 0, wired: 0 },
			swapUsed: 0,
			load: null,
			disk: null,
			network: { rx: 0, tx: 0 },
			cpus: 16,
		};
		expect(macSnapshotSchema.parse(mac).cores).toBeUndefined();
		expect(macSnapshotSchema.parse({ ...mac, cores: [12, 80] }).cores).toEqual([12, 80]);
	});
});
