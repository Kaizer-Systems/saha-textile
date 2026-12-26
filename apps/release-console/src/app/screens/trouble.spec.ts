import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { RULE_ICONS, RULE_TROUBLE } from './alerts-screen';
import { alertMetric } from './fleet-alerts';
import { TROUBLE_STEPS, troubleFor } from './trouble';

describe('troubleshooting steps', () => {
	it('recognises the failures the console meets', () => {
		expect(troubleFor('A pipeline job is already running (Local pipeline (all stages)).')).toBe('pipeline-busy');
		expect(troubleFor('The checks stage rebuilds the apps under the running dev servers (api). Stop them…')).toBe(
			'checks-refused',
		);
		expect(troubleFor('The Mac helper is not answering. Start it with pnpm console:up.')).toBe('helper');
		expect(troubleFor('Cannot connect to the Docker daemon at unix:///var/run/docker.sock')).toBe('docker');
		expect(troubleFor('MongoServerError: Authentication failed.')).toBe('mongo-login');
		expect(troubleFor('Error: listen EADDRINUSE: address already in use :::4400')).toBe('port-taken');
		expect(troubleFor('write ENOSPC')).toBe('disk');
		expect(troubleFor('Local pipeline (only record): passed.')).toBeNull();
		expect(troubleFor('')).toBeNull();
	});

	it('walks the owner through a server’s clock that is off, drawn as the other server alerts are (F-TIME)', () => {
		expect(RULE_TROUBLE['server-clock']).toBe('server-clock');
		expect(RULE_ICONS['server-clock']).toBe('tabler/clock');
		const steps = TROUBLE_STEPS['server-clock'].join(' ');
		expect(steps).toContain('`chronyc tracking`');
		// The same steps when nothing vouches for the clock: the ports chrony needs, and the timer that reports it.
		expect(steps).toContain('UDP 123 and TCP 4460');
		expect(steps).toContain('`systemctl status saha-textile-clock-status.timer`');
		// The alert's own card shows the first two: where to look, and that a release repairs it.
		const [look, repair] = TROUBLE_STEPS['server-clock'];
		expect(look).toContain('`systemctl status chrony`');
		expect(repair).toContain('The next release puts back whatever is missing');
		// The watchers' alerts (R3-E d) share their steps.
		expect([RULE_TROUBLE['server-out'], RULE_TROUBLE['server-kept']]).toEqual([
			'server-rotation',
			'server-rotation',
		]);
		expect([RULE_ICONS['server-out'], RULE_ICONS['server-kept']]).toEqual([
			'tabler/arrows-shuffle',
			'tabler/alert-triangle',
		]);
		expect(TROUBLE_STEPS['server-rotation'].join(' ')).toContain('comes back by itself');
		const alert = { rule: 'server-clock' } as Parameters<typeof alertMetric>[0];
		expect(alertMetric(alert)).toBeNull();
	});

	it('names only commands that exist in the root package.json', () => {
		const commands = Object.values(TROUBLE_STEPS)
			.flat()
			.flatMap((s) => [...s.matchAll(/`pnpm ([a-z:-]+)`/g)].map((m) => m[1] ?? ''));
		const scripts = (
			JSON.parse(readFileSync(join(process.cwd(), '../../package.json'), 'utf8')) as {
				scripts: Record<string, string>;
			}
		).scripts;
		expect(commands.length).toBeGreaterThan(5);
		expect(commands.filter((c) => !scripts[c])).toEqual([]);
	});
});
