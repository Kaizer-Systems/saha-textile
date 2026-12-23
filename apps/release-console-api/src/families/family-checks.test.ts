import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CheckHistory } from './check-history.js';
import { FamilyChecks, containersBeat, healthParts, uptimeTargets } from './family-checks.js';

import type { AgentRegistry } from '../agents/agent-registry.js';
import type { LocalAlerts } from '../local/local-alerts.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { RunnerClient } from '../runner/runner-client.js';
import type { ConsoleStore } from '../store/console-store.js';
import type { AgentFrame, DockerSnapshot, Repository, ShopHealth } from '@saha-textile/release-console-contracts';

const NOW = Date.parse('2026-12-07T05:00:00.000Z');
const dirs: string[] = [];
afterEach(() => {
	vi.useRealTimers();
	delete process.env['CONSOLE_COLLECT'];
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function history(): CheckHistory {
	const d = mkdtempSync(join(tmpdir(), 'rc-family-checks-'));
	dirs.push(d);
	return new CheckHistory(() => d);
}

const REPO = {
	name: 'saha-textile',
	environments: [
		{ name: 'local', label: 'Local', cloudId: null, domains: ['localhost'] },
		{ name: 'staging', label: 'Staging', cloudId: 'do', domains: ['staging.example.com'] },
		{ name: 'production', label: 'Production', cloudId: 'do', domains: ['example.com'] },
		{ name: 'qa', label: 'QA', cloudId: 'do', domains: [] },
	],
} as unknown as Repository;

const docker = (containers: { name: string; state: string; status: string }[], reachable = true) =>
	({ reachable, containers }) as unknown as DockerSnapshot;

function frame(environment: string, server: string, backup?: AgentFrame['backup']): AgentFrame {
	return { environment, server, at: new Date(NOW).toISOString(), backup } as unknown as AgentFrame;
}

function make(
	over: {
		docker?: DockerSnapshot | Error;
		shop?: ShopHealth | Error;
		firing?: { level: 'amber' | 'red' }[];
		rows?: { environment: string; server: string; last_at: string | null }[];
		frames?: AgentFrame[];
	} = {},
) {
	const projects = { view: () => ({ projects: [{ repositories: [REPO] }] }) } as unknown as ProjectsService;
	const call = vi.fn(async (_m: string, path: string) => {
		const v = path === '/docker' ? over.docker : over.shop;
		if (v instanceof Error || v === undefined) throw v ?? new Error('helper down');
		return v;
	});
	const runner = { call } as unknown as RunnerClient;
	const alerts = { firing: () => over.firing ?? [] } as unknown as LocalAlerts;
	const agents = { frames: () => over.frames ?? [] } as unknown as AgentRegistry;
	const all = vi.fn(() => over.rows ?? []);
	const store = { db: () => ({ prepare: () => ({ all }) }) } as unknown as ConsoleStore;
	const c = new FamilyChecks(projects, runner, alerts, agents, store);
	c.history = history();
	c.now = () => NOW;
	c.probe = vi.fn(async (url: string) => ({
		status: url.includes('robots') ? 200 : 0,
		ms: 40,
		size: 0,
		error: '',
	}));
	return { c, call };
}

describe('the console’s own checks, once a minute (round 7 Dec, part G)', () => {
	it('lists the addresses Uptime checks: each environment’s first domain and its robots.txt', () => {
		expect(uptimeTargets(REPO)).toEqual([
			{ env: 'Staging', url: 'https://staging.example.com/' },
			{ env: 'Staging', url: 'https://staging.example.com/robots.txt' },
			{ env: 'Production', url: 'https://example.com/' },
			{ env: 'Production', url: 'https://example.com/robots.txt' },
		]);
	});

	it('reads this computer’s containers in one beat', () => {
		expect(containersBeat(null)).toBe('none');
		expect(containersBeat(docker([{ name: 'a', state: 'running', status: 'Up' }], false))).toBe('none');
		expect(containersBeat(docker([]))).toBe('none');
		expect(containersBeat(docker([{ name: 'a', state: 'exited', status: 'Exited' }]))).toBe('failed');
		expect(containersBeat(docker([{ name: 'a', state: 'running', status: 'Up (unhealthy)' }]))).toBe('slow');
		expect(containersBeat(docker([{ name: 'a', state: 'running', status: 'Up (health: starting)' }]))).toBe('slow');
		expect(containersBeat(docker([{ name: 'a', state: 'running', status: 'Up (healthy)' }]))).toBe('ok');
	});

	it('reads each Health part as its tile is coloured', () => {
		const d = docker([
			{ name: 'saha-textile-api', state: 'running', status: 'Up (healthy)' },
			{ name: 'saha-textile-web', state: 'running', status: 'Up (health: starting)' },
			{ name: 'saha-textile-redis', state: 'running', status: 'Up (unhealthy)' },
			{ name: 'saha-textile-old', state: 'exited', status: 'Exited' },
		]);
		const s = {
			dev: null,
			stack: { status: 200, body: { status: 'degraded' } },
			stackPort: 443,
			at: '',
		} as ShopHealth;
		expect(healthParts(d, s)).toEqual([
			{ id: 'health:docker', beat: 'ok' },
			{ id: 'health:saha-textile-api', beat: 'ok' },
			{ id: 'health:saha-textile-web', beat: 'slow' },
			{ id: 'health:saha-textile-redis', beat: 'failed' },
			{ id: 'health:saha-textile-old', beat: 'failed' },
			{ id: 'health:shop-dev', beat: 'failed' },
			{ id: 'health:shop-stack', beat: 'slow' },
		]);
		expect(healthParts(null, null)).toEqual([{ id: 'health:docker', beat: 'failed' }]);
	});

	it('runs every minute unless the collector is off, and writes what waits when it stops', () => {
		vi.useFakeTimers();
		process.env['CONSOLE_COLLECT'] = 'off';
		const off = make().c;
		const tick = vi.spyOn(off, 'tick');
		off.onModuleInit();
		vi.advanceTimersByTime(120_000);
		expect(tick).not.toHaveBeenCalled();
		off.onModuleDestroy();
		delete process.env['CONSOLE_COLLECT'];
		const on = make().c;
		const runs = vi.spyOn(on, 'tick').mockResolvedValue();
		const flush = vi.spyOn(on.history, 'flush');
		on.onModuleInit();
		vi.advanceTimersByTime(60_000);
		expect(runs).toHaveBeenCalledTimes(1);
		on.onModuleDestroy();
		vi.advanceTimersByTime(60_000);
		expect(runs).toHaveBeenCalledTimes(1);
		expect(flush).toHaveBeenCalled();
	});

	it('reads an environment’s servers: none enrolled is nothing to check, one that sends passes, silent fails', () => {
		const { c } = make();
		const rows = [
			{ environment: 'staging', server: 'web-1', last_at: new Date(NOW - 10_000).toISOString() },
			{ environment: 'production', server: 'app-1', last_at: new Date(NOW - 600_000).toISOString() },
			{ environment: 'production', server: 'app-2', last_at: null },
		];
		expect(c.serversBeat('qa', rows, NOW)).toBeNull();
		expect(c.serversBeat('staging', rows, NOW)).toBe('ok');
		expect(c.serversBeat('production', rows, NOW)).toBe('failed');
	});

	it('records every check of the minute, the nightly backups once, and never two minutes at once', async () => {
		const { c, call } = make({
			docker: docker([{ name: 'saha-textile-api', state: 'running', status: 'Up (healthy)' }]),
			shop: { dev: null, stack: { status: 200, body: { status: 'ok' } }, stackPort: 443, at: '' } as ShopHealth,
			firing: [{ level: 'amber' }],
			rows: [{ environment: 'staging', server: 'web-1', last_at: new Date(NOW).toISOString() }],
			frames: [
				frame('staging', 'db-1', {
					lastAt: '2026-12-06T21:00:00Z',
					failedAt: '2026-12-05T21:00:00Z',
					reason: 'disk',
				}),
				frame('staging', 'web-1'),
				frame('production', 'db-1', { lastAt: null, failedAt: null, reason: null }),
			],
		});
		const first = c.tick();
		await c.tick();
		await first;
		expect(call).toHaveBeenCalledTimes(2);
		const last = (id: string) => c.history.beats(id, 1).beats[0];
		expect(last('uptime:https://staging.example.com/')).toBe('failed');
		expect(last('uptime:https://example.com/robots.txt')).toBe('ok');
		expect(last('uptime:local')).toBe('ok');
		expect(last('env:local')).toBe('ok');
		expect(last('env:staging')).toBe('ok');
		expect(last('env:production')).toBe('none');
		expect(last('containers:local')).toBe('ok');
		expect(last('alerts')).toBe('slow');
		expect(last('health:shop-stack')).toBe('ok');
		expect(c.history.backups('staging/db-1').map((e) => e.ok)).toEqual([true, false]);
		expect(c.history.backupKeys()).toEqual(['staging/db-1']);
	});

	it('reads the helper not answering as nothing to check, and a red alert as failed', async () => {
		const { c } = make({ docker: new Error('down'), shop: new Error('down'), firing: [{ level: 'red' }] });
		await c.tick();
		expect(c.history.beats('uptime:local', 1).beats).toEqual(['none']);
		expect(c.history.beats('containers:local', 1).beats).toEqual(['none']);
		expect(c.history.beats('health:docker', 1).beats).toEqual(['failed']);
		expect(c.history.beats('alerts', 1).beats).toEqual(['failed']);
		const quiet = make({ docker: docker([]), shop: new Error('down') }).c;
		await quiet.tick();
		expect(quiet.history.beats('alerts', 1).beats).toEqual(['ok']);
		// The stack not running: this computer's card checks the API pnpm dev serves.
		const dev = make({
			docker: docker([]),
			shop: { dev: { status: 200, body: { status: 'ok' } }, stack: null, stackPort: 443, at: '' } as ShopHealth,
		}).c;
		await dev.tick();
		expect(dev.history.beats('uptime:local', 1).beats).toEqual(['none']);
		expect(dev.history.beats('env:local', 1).beats).toEqual(['ok']);
	});

	it('reads the enrolled agents from the console’s database', () => {
		const { c } = make({ rows: [{ environment: 'staging', server: 'web-1', last_at: null }] });
		expect(c.agentRows()).toEqual([{ environment: 'staging', server: 'web-1', last_at: null }]);
	});
});

describe('review R7 of 12 Dec: the minute’s checks never stop the console', () => {
	it('M4: a check that throws is logged, the tick ends, and the next minute runs again', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { c } = make();
		const record = vi.spyOn(c.history, 'record').mockImplementation(() => {
			throw new Error('database is locked');
		});
		await expect(c.tick()).resolves.toBeUndefined();
		expect(warn).toHaveBeenCalledWith('The minute’s checks stopped: database is locked');
		record.mockRestore();
		await c.tick();
		expect(c.history.beats('alerts', 1).beats).toEqual(['ok']);
		warn.mockRestore();
	});
});
