import { describe, expect, it } from 'vitest';

import {
	type AlertFacts,
	alertMessage,
	clearMessage,
	inQuietHours,
	levelOf,
	placeOf,
	shortName,
	wants,
} from './wording.js';

const alert = (over: Partial<AlertFacts> = {}): AlertFacts => ({
	id: 1042,
	rule: 'container-memory',
	subject: 'production/app-1/saha-textile-production-worker-1',
	level: 'amber',
	title: 'Memory near limit',
	firedAt: '2026-12-02T04:28:00.000Z',
	resolvedAt: null,
	acknowledgedAt: null,
	snoozedUntil: null,
	...over,
});
const parts = { url: '/p/saha-textile/r/saha-textile/alerts?alert=1042', token: 't', badge: 1, showNames: false };

describe('what a push says', () => {
	it('stays generic on lock screens: the environment, how loud, the kind of trouble (P11, P14)', () => {
		expect(alertMessage(alert(), parts)).toEqual({
			v: 1,
			kind: 'show',
			tag: 'alert-1042',
			title: 'Production · warning',
			body: 'A container is near its memory limit.',
			level: 'warning',
			url: parts.url,
			actions: ['acknowledge', 'open', 'snooze'],
			token: 't',
			badge: 1,
			quiet: false,
		});
		expect(
			alertMessage(alert({ level: 'red', rule: 'agent-silent', subject: 'staging/web-1' }), parts),
		).toMatchObject({
			// A warning whatever its colour (brief D1, D2.8: "agent silent over 2 min").
			title: 'Staging · warning',
			body: 'A server has stopped sending its figures.',
		});
		expect(
			alertMessage(alert({ level: 'red', rule: 'container-restarting', subject: 'staging/web-1/api' }), parts)
				.title,
		).toBe('Staging · critical');
		expect(alertMessage(alert({ rule: 'disk', subject: 'mac' }), parts).title).toBe('Local · warning');
		expect(alertMessage(alert({ rule: 'something-new' }), parts).body).toBe('Something needs a look.');
	});

	it('names the server and container only when names are turned on', () => {
		const named = { ...parts, showNames: true };
		expect(alertMessage(alert(), named).body).toBe('Memory near limit · worker on app-1');
		expect(alertMessage(alert({ subject: 'production/db-1' }), named).body).toBe('Memory near limit · db-1');
		expect(alertMessage(alert({ subject: 'saha-textile-api' }), named).body).toBe(
			'Memory near limit · saha-textile-api',
		);
	});

	it('clears an ended alert, or replaces it quietly where the system must show something', () => {
		expect(clearMessage(alert(), { url: '/', badge: 0 }, false)).toMatchObject({
			kind: 'clear',
			tag: 'alert-1042',
			title: 'Production · resolved',
			quiet: false,
			actions: [],
		});
		expect(clearMessage(alert(), { url: '/', badge: 0 }, true).quiet).toBe(true);
	});

	it('reads places and short names', () => {
		expect(placeOf('production/app-1')).toEqual({ environment: 'Production', server: 'app-1', container: null });
		expect(placeOf('key:gh')).toEqual({ environment: 'Local', server: null, container: null });
		expect(shortName('saha-textile-production-worker-1')).toBe('worker');
		expect(shortName('saha-textile-api')).toBe('api');
		expect(shortName('redis')).toBe('redis');
		expect(shortName('saha-textile-')).toBe('saha-textile-');
		expect(levelOf({ level: 'red', rule: 'disk' })).toBe('critical');
		expect(levelOf({ level: 'amber', rule: 'disk' })).toBe('warning');
		// A rule the console does not know is pushed by its colour.
		expect(levelOf({ level: 'red', rule: 'something-new' })).toBe('critical');
		expect(levelOf({ level: 'amber', rule: 'something-new' })).toBe('warning');
	});
});

describe('who hears what, and when', () => {
	it('quiet hours cross midnight in the owner’s time zone, and an empty window is never quiet', () => {
		const q = { from: '23:00', to: '07:00', timeZone: 'Asia/Kolkata' };
		// 23:30 and 06:59 in Kolkata are quiet; 07:00 and 12:00 are not.
		expect(inQuietHours(q, Date.parse('2026-12-06T18:00:00Z'))).toBe(true);
		expect(inQuietHours(q, Date.parse('2026-12-07T01:29:00Z'))).toBe(true);
		expect(inQuietHours(q, Date.parse('2026-12-07T01:30:00Z'))).toBe(false);
		expect(inQuietHours(q, Date.parse('2026-12-07T06:30:00Z'))).toBe(false);
		const day = { from: '13:00', to: '14:00', timeZone: 'UTC' };
		expect(inQuietHours(day, Date.parse('2026-12-07T13:30:00Z'))).toBe(true);
		expect(inQuietHours(day, Date.parse('2026-12-07T14:00:00Z'))).toBe(false);
		expect(inQuietHours({ ...day, to: '13:00' }, Date.parse('2026-12-07T13:30:00Z'))).toBe(false);
	});

	it('a device set to all hears everything, critical only hears critical, none hears nothing', () => {
		expect(wants('all', 'info')).toBe(true);
		expect(wants('critical', 'critical')).toBe(true);
		expect(wants('critical', 'warning')).toBe(false);
		expect(wants('none', 'critical')).toBe(false);
	});
});
