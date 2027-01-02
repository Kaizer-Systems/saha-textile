import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRegistry, signedBy } from './agent-registry.js';
import { AgentsController } from './agents.controller.js';
import { frameFindings, frameRows, freshMemory, silentFinding, watchFindings, withClockNote } from './fleet-rules.js';
import { LocalAlerts } from '../local/local-alerts.js';
import { ConsoleStore } from '../store/console-store.js';

import type { AgentContainer, AgentEnvelope, AgentFrame, AlertsView } from '@saha-textile/release-console-contracts';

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
type WatchRow = NonNullable<NonNullable<NonNullable<AgentFrame['scaler']>['watchers']>['servers'][number]>;
const watchRow = (server: string, over: Partial<WatchRow> = {}): WatchRow => ({
	server,
	parts: ['shop', 'api'],
	rotation: 'in',
	verdict: 'well',
	note: '',
	views: { 'app-1': { ok: true, since: '2026-12-05T09:59:00Z', detail: '4 ms', fresh: true } },
	...over,
});
/** A frame whose scaler sends the servers' health watchers' matrix (R3-E d). */
const watched = (ms: number, rows: WatchRow[] | null, over: Partial<AgentFrame> = {}): AgentFrame =>
	frameAt(ms, {
		scaler: {
			at: new Date(ms).toISOString(),
			busy: false,
			parts: Object.fromEntries(
				['shop', 'api', 'admin', 'worker'].map((p) => [
					p,
					{ mode: 'off', running: 1, inTraffic: 1, lastDecision: null },
				]),
			) as NonNullable<AgentFrame['scaler']>['parts'],
			out: [],
			alerts: [],
			watchers: rows === null ? null : { at: new Date(ms).toISOString(), self: 'app-1', servers: rows },
		},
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

	it('warns when its clock is over 500 ms slow or fast, in chrony’s words (F-TIME)', () => {
		const mem = freshMemory();
		const clock = (offsetMs: number | null, more: Partial<NonNullable<AgentFrame['clock']>> = {}) =>
			frameAt(T0, { clock: { offsetMs, stratum: 3, leap: 'Normal', at: '2026-12-05T09:59:00Z', ...more } });
		expect(frameFindings(clock(-612.5), mem, T0)).toEqual([
			{
				rule: 'server-clock',
				subject: 'staging/app-1',
				level: 'amber',
				title: 'app-1’s clock is 613 ms fast',
				detail: 'chrony’s offset at 15:29 India time, stratum 3, normal. Alert past 500 ms either way.',
			},
		]);
		expect(frameFindings(clock(1800, { stratum: null, leap: null }), mem, T0)[0]).toMatchObject({
			title: 'app-1’s clock is 1,800 ms slow',
			detail: 'chrony’s offset at 15:29 India time. Alert past 500 ms either way.',
		});
		expect(frameFindings(clock(500), mem, T0)).toEqual([]);
		expect(frameFindings(clock(-500), mem, T0)).toEqual([]);
		// An older agent sends no clock at all: that is no fault of this server.
		expect(frameFindings(frameAt(T0), mem, T0 + 60 * 60_000)).toEqual([]);
	});

	it.each<[string, Partial<AgentFrame>, string, RegExp]>([
		['no clock file', { clockGap: 'missing' }, 'app-1’s clock is not reported', /finds no status\/clock\.json/],
		[
			'a file that is not its shape',
			{ clockGap: 'unreadable' },
			'app-1’s clock is not reported',
			/is not what the server writes/,
		],
		[
			'a chrony that does not answer',
			{ clock: { offsetMs: null, stratum: null, leap: null, at: '2026-12-05T09:59:00Z' } },
			'chrony does not answer on app-1',
			/^Asked at 15:29 India time\. Nothing is known to keep/,
		],
		[
			'a chrony before its first sync, whose offset reads a perfect 0',
			{ clock: { offsetMs: 0, stratum: 0, leap: 'Not synchronised', at: '2026-12-05T09:59:00Z' } },
			'app-1’s clock follows no time server',
			/had no time server’s answer at 15:29 India time/,
		],
		[
			'stratum 0',
			{ clock: { offsetMs: 0, stratum: 0, leap: null, at: '2026-12-05T09:59:00Z' } },
			'app-1’s clock follows no time server',
			/nothing corrects this clock/,
		],
		[
			'stratum 16, even with an offset past the limit',
			{ clock: { offsetMs: 9000, stratum: 16, leap: 'Normal', at: '2026-12-05T09:59:00Z' } },
			'app-1’s clock follows no time server',
			/nothing corrects this clock/,
		],
	])('never takes silence for a clock that is right: %s, once it lasts 3 minutes', (_what, over, title, detail) => {
		const mem = freshMemory();
		const quiet = frameAt(T0, over);
		expect(frameFindings(quiet, mem, T0)).toEqual([]);
		expect(frameFindings(quiet, mem, T0 + 3 * 60_000 - 1)).toEqual([]);
		expect(frameFindings(quiet, mem, T0 + 3 * 60_000)).toEqual([
			{
				rule: 'server-clock',
				subject: 'staging/app-1',
				level: 'amber',
				title,
				detail: expect.stringMatching(detail),
			},
		]);
		// chrony answers again: over at once, and the next silence is counted from its own start.
		const well = frameAt(T0, {
			clock: { offsetMs: 0.2, stratum: 3, leap: 'Normal', at: '2026-12-05T09:59:00Z' },
		});
		expect(frameFindings(well, mem, T0 + 4 * 60_000)).toEqual([]);
		expect(frameFindings(quiet, mem, T0 + 5 * 60_000)).toEqual([]);
	});

	it('warns at once when the clock’s report has stopped: over 5 minutes old by the server’s own time, or undated', () => {
		const from = (at: string) =>
			frameFindings(
				frameAt(T0, { clock: { offsetMs: 0.1, stratum: 3, leap: 'Normal', at } }),
				freshMemory(),
				// The console's own clock says nothing about the report's age.
				T0 + 90 * 60_000,
			);
		expect(from(new Date(T0 - 5 * 60_000).toISOString())).toEqual([]);
		expect(from(new Date(T0 - 5 * 60_000 - 1000).toISOString())).toEqual([
			{
				rule: 'server-clock',
				subject: 'staging/app-1',
				level: 'amber',
				title: 'app-1’s clock report has stopped',
				detail: expect.stringMatching(
					/^status\/clock\.json was last written at \d\d:\d\d India time; the server writes it every minute\.$/,
				),
			},
		]);
		expect(from('yesterday')[0]?.title).toBe('app-1’s clock report has stopped');
	});

	it('says which servers have not reported their clock yet, and waits while none has', () => {
		const clock = { offsetMs: 0, stratum: 3, leap: 'Normal', at: '2026-12-05T09:59:00Z' };
		const view = (state: 'ok' | 'firing'): AlertsView => ({
			checkedAt: null,
			firing: [],
			recent: [],
			rules: (['server-disk', 'server-clock'] as const).map((rule) => ({
				rule,
				label: rule,
				watches: '',
				firesWhen: '',
				sendsTo: '',
				state,
				note: null,
			})),
		});
		const old = frameAt(T0);
		const row = (v: AlertsView) => v.rules.map((r) => [r.rule, r.state, r.note]);
		const note = 'not reported yet by staging/app-1: an older agent, which the next release updates';
		// Nobody to read, or everybody reports (a clock, or why there is none): the list as it is.
		for (const frames of [[], [frameAt(T0, { clock }), frameAt(T0, { clockGap: 'missing' })]]) {
			const as = view('ok');
			expect(withClockNote(as, frames)).toBe(as);
		}
		expect(row(withClockNote(view('ok'), [old]))).toEqual([
			['server-disk', 'ok', null],
			['server-clock', 'waiting', note],
		]);
		expect(row(withClockNote(view('ok'), [old, frameAt(T0, { server: 'db-1', clock })]))[1]).toEqual([
			'server-clock',
			'ok',
			note,
		]);
		expect(row(withClockNote(view('firing'), [old]))[1]).toEqual(['server-clock', 'firing', note]);
	});

	it('reads the watchers’ matrix: a server they took out, an unwell one kept in, and none for one taken out by you', () => {
		expect(watchFindings(frameAt(T0))).toBeNull();
		expect(watchFindings(watched(T0, null))).toBeNull();
		expect(
			watchFindings(
				watched(T0, [
					watchRow('app-1'),
					watchRow('app-2', { rotation: 'out', verdict: 'unwell', note: 'no answer in 3 s' }),
					watchRow('app-3', { verdict: 'kept' }),
					watchRow('app-4', { rotation: 'out' }),
				]),
			),
		).toEqual([
			{
				rule: 'server-out',
				subject: 'staging/app-2',
				level: 'amber',
				title: 'app-2 is out of Cloudflare’s rotation',
				detail: 'Two watchers saw its ready address fail. no answer in 3 s It goes back by itself once two see it healthy for a minute.',
			},
			{
				rule: 'server-kept',
				subject: 'staging/app-3',
				level: 'amber',
				title: 'app-3 is unwell but kept in the rotation',
				detail: 'Two watchers saw it fail, but it holds a name’s last address, which is never removed.',
			},
		]);
	});

	it('reads nothing new from a matrix its watcher could not refresh, or dated ahead of the frame past clock skew', () => {
		const out = [watchRow('app-2', { rotation: 'out', verdict: 'unwell' })];
		const matrixAt = (ms: number) => {
			const frame = watched(T0, out);
			const scaler = frame.scaler as NonNullable<AgentFrame['scaler']>;
			scaler.watchers = {
				...(scaler.watchers as NonNullable<typeof scaler.watchers>),
				at: new Date(T0 + ms).toISOString(),
			};
			return watchFindings(frame);
		};
		expect(matrixAt(5_000)).toHaveLength(1);
		expect(matrixAt(5_001)).toBeNull();
		expect(matrixAt(-60_000)).toHaveLength(1);
		expect(matrixAt(-60_001)).toBeNull();
		const garbage = watched(T0, out);
		(garbage.scaler as NonNullable<AgentFrame['scaler']>).watchers = {
			at: 'garbage',
			self: 'app-1',
			servers: out,
		} as never;
		expect(watchFindings(garbage)).toBeNull();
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
			level: 'amber',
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
			level: 'amber',
			title: 'app-1’s agent is silent',
			detail: expect.stringContaining('since 15:30 India time'),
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
		expect(agents.accept(seal(frameAt(T0), privateKey), T0)).toEqual({ seq: 0, everyMs: 30_000 });
		// Asking for the agents (Fleet open) makes them send every 2 s for a while.
		const seen = agents.view('staging', T0 + 1000);
		expect(seen.everyMs).toBe(2000);
		expect(seen.agents[0]).toMatchObject({ server: 'app-1', lastAt: frameAt(T0).at, silent: false });
		expect(seen.agents[0]?.frame?.containers[0]?.name).toBe('api');
		expect(agents.accept(seal(frameAt(T0 + 2000, { seq: 1 }), privateKey), T0 + 2000)).toEqual({
			seq: 1,
			everyMs: 2000,
		});
		expect(agents.view('production', T0).agents).toEqual([]);
		expect(agents.view(undefined, T0 + 60_000).agents).toHaveLength(1);
		expect(agents.pace(T0 + 80_000)).toBe(30_000);

		expect(() => agents.accept({ frame: 'not json', sig: '' }, T0)).toThrow('Not a frame.');
		expect(() => agents.accept({ frame: '{"v":2}', sig: '' }, T0)).toThrow('Not a frame.');
		// A server with no agent linked here: "not now", so the agent keeps the frame for a console that knows it.
		expect(() => agents.accept(seal(frameAt(T0 + 3000, { server: 'web-1' }), privateKey), T0 + 3000)).toThrow(
			'No agent is linked here for that server.',
		);
		const forged = { ...seal(frameAt(T0 + 3000), privateKey), frame: JSON.stringify(frameAt(T0 + 3001)) };
		expect(() => agents.accept(forged, T0 + 3000)).toThrow('Refused.');
		expect(() => agents.accept(seal(frameAt(T0 + 2000), privateKey), T0 + 3000)).toThrow('not newer');
		// Up to 2 minutes ahead and 15 minutes behind (a buffer sent after an outage), never older than the last.
		expect(() => agents.accept(seal(frameAt(T0 + 200_000), privateKey), T0 + 3000)).toThrow('clock is off');
		expect(() => agents.accept(seal(frameAt(T0 - 16 * 60_000), privateKey), T0 + 3000)).toThrow('clock is off');
		expect(() => agents.accept(seal(frameAt(T0 - 200_000), privateKey), T0 + 3000)).toThrow('not newer');
		expect(() => agents.accept(seal({ ...frameAt(T0), at: 'whenever' }, privateKey), T0)).toThrow('clock is off');

		// Enrolling again replaces the key: the old one stops working, the new one starts fresh.
		const again = agents.enrol('staging', 'app-1', T0 + 4000);
		expect(() => agents.accept(seal(frameAt(T0 + 99_000), privateKey), T0 + 100_000)).toThrow('Refused.');
		// A new key starts with no last frame, so an earlier clock reading is taken too.
		expect(agents.accept(seal(frameAt(T0 + 1000), again.privateKey), T0 + 100_000).everyMs).toBe(30_000);
	});

	it('raises the watchers’ alerts for the environment from any server’s frame, ends them when the server is back', () => {
		const a = agents.enrol('staging', 'app-1', T0);
		const b = agents.enrol('staging', 'app-2', T0);
		const out = watchRow('app-3', { rotation: 'out', verdict: 'unwell' });
		agents.accept(seal(watched(T0, [watchRow('app-1'), out]), a.privateKey), T0);
		expect(open()).toEqual([{ rule: 'server-out', subject: 'staging/app-3', resolved_at: null }]);
		// Another server's frame says the same: still one alert. Its own frame's rules leave the watchers' alone.
		agents.accept(seal(watched(T0 + 1000, [out], { server: 'app-2' }), b.privateKey), T0 + 1000);
		agents.accept(seal(watched(T0 + 2000, [out]), a.privateKey), T0 + 2000);
		expect(open()).toHaveLength(1);
		// A frame without the matrix (an older agent) changes nothing.
		agents.accept(seal(frameAt(T0 + 3000, { server: 'app-2' }), b.privateKey), T0 + 3000);
		expect(open()[0]?.resolved_at).toBeNull();
		// Back in (server-back): the alert ends; kept in on a name's last address raises its own.
		agents.accept(
			seal(watched(T0 + 4000, [watchRow('app-3', { verdict: 'kept' })], { server: 'app-2' }), b.privateKey),
			T0 + 4000,
		);
		expect(open()).toEqual([
			{ rule: 'server-out', subject: 'staging/app-3', resolved_at: new Date(T0 + 4000).toISOString() },
			{ rule: 'server-kept', subject: 'staging/app-3', resolved_at: null },
		]);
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
		// Two hours of frames are about 600 commits, and each one waits for the disk to have it: seconds on a slow
		// disk. This case is about which points are kept, not what outlasts a power cut, so its database does not wait.
		store.db().exec('PRAGMA synchronous = OFF');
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
		vi.advanceTimersByTime(5_000);
		expect(spy).toHaveBeenCalledTimes(1);
		agents.onModuleDestroy();
		vi.useRealTimers();
		new AgentRegistry(store).onModuleDestroy();
	});

	it('tells listeners of each frame taken and of every change of pace', () => {
		const { privateKey } = agents.enrol('staging', 'app-1', T0);
		const frames: string[] = [];
		const paces: number[] = [];
		const offFrame = agents.onFrame((e) => frames.push(e));
		const offPace = agents.onPace((p) => paces.push(p));
		agents.accept(seal(frameAt(T0), privateKey), T0);
		expect(frames).toEqual(['staging']);
		// A browser opens the stream: fast until the last one closes; a second close changes nothing.
		const close = agents.watch(T0);
		const other = agents.watch(T0);
		expect(agents.pace(T0 + 60_000)).toBe(2000);
		close();
		close();
		expect(agents.pace(T0 + 60_000)).toBe(2000);
		other();
		agents.view(undefined, T0 + 100_000);
		agents.tick(T0 + 200_000);
		expect(paces).toEqual([2000, 30_000, 2000, 30_000]);
		offFrame();
		offPace();
		agents.accept(seal(frameAt(T0 + 1000), privateKey), T0 + 1000);
		expect(frames).toEqual(['staging']);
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
	const req = { headers: { 'x-console-session': 's' } };
	const VIEW = { agents: [], everyMs: 30_000 };
	const make = (over: { remote?: boolean; source?: 'infisical' | 'file' } = {}) => {
		const agents = {
			accept: vi.fn(() => ({ seq: 3, everyMs: 2000 })),
			enrol: vi.fn(() => ({ publicKey: 'pub', privateKey: 'priv' })),
			pin: vi.fn(),
			revoke: vi.fn(),
			view: vi.fn(() => VIEW),
			history: vi.fn(() => []),
			containers: vi.fn(() => []),
			watch: vi.fn(() => () => undefined),
			onFrame: vi.fn(() => () => undefined),
		};
		const lock = { confirm: vi.fn() };
		const store = { audit: vi.fn(), step: (work: () => unknown) => work() };
		const runner = { call: vi.fn(async () => ({ publicKey: 'made-on-the-mac', folder: '/servers/app-1' })) };
		const repo = {
			name: 'shop',
			secrets: [{ id: 'sec-1', vendor: 'infisical' }],
			environments: [
				{
					name: 'staging',
					secretsId: over.source === 'file' ? null : 'sec-1',
					secretsPath: 'Saha Textile Staging/staging',
				},
			],
		};
		const projects = { repository: vi.fn(() => ({ repo })) };
		const remote = {
			enabled: () => over.remote === true,
			get: vi.fn(async (path: string) => (path === '/api/agents' ? VIEW : [])),
		};
		const c = new AgentsController(
			agents as never,
			lock as never,
			store as never,
			runner as never,
			projects as never,
			remote as never,
		);
		return { c, agents, lock, store, runner, projects, remote };
	};
	/** A stream's reply: what it wrote, and its close. */
	const streamReply = () => {
		const written: string[] = [];
		let close: () => void = () => undefined;
		const head = vi.fn();
		const reply = {
			hijack: vi.fn(),
			raw: {
				writeHead: head,
				write: (t: string) => written.push(t),
				on: (_e: string, cb: () => void) => (close = cb),
			},
		};
		return { reply, written, head, close: () => close() };
	};

	it('streams the environment’s agents now and at each of its frames, with a beat, until closed', () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let frame: (e: string) => void = () => undefined;
		const unwatch = vi.fn();
		const { c, agents } = make();
		agents.view.mockReturnValue({ agents: [], everyMs: 2000 });
		agents.watch.mockReturnValue(unwatch);
		agents.onFrame.mockImplementation(((cb: (e: string) => void) => {
			frame = cb;
			return () => undefined;
		}) as never);
		const s = streamReply();
		c.stream({ headers: { origin: 'http://localhost:4400' } }, 'staging', s.reply as never);
		expect(s.reply.hijack).toHaveBeenCalled();
		expect(s.head.mock.calls[0]?.[1]).toMatchObject({
			'content-type': 'text/event-stream; charset=utf-8',
			'access-control-allow-origin': 'http://localhost:4400',
		});
		frame('staging');
		frame('production');
		vi.advanceTimersByTime(25_000);
		expect(s.written).toEqual([
			'event: agents\ndata: {"agents":[],"everyMs":2000}\n\n',
			'event: agents\ndata: {"agents":[],"everyMs":2000}\n\n',
			': beat\n\n',
		]);
		s.close();
		expect(unwatch).toHaveBeenCalled();
		vi.advanceTimersByTime(25_000);
		expect(s.written).toHaveLength(3);
		// Every environment, from a page the console does not serve: no CORS header for it.
		const all = streamReply();
		c.stream({ headers: { origin: 'https://elsewhere.example' } }, undefined, all.reply as never);
		frame('production');
		expect(all.written).toHaveLength(2);
		expect(all.head.mock.calls[0]?.[1]).not.toHaveProperty('access-control-allow-origin');
		expect(() => c.stream({ headers: {} }, 'Bad Name', streamReply().reply as never)).toThrow();
		vi.useRealTimers();
	});

	it('streams Fleet read from the console on its server every 2 s, and says when it did not answer', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const { c, remote } = make({ remote: true });
		const s = streamReply();
		c.stream({ headers: {} }, 'staging', s.reply as never);
		await vi.waitFor(() => expect(s.written).toHaveLength(1));
		remote.get.mockRejectedValueOnce(new Error('down'));
		vi.advanceTimersByTime(2_000);
		await vi.waitFor(() => expect(s.written.at(-1)).toBe(': the server console did not answer\n\n'));
		s.close();
		vi.advanceTimersByTime(30_000);
		expect(s.written).toHaveLength(2);
		vi.useRealTimers();
	});

	it('links an agent with its key saved in Infisical, or shown once, and revokes it, each with the PIN', async () => {
		const { c, agents, lock, store, runner } = make();
		const body = { environment: 'staging', server: 'app-1', pin: '135790', projectId: 'p1', repositoryId: 'shop' };
		expect(await c.enrol(req, body)).toEqual({
			environment: 'staging',
			server: 'app-1',
			publicKey: 'made-on-the-mac',
			privateKey: null,
			savedIn: '/servers/app-1/AGENT_KEY',
		});
		expect(runner.call).toHaveBeenCalledWith(
			'POST',
			'/agent-key',
			{ place: expect.anything(), server: 'app-1' },
			190_000,
		);
		expect(agents.pin).toHaveBeenCalledWith('staging', 'app-1', 'made-on-the-mac');
		expect(lock.confirm).toHaveBeenCalledWith('s', '135790', 'link a server agent');
		expect(await c.enrol(req, { ...body, keyTo: 'show' })).toEqual({
			environment: 'staging',
			server: 'app-1',
			publicKey: 'pub',
			privateKey: 'priv',
			savedIn: null,
		});
		await expect(c.enrol(req, { ...body, projectId: undefined })).rejects.toThrow(
			'Name the project and repository',
		);
		await expect(c.enrol(req, { ...body, server: '../etc' })).rejects.toThrow();
		expect(c.revoke(req, body)).toEqual({ revoked: true });
		expect(store.audit.mock.calls.map((call) => [call[1], call[2]])).toEqual([
			['agent-enrolled', 'staging/app-1 · key saved in Infisical /servers/app-1/AGENT_KEY'],
			['agent-enrolled', 'staging/app-1 · key shown once'],
			['agent-revoked', 'staging/app-1'],
		]);
		const file = make({ source: 'file' });
		await expect(file.c.enrol(req, body)).rejects.toThrow('can only be shown once');
	});

	it('on its server saves the key with its own identity only when it may write /servers, else says On the Mac only', async () => {
		const body = { environment: 'staging', server: 'app-1', pin: '135790', projectId: 'p1', repositoryId: 'shop' };
		const server = { mode: 'server' };
		const writes = (may: boolean) => ({
			writesServers: () => may,
			writeServerSecret: vi.fn(async () => ({ folder: '/servers/app-1' })),
		});
		const planner = {
			infisicalPlace: vi.fn(async (env: string) =>
				env === 'staging'
					? { project: 'Saha Textile Staging', projectId: 'example-staging', environment: 'staging' }
					: null,
			),
		};
		const onServer = (identity: unknown, plan: unknown = planner) => {
			const m = make();
			const c = new AgentsController(
				m.agents as never,
				m.lock as never,
				m.store as never,
				m.runner as never,
				m.projects as never,
				m.remote as never,
				server as never,
				identity as never,
				plan as never,
			);
			return { ...m, c };
		};
		// Infisical Free: Viewer only, or no identity at all, or no name list here.
		for (const [identity, plan] of [[writes(false)], [undefined], [writes(true), null]] as const) {
			const m = onServer(identity, plan);
			await expect(m.c.enrol(req, body)).rejects.toMatchObject({
				status: 409,
				message: expect.stringMatching(/^On the Mac only: /),
			});
			expect(m.runner.call).not.toHaveBeenCalled();
			expect(m.agents.pin).not.toHaveBeenCalled();
		}
		const identity = writes(true);
		const m = onServer(identity);
		const linked = await m.c.enrol(req, body);
		expect(linked).toMatchObject({ privateKey: null, savedIn: '/servers/app-1/AGENT_KEY' });
		const [place, name, key, value] = identity.writeServerSecret.mock.calls[0] as unknown as [
			unknown,
			string,
			string,
			string,
		];
		expect([place, name, key]).toEqual([
			{ projectId: 'example-staging', environment: 'staging' },
			'app-1',
			'AGENT_KEY',
		]);
		// The private half went to Infisical alone; the public half is pinned and answered.
		expect(value).not.toBe(linked.publicKey);
		expect(m.agents.pin).toHaveBeenCalledWith('staging', 'app-1', linked.publicKey);
		expect(m.runner.call).not.toHaveBeenCalled();
		// The name list must name the repository's own place for the environment.
		const elsewhere = onServer(writes(true), { infisicalPlace: async () => null });
		await expect(elsewhere.c.enrol(req, body)).rejects.toThrow('has no project Saha Textile Staging · staging');
		const other = onServer(writes(true), {
			infisicalPlace: async () => ({ project: 'Saha Textile Staging', projectId: 'x', environment: 'prod' }),
		});
		await expect(other.c.enrol(req, body)).rejects.toMatchObject({ status: 409 });
	});

	it('reads agents and history here, or from the console on its server, which also links and revokes them', async () => {
		const { c, agents } = make();
		expect(c.frames({ frame: '{}', sig: 'x' })).toEqual({ everyMs: 2000 });
		expect(() => c.frames({ frame: 1 })).toThrow();
		await c.view();
		await c.view('staging');
		expect(agents.view.mock.calls).toEqual([[undefined], ['staging']]);
		await expect(c.view('Bad Name')).rejects.toThrow();
		await c.history({ environment: 'staging', server: 'app-1', names: 'cpu,mem_used', minutes: '60' });
		await c.history({ environment: 'staging', server: 'app-1', container: 'api', names: 'cpu', minutes: '5' });
		expect(agents.history.mock.calls).toEqual([
			['staging', 'app-1', undefined, ['cpu', 'mem_used'], 60],
			['staging', 'app-1', 'api', ['cpu'], 5],
		]);
		await expect(
			c.history({ environment: 'staging', server: 'app-1', names: 'a;b', minutes: '5' }),
		).rejects.toThrow();
		await c.containersHistory({
			environment: 'staging',
			server: 'app-1',
			names: 'cpu,mem',
			minutes: '60',
			points: '60',
		});
		expect(agents.containers).toHaveBeenCalledWith('staging', 'app-1', ['cpu', 'mem'], 60, 60);
		await expect(
			c.containersHistory({ environment: 'staging', server: 'app-1', names: 'cpu', minutes: '60', points: '1' }),
		).rejects.toThrow();
		const far = make({ remote: true });
		expect(await far.c.view('staging')).toEqual(VIEW);
		expect(await far.c.view()).toEqual(VIEW);
		await far.c.history({ environment: 'staging', server: 'app-1', names: 'cpu', minutes: '5' });
		await far.c.containersHistory({
			environment: 'staging',
			server: 'app-1',
			names: 'cpu',
			minutes: '5',
			points: '9',
		});
		expect(far.remote.get.mock.calls).toEqual([
			['/api/agents', { environment: 'staging' }],
			['/api/agents', {}],
			['/api/agents/history', { environment: 'staging', server: 'app-1', names: 'cpu', minutes: '5' }],
			[
				'/api/agents/history/containers',
				{ environment: 'staging', server: 'app-1', names: 'cpu', minutes: '5', points: '9' },
			],
		]);
		const body = { environment: 'staging', server: 'app-1', pin: '135790' };
		await expect(far.c.enrol(req, body)).rejects.toThrow('linked in the console on its own server');
		expect(() => far.c.revoke(req, body)).toThrow('revoked in the console on its own server');
		expect(far.agents.view).not.toHaveBeenCalled();
	});
});
