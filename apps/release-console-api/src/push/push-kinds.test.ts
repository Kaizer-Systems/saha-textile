import { ALERT_RULES } from '@saha-textile/release-console-contracts';
import { describe, expect, it } from 'vitest';

import { PUSH_KINDS, kindOfAlert, pushKind, pushedList } from './push-kinds.js';

describe('what gets pushed, in one list (D2.8)', () => {
	it('gives every alert rule a kind for each colour, with D2.8’s words and levels', () => {
		for (const rule of ALERT_RULES)
			for (const level of ['amber', 'red']) expect(PUSH_KINDS).toContainEqual(kindOfAlert({ rule, level }));
		expect(kindOfAlert({ rule: 'container-unhealthy', level: 'red' })).toEqual(pushKind('unhealthy'));
		expect(kindOfAlert({ rule: 'agent-silent', level: 'red' }).level).toBe('warning');
		expect(kindOfAlert({ rule: 'server-disk', level: 'amber' }).words).toBe('disk over 85%');
		// The watchers' alerts (R3-E d): warnings; a server back ends its alert.
		expect(kindOfAlert({ rule: 'server-out', level: 'amber' }).words).toBe(
			'a server taken out of Cloudflare’s rotation by its watchers',
		);
		expect(kindOfAlert({ rule: 'server-kept', level: 'red' }).level).toBe('warning');
		// A server's clock off (F-TIME): a warning, never more.
		expect(kindOfAlert({ rule: 'server-clock', level: 'amber' })).toEqual({
			id: 'clock',
			level: 'warning',
			words: 'a server’s clock over 500 ms off, or not known',
		});
		expect(kindOfAlert({ rule: 'container-restarting', level: 'red' }).words).toBe(
			'container down or restarting in a loop',
		);
		expect(kindOfAlert({ rule: 'something-new', level: 'red' })).toEqual({
			id: 'something-new',
			level: 'critical',
			words: 'something-new',
		});
	});

	it('lists critical, then warning, then info, each kind once', () => {
		const list = pushedList();
		expect(list.map((l) => l.level)).toEqual(['critical', 'warning', 'info']);
		expect(list[0]?.items.slice(0, 5)).toEqual([
			'server not answering',
			'container down or restarting in a loop',
			'deploy failed',
			'backup failed',
			'sign-in from a new device',
		]);
		expect(list[2]?.items).toEqual([
			'deploy waiting for approval',
			'deploy finished',
			'rollback done',
			'weekly accepted-warnings list',
			'a layout’s old firewall allowances removed after its deploy',
		]);
		expect(list.flatMap((l) => l.items)).toHaveLength(PUSH_KINDS.length);
		expect(new Set(PUSH_KINDS.map((k) => k.id)).size).toBe(PUSH_KINDS.length);
	});
});
