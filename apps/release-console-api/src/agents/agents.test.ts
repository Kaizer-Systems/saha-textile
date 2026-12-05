import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRegistry, signedBy } from './agent-registry.js';
import { AgentsController } from './agents.controller.js';
import { frameFindings, frameRows, freshMemory, silentFinding } from './fleet-rules.js';
import { LocalAlerts } from '../local/local-alerts.js';
import { ConsoleStore } from '../store/console-store.js';

import type { AgentContainer, AgentEnvelope, AgentFrame } from '@saha-textile/release-console-contracts';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const T0 = Date.parse('2026-12-05T10:00:00.000Z');

const box = (name: string, over: Partial<AgentContainer> = {}): AgentContainer => ({
	name,
	service: name,
	image: `ghcr.io/x/${name}:1`,
	digest: 'sha256:a',
	state: 'running',
	health: 'healthy',
	restarts: 0,
	startedAt: '2026-12-05T09:00:00Z',
	release: null,
	oomKilled: false,
	cpu: 5,
	mem: 100 * MB,
	memLimit: 512 * MB,
	netRx: 1000,
	netTx: 2000,
	blkRead: 10,
	blkWrite: 20,
	...over,
});
const frameAt = (ms: number, over: Partial<AgentFrame> = {}, host: Partial<AgentFrame['host']> = {}): AgentFrame => ({
	v: 1,
	server: 'app-1',
	environment: 'staging',
	at: new Date(ms).toISOString(),
	seq: 0,
	host: {
		cores: [10, 30],
		cpu: 20,
		memTotal: 4 * GB,
		memUsed: 2 * GB,
		diskTotal: 100 * GB,
		diskUsed: 40 * GB,
		netRx: 5000,
		netTx: 6000,
		load1: 0.4,
		uptimeS: 100,
		...host,
	},
	containers: [box('api')],
	links: [],
	...over,
});
const seal = (frame: AgentFrame | string, privateKey: string): AgentEnvelope => {
	const text = typeof frame === 'string' ? frame : JSON.stringify(frame);
	const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
	return { frame: text, sig: sign(null, Buffer.from(text), key).toString('base64') };
};

describe('a server’s own rules', () => {
	it('warns about its disk over 85% and goes red over 95%', () => {
		const mem = freshMemory();
		expect(frameFindings(frameAt(T0), mem, T0)).toEqual([]);
		expect(frameFindings(frameAt(T0, {}, { diskUsed: 90 * GB }), mem, T0)[0]).toMatchObject({
			rule: 'server-disk',
			subject: 'staging/app-1',
			level: 'amber',
			title: 'app-1 disk 90% full',
			detail: '10.0 GB free of 100.0 GB.',
		});
		expect(frameFindings(frameAt(T0, {}, { diskUsed: 96 * GB }), mem, T0)[0]?.level).toBe('red');
		expect(frameFindings(frameAt(T0, {}, { diskTotal: null }), mem, T0)).toEqual([]);
		expect(frameFindings(frameAt(T0, {}, { diskUsed: null }), mem, T0)).toEqual([]);
	});

	it('holds a restart for 10 minutes, and says when memory ran out', () => {
		const mem = freshMemory();
		expect(frameFindings(frameAt(T0), mem, T0)).toEqual([]);
		const again = frameAt(T0, { containers: [box('api', { restarts: 2, oomKilled: true })] });
		expect(frameFindings(again, mem, T0)[0]).toMatchObject({
			rule: 'container-restarting',
			subject: 'staging/app-1/api',
			detail: '2 restarts since it was created; the last stop ran out of memory.',
		});
		expect(
			frameFindings(frameAt(T0, { containers: [box('api', { restarts: 2 })] }), mem, T0 + 9 * 60_000),
		).toHaveLength(1);
		expect(
			frameFindings(frameAt(T0, { containers: [box('api', { restarts: 2 })] }), mem, T0 + 11 * 60_000),
		).toEqual([]);
		const looping = frameFindings(
			frameAt(T0, { containers: [box('api', { restarts: 2, state: 'restarting' })] }),
			mem,
			T0,
		);
		expect(looping[0]?.detail).toBe('2 restarts since it was created.');
	});

	it('fires a failing health check after a minute, and forgets containers that are gone', () => {
		const mem = freshMemory();
		const sick = frameAt(T0, { containers: [box('api', { health: 'unhealthy' })] });
		expect(frameFindings(sick, mem, T0)).toEqual([]);
		expect(frameFindings(sick, mem, T0 + 61_000)[0]).toMatchObject({
			rule: 'container-unhealthy',
			detail: 'Unhealthy for 1 min.',
		});
		expect(frameFindings(frameAt(T0), mem, T0 + 62_000)).toEqual([]);
		expect(mem.unhealthySince.size).toBe(0);
		frameFindings(frameAt(T0, { containers: [box('api', { health: 'unhealthy', restarts: 1 })] }), mem, T0);
		frameFindings(frameAt(T0, { containers: [box('api', { health: 'unhealthy', restarts: 2 })] }), mem, T0);
		frameFindings(frameAt(T0, { containers: [] }), mem, T0);
		expect([mem.restarts.size, mem.restartedAt.size, mem.unhealthySince.size]).toEqual([0, 0, 0]);
	});

	it('watches memory against a real limit only (no limit reads as the whole machine)', () => {
		const mem = freshMemory();
		const near = (m: number, limit: number | null, total: number | null = 4 * GB) =>
			frameFindings(
				frameAt(T0, { containers: [box('api', { mem: m, memLimit: limit })] }, { memTotal: total }),
				mem,
				T0,
			);
		expect(near(470 * MB, 512 * MB)[0]).toMatchObject({
			rule: 'container-memory',
			level: 'amber',
			title: 'api at 92% of its memory limit',
			detail: '470 MB of 512 MB.',
		});
		expect(near(500 * MB, 512 * MB)[0]?.level).toBe('red');
		expect(near(400 * MB, 512 * MB)).toEqual([]);
		expect(near(3.9 * GB, 4 * GB)).toEqual([]);
		expect(near(470 * MB, 512 * MB, null)).toHaveLength(1);
		expect(near(470 * MB, null)).toEqual([]);
		expect(frameFindings(frameAt(T0, { containers: [box('api', { mem: null })] }), mem, T0)).toEqual([]);
	});

	it('names a silent agent', () => {
		expect(silentFinding('staging', 'app-1', '2026-12-05T10:00:00.000Z')).toMatchObject({
			rule: 'agent-silent',
			subject: 'staging/app-1',
			title: 'app-1’s agent is silent',
			detail: expect.stringContaining('10:00 UTC'),
		});
	});

	it('turns a frame into history rows, with byte counters as rates', () => {
		const first = frameAt(T0);
		const rows = frameRows(first, null);
		expect(rows).toContainEqual(['server', 'cpu', 20]);
		expect(rows.some((r) => r[1].endsWith('_rate'))).toBe(false);
		const next = frameAt(T0 + 2000, { containers: [box('api', { netRx: 3000 }), box('mongo')] }, { netRx: 9000 });
		const later = frameRows(next, first);
		expect(later).toContainEqual(['server', 'net_rx_rate', 2000]);
		expect(later).toContainEqual(['api', 'net_rx_rate', 1000]);
		expect(later.filter((r) => r[0] === 'mongo' && r[1].endsWith('_rate'))).toEqual([]);
		// A counter that went back (the container started again) gives no rate; nor does a missing one.
		expect(frameRows(frameAt(T0 + 4000, {}, { netRx: 1, netTx: null, cpu: null }), next)).not.toContainEqual(
			expect.arrayContaining(['server', 'net_rx_rate']),
		);
		expect(frameRows(frameAt(T0, {}, {}), first).some((r) => r[1].endsWith('_rate'))).toBe(false);
	});
});

describe('the agents the console keeps', () => {
	let store: ConsoleStore;
	let agents: AgentRegistry;
	beforeEach(() => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-agents-'));
		store = new ConsoleStore();
		agents = new AgentRegistry(store);
	});
	afterEach(() => {
		agents.onModuleDestroy();
		store.onModuleDestroy();
		delete process.env['CONSOLE_DATA_DIR'];
	});
	const open = () =>
		store.db().prepare('SELECT rule, subject, resolved_at FROM alerts ORDER BY id').all() as {
			rule: string;
			subject: string;
			resolved_at: string | null;
		}[];

	it('enrols with a fresh key, takes only frames signed by it, newer and on time, and answers the pace', () => {
		const { privateKey, publicKey } = agents.enrol('staging', 'app-1', T0);
		expect(publicKey.length).toBeGreaterThan(40);
		expect(agents.accept(seal(frameAt(T0), privateKey), T0)).toEqual({ everyMs: 30_000 });
		// Asking for the agents (Fleet open) makes them send every 2 s for a while.
		const seen = agents.view('staging', T0 + 1000);
		expect(seen.everyMs).toBe(2000);
		expect(seen.agents[0]).toMatchObject({ server: 'app-1', lastAt: frameAt(T0).at, silent: false });
		expect(seen.agents[0]?.frame?.containers[0]?.name).toBe('api');
		expect(agents.accept(seal(frameAt(T0 + 2000, { seq: 1 }), privateKey), T0 + 2000)).toEqual({ everyMs: 2000 });
		expect(agents.view('production', T0).agents).toEqual([]);
		expect(agents.view(undefined, T0 + 60_000).agents).toHaveLength(1);
		expect(agents.pace(T0 + 80_000)).toBe(30_000);

		expect(() => agents.accept({ frame: 'not json', sig: '' }, T0)).toThrow('Not a frame.');
		expect(() => agents.accept({ frame: '{"v":2}', sig: '' }, T0)).toThrow('Not a frame.');
		expect(() => agents.accept(seal(frameAt(T0 + 3000, { server: 'web-1' }), privateKey), T0 + 3000)).toThrow(
			'Refused.',
		);
		const forged = { ...seal(frameAt(T0 + 3000), privateKey), frame: JSON.stringify(frameAt(T0 + 3001)) };
		expect(() => agents.accept(forged, T0 + 3000)).toThrow('Refused.');
		expect(() => agents.accept(seal(frameAt(T0 + 2000), privateKey), T0 + 3000)).toThrow('not newer');
		expect(() => agents.accept(seal(frameAt(T0 - 200_000), privateKey), T0 + 3000)).toThrow('clock is off');
		expect(() => agents.accept(seal({ ...frameAt(T0), at: 'whenever' }, privateKey), T0)).toThrow('clock is off');

		// Enrolling again replaces the key: the old one stops working, the new one starts fresh.
		const again = agents.enrol('staging', 'app-1', T0 + 4000);
		expect(() => agents.accept(seal(frameAt(T0 + 99_000), privateKey), T0 + 100_000)).toThrow('Refused.');
		// A new key starts with no last frame, so an earlier clock reading is taken too.
		expect(agents.accept(seal(frameAt(T0 + 1000), again.privateKey), T0 + 100_000).everyMs).toBe(30_000);
	});

	it('judges each frame, ends what is fixed, and raises a silent agent after 2 minutes', () => {
		const { privateKey } = agents.enrol('staging', 'app-1', T0);
		agents.checkSilent(T0 + 600_000);
		expect(open()).toEqual([]);
		agents.accept(seal(frameAt(T0, {}, { diskUsed: 90 * GB }), privateKey), T0);
		agents.accept(seal(frameAt(T0 + 2000, {}, { diskUsed: 91 * GB }), privateKey), T0 + 2000);
		expect(open()).toEqual([{ rule: 'server-disk', subject: 'staging/app-1', resolved_at: null }]);
		expect((store.db().prepare('SELECT title FROM alerts').get() as { title: string }).title).toBe(
			'app-1 disk 91% full',
		);
		agents.checkSilent(T0 + 60_000);
		expect(open()).toHaveLength(1);
		agents.checkSilent(T0 + 200_000);
		expect(open().map((a) => a.rule)).toEqual(['server-disk', 'agent-silent']);
		expect(agents.view('staging', T0 + 200_000).agents[0]?.silent).toBe(true);
		agents.accept(seal(frameAt(T0 + 201_000), privateKey), T0 + 201_000);
		expect(open().every((a) => a.resolved_at !== null)).toBe(true);
		// Another server's alerts are never touched.
		store
			.db()
			.prepare(
				"INSERT INTO alerts (rule, subject, level, title, detail, fired_at) VALUES ('server-disk', 'staging/app-10', 'amber', 't', 'd', 'x')",
			)
			.run();
		agents.accept(seal(frameAt(T0 + 203_000), privateKey), T0 + 203_000);
		expect(open().at(-1)).toMatchObject({ subject: 'staging/app-10', resolved_at: null });
		agents.revoke('staging', 'app-1', T0 + 204_000);
		expect(() => agents.revoke('staging', 'app-1')).toThrow('No agent for that server.');
		expect(agents.view(undefined, T0).agents).toEqual([]);
	});

	it('keeps live frames 10 minutes, 30-second points a day, then 5-minute and hourly points', () => {
		const { privateKey } = agents.enrol('staging', 'app-1', T0);
		// One frame every 30 s for 2 hours and a bit, starting on the hour.
		for (let i = 0; i <= 250; i++) {
			const at = T0 + i * 30_000;
			agents.accept(seal(frameAt(at, { seq: i }, { cpu: i % 2 ? 30 : 10 }), privateKey), at);
		}
		const now = T0 + 250 * 30_000;
		const live = agents.history('staging', 'app-1', undefined, ['cpu'], 5, now)[0];
		expect(live?.points.length).toBe(11);
		expect(agents.history('staging', 'app-1', 'api', ['mem'], 10, now)[0]?.source).toBe('container:api');
		expect(agents.history('staging', 'app-1', undefined, ['mem_used'], 10, now)[0]?.source).toBe('server');
		// Every container at once, thinned: from the live frames, then from the stored points.
		const all = agents.containers('staging', 'app-1', ['cpu', 'mem'], 10, 5, now);
		expect(all.map((l) => `${l.source} ${l.name} ${l.points.length}`)).toEqual([
			'container:api cpu 5',
			'container:api mem 5',
		]);
		expect(agents.containers('staging', 'app-1', ['cpu'], 120, 60, now)[0]?.points.length).toBe(60);
		expect(agents.containers('staging', 'web-1', ['cpu'], 5, 60, now)).toEqual([]);
		const day = agents.history('staging', 'app-1', undefined, ['cpu'], 120, now)[0];
		expect(day?.points.length).toBe(240);
		const month = agents.history('staging', 'app-1', undefined, ['cpu'], 25 * 60, now)[0];
		expect(month?.points.length).toBe(25);
		expect(month?.points[0]?.[1]).toBe(20);
		const year = agents.history('staging', 'app-1', undefined, ['cpu'], 40 * 24 * 60, now)[0];
		expect(year?.points.map((p) => p[0])).toEqual([T0, T0 + 3_600_000]);
		// Points older than their tier keeps are let go at the next 5 minutes.
		agents.accept(seal(frameAt(now + 2 * 86_400_000, { seq: 999 }), privateKey), now + 2 * 86_400_000);
		agents.accept(
			seal(frameAt(now + 2 * 86_400_000 + 600_000, { seq: 1000 }), privateKey),
			now + 2 * 86_400_000 + 600_000,
		);
		const left = store.db().prepare('SELECT COUNT(*) AS n FROM fleet_samples WHERE tier = 30').get() as {
			n: number;
		};
		expect(left.n).toBeLessThan(20);
		expect(agents.history('staging', 'web-1', undefined, ['cpu'], 5, now)[0]?.points).toEqual([]);
	});

	it('checks signatures without throwing on a broken key or signature', () => {
		const { privateKey, publicKey } = agents.enrol('staging', 'app-1', T0);
		// Enrolled, nothing sent yet: listed with no frame, and never "silent".
		expect(agents.view('staging', T0).agents[0]).toMatchObject({ frame: null, lastAt: null, silent: false });
		const env = seal(frameAt(T0), privateKey);
		expect(signedBy(env, publicKey)).toBe(true);
		expect(signedBy(env, 'not a key')).toBe(false);
		expect(signedBy({ ...env, sig: 'short' }, publicKey)).toBe(false);
	});

	it('checks for silent agents on a timer while the console runs', () => {
		vi.useFakeTimers();
		const spy = vi.spyOn(agents, 'checkSilent');
		agents.onModuleInit();
		vi.advanceTimersByTime(30_000);
		expect(spy).toHaveBeenCalledTimes(1);
		agents.onModuleDestroy();
		vi.useRealTimers();
		new AgentRegistry(store).onModuleDestroy();
	});

	it('lists the server rules as waiting until an agent is enrolled', () => {
		const alerts = new LocalAlerts(store);
		const state = () => alerts.view().rules.find((r) => r.rule === 'agent-silent');
		expect(state()).toMatchObject({ state: 'waiting', note: 'Starts once a server’s agent is enrolled.' });
		agents.enrol('staging', 'app-1', T0);
		expect(state()).toMatchObject({ state: 'ok', note: null });
	});
});

describe('the agents’ routes', () => {
	const make = () => {
		const agents = {
			accept: vi.fn(() => ({ everyMs: 2000 })),
			enrol: vi.fn(() => ({ publicKey: 'pub', privateKey: 'priv' })),
			revoke: vi.fn(),
			view: vi.fn(() => ({ agents: [], everyMs: 30_000 })),
			history: vi.fn(() => []),
			containers: vi.fn(() => []),
		};
		const lock = { confirm: vi.fn() };
		const store = { audit: vi.fn() };
		return { c: new AgentsController(agents as never, lock as never, store as never), agents, lock, store };
	};
	const req = { headers: { 'x-console-session': 's' } };

	it('takes frames, enrols and revokes with the PIN, and reads agents and history', () => {
		const { c, agents, lock, store } = make();
		expect(c.frames({ frame: '{}', sig: 'x' })).toEqual({ everyMs: 2000 });
		expect(() => c.frames({ frame: 1 })).toThrow();
		const body = { environment: 'staging', server: 'app-1', pin: '135790' };
		expect(c.enrol(req, body)).toEqual({
			environment: 'staging',
			server: 'app-1',
			publicKey: 'pub',
			privateKey: 'priv',
		});
		expect(lock.confirm).toHaveBeenCalledWith('s', '135790', 'enrol a server agent');
		expect(() => c.enrol(req, { ...body, server: '../etc' })).toThrow();
		expect(c.revoke(req, body)).toEqual({ revoked: true });
		expect(store.audit.mock.calls.map((call) => call[1])).toEqual(['agent-enrolled', 'agent-revoked']);
		c.view();
		c.view('staging');
		expect(agents.view.mock.calls).toEqual([[undefined], ['staging']]);
		expect(() => c.view('Bad Name')).toThrow();
		c.history({ environment: 'staging', server: 'app-1', names: 'cpu,mem_used', minutes: '60' });
		c.history({ environment: 'staging', server: 'app-1', container: 'api', names: 'cpu', minutes: '5' });
		expect(agents.history.mock.calls).toEqual([
			['staging', 'app-1', undefined, ['cpu', 'mem_used'], 60],
			['staging', 'app-1', 'api', ['cpu'], 5],
		]);
		expect(() => c.history({ environment: 'staging', server: 'app-1', names: 'a;b', minutes: '5' })).toThrow();
		c.containersHistory({ environment: 'staging', server: 'app-1', names: 'cpu,mem', minutes: '60', points: '60' });
		expect(agents.containers).toHaveBeenCalledWith('staging', 'app-1', ['cpu', 'mem'], 60, 60);
		expect(() =>
			c.containersHistory({ environment: 'staging', server: 'app-1', names: 'cpu', minutes: '60', points: '1' }),
		).toThrow();
	});
});
