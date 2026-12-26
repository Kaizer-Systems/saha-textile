import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
	OPS_WATCH_KEPT_MS,
	OpsWatchClaim,
	OpsWatchReport,
	OpsWatchRotated,
	OpsWatchState,
} from '@saha-textile/contracts';
import { scalerStateSchema, watchMatrixSchema } from '@saha-textile/release-console-contracts/scaler';
import { afterEach, describe, expect, it } from 'vitest';

import { EdgeFigures } from './edge.js';
import { type Io, diskIo } from './io.js';
import { OpsReader } from './ops.js';
import { RequestDesk } from './requests.js';
import { Scaler } from './scaler.js';
import { pathsOf } from './settings.js';
import { SystemReader } from './system.js';
import { RETRY_AFTER_MS, WATCH_EVERY_MS, WatchClient, Watcher, watchStateSchema } from './watch.js';

const OPS = 'http://api:4000';
const OPS_TOKEN = 'o'.repeat(32);
const START = Date.parse('2026-12-19T06:00:00Z');

interface Clock {
	now: number;
}

/**
 * The operations address's watcher routes as the API answers them (apps/api/src/ops/ops-watch.service.ts), kept in
 * memory: reports on its clock and answered for as long as the API keeps them, rotations, and one claim per server that lapses
 * after 2 minutes and is the same holder's again at once. Every body is checked against the API's contracts.
 */
function opsApi(clock: Clock) {
	const api = {
		down: false,
		reports: new Map<string, { at: number } & OpsWatchReport>(),
		rotation: new Map<string, { state: 'in' | 'out'; by: string; at: number }>(),
		claims: new Map<string, { holder: string; token: string; until: number }>(),
		calls: [] as string[],
		/** Which server each caller said it was, by the watcher whose report it sent. */
		named: new Map<string, string | null>(),
		fetch: (async () => new Response()) as typeof fetch,
	};
	let tokens = 0;
	const iso = (ms: number) => new Date(ms).toISOString();
	api.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		if (api.down) throw new TypeError('fetch failed');
		const url = new URL(String(input));
		const method = init?.method ?? 'GET';
		expect(url.origin).toBe(OPS);
		expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${OPS_TOKEN}`);
		api.calls.push(`${method} ${url.pathname}`);
		const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
		const [, , , server = '', action] = url.pathname.split('/');
		if (method === 'GET') {
			const state = OpsWatchState.parse({
				at: iso(clock.now),
				watchers: [...api.reports]
					.filter(([, report]) => clock.now - report.at <= OPS_WATCH_KEPT_MS)
					.map(([watcher, report]) => ({
						watcher,
						at: iso(report.at),
						self: report.self,
						views: report.views,
					})),
				rotation: [...api.rotation].map(([name, entry]) => ({ server: name, ...entry, at: iso(entry.at) })),
			});
			return Response.json(state);
		}
		if (method === 'PUT') {
			api.named.set(server, new Headers(init?.headers).get('x-ops-server'));
			api.reports.set(server, { at: clock.now, ...OpsWatchReport.parse(body) });
			return new Response(null, { status: 204 });
		}
		const held = api.claims.get(server);
		const live = held && held.until > clock.now ? held : null;
		if (action === 'claim') {
			const claim = OpsWatchClaim.parse(body);
			const holder = `${claim.watcher}|${claim.direction}`;
			if (live && live.holder !== holder)
				return Response.json({ holder: live.holder.split('|')[0], until: iso(live.until) }, { status: 409 });
			const lease = { holder, token: `claim-${++tokens}`, until: clock.now + 120_000 };
			api.claims.set(server, lease);
			return Response.json({ token: lease.token, until: iso(lease.until) });
		}
		const rotated = OpsWatchRotated.parse(body);
		if (live?.token !== rotated.token) return Response.json({ holder: null, until: null }, { status: 409 });
		api.rotation.set(server, { state: rotated.state, by: rotated.watcher, at: clock.now });
		api.claims.delete(server);
		return new Response(null, { status: 204 });
	}) as typeof fetch;
	return api;
}

interface StandInServer {
	name: string;
	privateAddress: string;
	publicAddress: string;
	parts: Array<'shop' | 'api' | 'admin'>;
}

const SERVERS: StandInServer[] = [
	{ name: 'web-1', privateAddress: '10.10.0.1', publicAddress: '203.0.113.1', parts: ['shop', 'api', 'admin'] },
	{ name: 'web-2', privateAddress: '10.10.0.2', publicAddress: '203.0.113.2', parts: ['shop', 'api', 'admin'] },
	{ name: 'db-1', privateAddress: '10.10.0.3', publicAddress: '203.0.113.3', parts: [] },
];

/** The edges' `/ready/<part>` on the private network: a server in `unwell` answers 503, one in `silent` nothing. */
function network() {
	const net = { unwell: new Set<string>(), silent: new Set<string>(), cut: new Set<string>() };
	const nameOf = (address: string) => SERVERS.find((server) => server.privateAddress === address)?.name ?? address;
	const from = (watcher: string) =>
		(async (input: string | URL | Request) => {
			const url = new URL(String(input));
			expect(url.port).toBe('8091');
			expect(url.pathname).toMatch(/^\/ready\/(shop|api|admin)$/);
			const to = nameOf(url.hostname);
			if (net.silent.has(to)) throw new TypeError('connect ECONNREFUSED');
			if (net.unwell.has(to) || net.cut.has(`${watcher}>${to}`))
				return new Response('not ready', { status: 503 });
			return new Response('ok');
		}) as typeof fetch;
	return { ...net, from };
}

function memoryIo(files: Record<string, string> = {}): Io & { files: Record<string, string> } {
	return {
		files,
		read: async (path) => files[path] ?? null,
		write: async (path, text) => void (files[path] = text),
		append: async (path, text) => void (files[path] = (files[path] ?? '') + text),
		list: async (dir) =>
			Object.keys(files)
				.filter((path) => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/'))
				.map((path) => path.slice(dir.length + 1)),
		remove: async (path) => void delete files[path],
	};
}

const selfFile = (server: StandInServer | null, over: Record<string, unknown> = {}) =>
	JSON.stringify({
		server: server?.name ?? null,
		privateAddress: server?.privateAddress ?? null,
		publicAddress: server?.publicAddress ?? null,
		parts: server?.parts ?? [],
		...over,
	});

/** Three servers' watchers on one operations address, each with its own desk (the host helper answered by hand). */
function fleet(
	options: { servers?: StandInServer[]; self?: Record<string, string>; skew?: Record<string, number> } = {},
) {
	const clock: Clock = { now: START };
	const api = opsApi(clock);
	const net = network();
	const servers = options.servers ?? SERVERS;
	const members = servers.map((server) => {
		const io = memoryIo({ '/h/self.json': options.self?.[server.name] ?? selfFile(server) });
		// This server's own clock, as wrong as the test says.
		const own = () => clock.now + (options.skew?.[server.name] ?? 0);
		const desk = new RequestDesk(io, { requests: '/r', results: '/h/results' }, own);
		const alerts: Array<{ kind: string; server?: string; text: string }> = [];
		const activity: string[] = [];
		const watcher = new Watcher({
			io,
			selfPath: '/h/self.json',
			client: new WatchClient(OPS, OPS_TOKEN, api.fetch, async () => server.name),
			desk,
			fetch: net.from(server.name),
			now: own,
			alert: (alert) => void alerts.push({ kind: alert.kind, server: alert.server, text: alert.text }),
			activity: async (entry) => void activity.push(entry.text),
		});
		/** The requests this server's host helper has not answered. */
		const requests = () =>
			Object.entries(io.files)
				.filter(([path]) => path.startsWith('/r/'))
				.map(([, text]) => JSON.parse(text) as Record<string, unknown>);
		/** This server's host helper answers its requests; the scaler passes the outcomes to its watcher. */
		const answer = async (outcome: 'done' | 'refused' | 'failed', detail: string) => {
			for (const [path, text] of Object.entries(io.files).filter(([name]) => name.startsWith('/r/'))) {
				const { id } = JSON.parse(text) as { id: string };
				io.files[`/h/results/${id}.json`] = JSON.stringify({
					id,
					at: new Date(clock.now).toISOString(),
					outcome,
					detail,
				});
				delete io.files[path];
			}
			for (const { request, result } of await desk.collect())
				if (request.word === 'rotation') await watcher.outcome(request, result);
		};
		return { server, io, watcher, alerts, activity, requests, answer };
	});
	const by = (name: string) => members.find((member) => member.server.name === name) as (typeof members)[number];
	/** One round on every server, then 10 s pass. */
	const round = async (times = 1) => {
		for (let i = 0; i < times; i++) {
			for (const member of members) await member.watcher.tick();
			clock.now += WATCH_EVERY_MS;
		}
	};
	const row = (watcher: string, server: string) =>
		by(watcher)
			.watcher.matrix()
			?.servers.find((item) => item.server === server);
	return { clock, api, net, members, by, round, row, requests: () => members.flatMap((member) => member.requests()) };
}

describe('WatchClient', () => {
	it('answers null or false for every failure, and only a real answer counts', async () => {
		const answers: Array<Response | Error> = [];
		const client = new WatchClient(
			OPS,
			OPS_TOKEN,
			async () => {
				const next = answers.shift() as Response | Error;
				if (next instanceof Error) throw next;
				return next;
			},
			async () => 'web-1',
		);
		answers.push(new Error('down'), new Response('not json'), Response.json({ at: 'yesterday' }));
		expect(await client.state()).toBeNull();
		expect(await client.state()).toBeNull();
		expect(await client.state()).toBeNull();
		answers.push(new Error('down'), new Response(null, { status: 500 }), new Response(null, { status: 204 }));
		const report = { self: { privateAddress: null, publicAddress: null, parts: [] }, views: [] };
		expect(await client.report('web-1', report)).toBe(false);
		expect(await client.report('web-1', report)).toBe(false);
		expect(await client.report('web-1', report)).toBe(true);
		answers.push(Response.json({ holder: 'web-2', until: null }, { status: 409 }), Response.json({ token: 't' }));
		expect(await client.claim('web-2', 'web-1', 'out')).toBeNull();
		expect(await client.claim('web-2', 'web-1', 'out')).toBeNull();
		answers.push(new Error('down'), new Response(null, { status: 204 }));
		expect(await client.rotated('web-2', 'web-1', 't', 'out')).toBe(false);
		expect(await client.rotated('web-2', 'web-1', 't', 'out')).toBe(true);
	});

	it('reads what the API answers', () => {
		const state: OpsWatchState = {
			at: '2026-12-19T06:00:00.000Z',
			watchers: [
				{
					watcher: 'web-1',
					at: '2026-12-19T06:00:00.000Z',
					self: { privateAddress: '10.10.0.1', publicAddress: '203.0.113.1', parts: ['shop'] },
					views: [{ server: 'web-1', ok: true, since: '2026-12-19T05:59:00.000Z', detail: 'ready' }],
				},
			],
			rotation: [{ server: 'web-2', state: 'out', by: 'web-1', at: '2026-12-19T05:58:00.000Z' }],
		};
		expect(watchStateSchema.parse(state)).toEqual(state);
	});
});

describe('the servers’ health watchers (R3-E d)', () => {
	it('name their own server on every call, so that the API counts each server apart', async () => {
		const { api, round } = fleet();
		await round();
		expect([...api.named]).toEqual(SERVERS.map(({ name }) => [name, name]));
	});

	it('stay idle on a one-server layout, without the ops key, and before the host helper describes the server', async () => {
		const clock: Clock = { now: START };
		const api = opsApi(clock);
		const watcher = (self: string | null, client: WatchClient | null) => {
			const io = memoryIo(self === null ? {} : { '/h/self.json': self });
			return new Watcher({
				io,
				selfPath: '/h/self.json',
				client,
				desk: new RequestDesk(io, { requests: '/r', results: '/h/results' }, () => clock.now),
				fetch: network().from('web-1'),
				now: () => clock.now,
				alert: () => undefined,
				activity: async () => undefined,
			});
		};
		const client = new WatchClient(OPS, OPS_TOKEN, api.fetch, async () => 'web-1');
		for (const idle of [
			watcher(null, client),
			watcher(selfFile(null), client),
			watcher('not json', client),
			watcher(selfFile(SERVERS[0] as StandInServer), null),
		]) {
			await idle.tick();
			expect(idle.matrix()).toBeNull();
		}
		expect(api.calls).toEqual([]);
	});

	it('take a server two watchers saw unwell for 30 s out of the rotation, through one claim, and back after a minute well', async () => {
		const world = fleet();
		world.net.unwell.add('web-2');
		await world.round(3);
		expect(world.requests()).toEqual([]);
		// At 30 s, db-1 and web-2's own watcher have both seen it unwell for 30 s: db-1, the first to see it, claims.
		await world.round();
		expect(world.requests()).toEqual([
			expect.objectContaining({
				word: 'rotation',
				server: 'web-2',
				direction: 'out',
				address: '203.0.113.2',
				parts: ['shop', 'api', 'admin'],
				why: '2 watchers saw it unwell for 30 s',
			}),
		]);
		expect(world.by('db-1').requests()).toHaveLength(1);
		expect(world.row('db-1', 'web-2')).toMatchObject({
			rotation: 'in',
			verdict: 'unwell',
			note: 'in the rotation; being taken out by db-1',
			views: {
				'web-2': { ok: false, detail: 'shop answered 503', fresh: true },
				'db-1': { ok: false, fresh: true },
			},
		});
		// The others find the change claimed; db-1 waits for its host helper.
		await world.round();
		expect(world.row('web-1', 'web-2')?.note).toBe('in the rotation; another watcher holds its change');
		expect(world.row('db-1', 'web-2')?.note).toBe('in the rotation; being taken out by db-1');
		expect(world.requests()).toHaveLength(1);
		await world.by('db-1').answer('done', 'sahatextile.example: web-2 taken out; 1 address left.');
		expect(world.by('db-1').alerts).toContainEqual({
			kind: 'server-out',
			server: 'web-2',
			text: "web-2 left Cloudflare's rotation: sahatextile.example: web-2 taken out; 1 address left.",
		});
		// Recorded at db-1's next round, on its claim, which is given back.
		await world.round();
		expect(world.api.rotation.get('web-2')).toMatchObject({ state: 'out', by: 'db-1' });
		expect(world.api.claims.size).toBe(0);
		await world.round();
		expect(world.row('web-1', 'web-2')).toMatchObject({ rotation: 'out', verdict: 'unwell' });
		expect(world.row('web-1', 'web-2')?.note).toMatch(/^out of the rotation since 2026-12-19T06:00:50/);
		// Well again: after a minute seen well by two watchers it is put back.
		world.net.unwell.clear();
		await world.round(6);
		expect(world.requests()).toEqual([]);
		await world.round();
		const back = world.requests();
		expect(back).toEqual([
			expect.objectContaining({ server: 'web-2', direction: 'in', why: '2 watchers saw it well for 60 s' }),
		]);
		const putter = world.members.find((member) => member.requests().length > 0) as (typeof world.members)[number];
		await putter.answer('done', '');
		expect(putter.alerts.at(-1)).toEqual({
			kind: 'server-back',
			server: 'web-2',
			text: "web-2 is back in Cloudflare's rotation: ",
		});
		expect(putter.activity.at(-1)).toBe('web-2 in: done');
		await world.round(2);
		expect(world.api.rotation.get('web-2')?.state).toBe('in');
		expect(world.row('web-1', 'web-2')).toMatchObject({ rotation: 'in', verdict: 'well', note: 'in the rotation' });
		expect(watchMatrixSchema.parse(world.by('web-1').watcher.matrix())).toBeTruthy();
	});

	it('change nothing on one watcher’s word', async () => {
		const world = fleet();
		// Only web-1 cannot reach web-2: the others see it well, so it is well.
		world.net.cut.add('web-1>web-2');
		await world.round(10);
		expect(world.requests()).toEqual([]);
		expect(world.row('web-1', 'web-2')).toMatchObject({
			verdict: 'well',
			views: { 'web-1': { ok: false, detail: 'shop answered 503' }, 'web-2': { ok: true }, 'db-1': { ok: true } },
		});
		// Two servers, one cut off from the other: one says unwell, one well, and nothing is agreed.
		const lone = fleet({ servers: SERVERS.slice(0, 2) });
		lone.net.cut.add('web-1>web-2');
		await lone.round(10);
		expect(lone.requests()).toEqual([]);
		expect(lone.row('web-2', 'web-2')).toMatchObject({ verdict: 'unknown', note: 'in the rotation' });
	});

	it('weigh each view on the database’s clock, so a server with a wrong clock votes neither early nor never', async () => {
		for (const skew of [-120_000, 120_000]) {
			// web-1's and db-1's clocks are 2 minutes off; only they see web-2 fail (its own watcher sees it well).
			const world = fleet({ skew: { 'web-1': skew, 'db-1': skew } });
			world.net.cut.add('web-1>web-2');
			world.net.cut.add('db-1>web-2');
			await world.round(4);
			expect(world.requests()).toEqual([]);
			expect(world.row('web-1', 'web-2')?.views['db-1']?.since).toBe(new Date(START).toISOString());
			await world.round();
			expect(world.requests()).toEqual([expect.objectContaining({ server: 'web-2', direction: 'out' })]);
		}
	});

	it('count only fresh reports: a watcher that stopped reporting no longer votes', async () => {
		const world = fleet();
		world.net.unwell.add('web-2');
		await world.round(3);
		// web-2's and db-1's watchers fall silent before agreeing; web-1 alone keeps reporting.
		const web1 = world.by('web-1');
		for (let i = 0; i < 8; i++) {
			await web1.watcher.tick();
			world.clock.now += WATCH_EVERY_MS;
		}
		expect(world.requests()).toEqual([]);
		const cells = world.row('web-1', 'web-2')?.views ?? {};
		expect(cells['web-1']).toMatchObject({ ok: false, fresh: true });
		expect(cells['db-1']).toMatchObject({ ok: false, fresh: false });
	});

	it('take out a server that froze before its own watcher had reported again, however long it has been silent', async () => {
		const world = fleet();
		await world.round();
		/** Rounds in which web-2's own watcher does not run. */
		const others = async (times: number) => {
			for (let i = 0; i < times; i++) {
				for (const name of ['web-1', 'db-1']) await world.by(name).watcher.tick();
				world.clock.now += WATCH_EVERY_MS;
			}
		};
		// web-2 restarts: its edge answers, its watcher has not reported yet, and its last report ages past 2 minutes.
		await others(12);
		expect(world.row('web-1', 'web-2')).toMatchObject({ verdict: 'well' });
		world.net.silent.add('web-2');
		await others(4);
		expect(world.requests()).toEqual([expect.objectContaining({ server: 'web-2', direction: 'out' })]);
		// Its own old report is shown as stale and never votes.
		expect(world.row('web-1', 'web-2')?.views['web-2']).toMatchObject({ ok: true, fresh: false });
	});

	it('go on checking every server while the operations address does not answer, so the first report after counts', async () => {
		const world = fleet();
		await world.round();
		// web-2 froze with the database's main copy on it: until another one leads, no report is taken or read.
		world.net.silent.add('web-2');
		world.api.down = true;
		await world.round(4);
		expect(world.requests()).toEqual([]);
		world.api.down = false;
		await world.round();
		expect(world.requests()).toEqual([
			expect.objectContaining({ server: 'web-2', direction: 'out', why: '2 watchers saw it unwell for 30 s' }),
		]);
	});

	it('never take the last address of a name: an unwell server alone in a part is kept, with a warning', async () => {
		const shopOnly = { ...(SERVERS[0] as StandInServer), parts: ['shop', 'api'] as Array<'shop' | 'api'> };
		const apiOnly = { ...(SERVERS[1] as StandInServer), parts: ['api'] as Array<'api'> };
		const world = fleet({ servers: [shopOnly, apiOnly, SERVERS[2] as StandInServer] });
		world.net.unwell.add('web-1');
		await world.round(6);
		expect(world.requests()).toEqual([]);
		expect(world.row('db-1', 'web-1')).toMatchObject({
			verdict: 'kept',
			note: 'kept in: it holds the last address of shop',
		});
		expect(world.by('db-1').alerts).toContainEqual({
			kind: 'server-kept',
			server: 'web-1',
			text: 'web-1 is unwell, kept in: it holds the last address of shop',
		});
		// Both unwell: the first two watchers agree on leaves, and the other then holds the last address and stays.
		const both = fleet();
		both.net.unwell.add('web-1');
		both.net.unwell.add('web-2');
		await both.round(4);
		expect(both.requests()).toEqual([expect.objectContaining({ server: 'web-1', direction: 'out' })]);
		await both.by('web-2').answer('done', 'web-1 taken out');
		await both.round(3);
		expect(both.requests()).toEqual([]);
		expect(both.row('db-1', 'web-1')).toMatchObject({ rotation: 'out', verdict: 'unwell' });
		expect(both.row('db-1', 'web-2')).toMatchObject({
			rotation: 'in',
			verdict: 'kept',
			note: 'kept in: it holds the last address of shop, api, admin',
		});
	});

	it('wait out a refusal before trying again, and say why in the matrix', async () => {
		const world = fleet();
		world.net.silent.add('web-2');
		await world.round(4);
		const db = world.by('db-1');
		expect(db.requests()).toHaveLength(1);
		await db.answer('refused', 'Another change holds the environment.');
		expect(db.alerts.at(-1)).toEqual({
			kind: 'refused',
			server: 'web-2',
			text: 'rotation web-2 out refused: Another change holds the environment.',
		});
		expect(db.activity.at(-1)).toBe('web-2 out: refused (Another change holds the environment.)');
		// Its claim lapses after 2 minutes; until then the others find it held, and db-1 waits 5 minutes.
		await world.round();
		expect(world.row('db-1', 'web-2')?.note).toMatch(
			/^in the rotation; the last change was refused \(Another change holds the environment\.\), tried again from /,
		);
		expect(world.row('db-1', 'web-2')?.views['web-2']).toMatchObject({ detail: 'shop did not answer' });
		await world.round(12);
		expect(world.requests()).toHaveLength(1);
		const asker = world.members.find((member) => member.requests().length > 0) as (typeof world.members)[number];
		expect(asker.server.name).not.toBe('db-1');
		await asker.answer('failed', 'exit 1');
		await world.round(RETRY_AFTER_MS / WATCH_EVERY_MS + 1);
		expect(world.requests().length).toBeGreaterThan(0);
	});

	it('record a change made while the operations address was away, on its claim or a new one', async () => {
		const world = fleet();
		world.net.unwell.add('web-2');
		await world.round(4);
		const db = world.by('db-1');
		await db.answer('done', 'web-2 taken out');
		// The address is away for a round: nothing is recorded, nothing decided, the last matrix kept.
		world.api.down = true;
		const before = db.watcher.matrix();
		await db.watcher.tick();
		expect(db.watcher.matrix()).toBe(before);
		world.api.down = false;
		// Back, with the claim still db-1's: recorded on the same token. Meanwhile the change is not asked twice.
		await world.round();
		expect(world.api.rotation.get('web-2')?.state).toBe('out');
		expect(world.requests()).toEqual([]);

		const late = fleet();
		late.net.unwell.add('web-2');
		await late.round(4);
		const db2 = late.by('db-1');
		await db2.answer('done', 'web-2 taken out');
		// Its claim was lost to another watcher before the record: the change is not asked again meanwhile…
		late.api.claims.set('web-2', { holder: 'web-1|out', token: 'other', until: late.clock.now + 15_000 });
		await db2.watcher.tick();
		expect(db2.watcher.matrix()?.servers.find((row) => row.server === 'web-2')?.note).toBe(
			'in the rotation; being taken out by db-1',
		);
		// …and once that claim lapses, db-1 claims again and records on the new claim a round later.
		late.clock.now += 20_000;
		await db2.watcher.tick();
		expect(late.api.rotation.has('web-2')).toBe(false);
		late.clock.now += 10_000;
		await db2.watcher.tick();
		expect(late.api.rotation.get('web-2')).toMatchObject({ state: 'out', by: 'db-1' });
	});

	it('cannot change a server whose public address is unknown, and lists a silent server out of the rotation', async () => {
		const unknown = { ...(SERVERS[1] as StandInServer) };
		const world = fleet({
			self: { 'web-2': selfFile(unknown, { publicAddress: null }) },
		});
		world.net.unwell.add('web-2');
		await world.round(5);
		expect(world.requests()).toEqual([]);
		expect(world.row('db-1', 'web-2')?.note).toBe(
			'in the rotation; its public address is unknown, so it cannot be changed',
		);
		world.api.rotation.set('web-9', { state: 'out', by: 'web-1', at: world.clock.now });
		world.api.rotation.set('web-1', { state: 'in', by: 'web-2', at: world.clock.now });
		await world.round();
		expect(world.row('db-1', 'web-9')).toEqual({
			server: 'web-9',
			parts: [],
			rotation: 'out',
			verdict: 'unknown',
			note: `out of the rotation since ${new Date(world.clock.now - WATCH_EVERY_MS).toISOString()}; its watcher has not reported, so nobody checks it`,
			views: {},
		});
	});
});

describe('the watcher inside the scaler', () => {
	const scalerOn = (
		clock: Clock,
		api: ReturnType<typeof opsApi>,
		net: ReturnType<typeof network>,
		logs: string[] = [],
	) => {
		const paths = pathsOf({ SCALER_DIR: '/s', STATUS_DIR: '/st' });
		const io = memoryIo({ [paths.self]: selfFile(SERVERS[2] as StandInServer) });
		const scaler = new Scaler({
			paths,
			io,
			fetch: net.from('db-1'),
			now: () => clock.now,
			system: new SystemReader('/none/proc', '/none/cgroup'),
			edge: new EdgeFigures(),
			ops: new OpsReader(OPS, undefined, api.fetch, async () => null),
			watch: new WatchClient(OPS, OPS_TOKEN, api.fetch, async () => 'web-1'),
			edgeStatusUrl: 'http://edge:8090/edge-status',
			log: (text) => void logs.push(text),
		});
		const state = () => scalerStateSchema.parse(JSON.parse(io.files[`${paths.out}/state.json`] ?? '{}'));
		const activity = () =>
			(io.files[`${paths.out}/activity-${new Date(clock.now).toISOString().slice(0, 10)}.jsonl`] ?? '')
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line) as { kind: string; text: string });
		/** The host helper answers the scaler's one request. */
		const answer = (outcome: 'done' | 'refused', detail: string) => {
			const [path, text] = Object.entries(io.files).find(([name]) => name.startsWith(`${paths.requests}/`)) ?? [
				'',
				'{}',
			];
			const request = JSON.parse(text) as { id: string };
			io.files[`${paths.results}/${request.id}.json`] = JSON.stringify({
				id: request.id,
				at: new Date(clock.now).toISOString(),
				outcome,
				detail,
			});
			delete io.files[path];
			return request;
		};
		return { scaler, state, activity, answer };
	};
	/** web-1's and web-2's watchers report what they saw of each server, for the last minute. */
	const report = (clock: Clock, api: ReturnType<typeof opsApi>, unwell: string[]) => {
		for (const watcher of SERVERS.slice(0, 2)) {
			api.reports.set(watcher.name, {
				at: clock.now,
				self: {
					privateAddress: watcher.privateAddress,
					publicAddress: watcher.publicAddress,
					parts: watcher.parts,
				},
				views: SERVERS.slice(0, 2).map((server) => ({
					server: server.name,
					ok: !unwell.includes(server.name),
					since: new Date(clock.now - 60_000).toISOString(),
					detail: unwell.includes(server.name) ? 'shop answered 503' : 'ready',
				})),
			});
		}
	};

	it('runs on its own round, passes its host helper’s answers on, and writes its matrix into state.json', async () => {
		const clock: Clock = { now: START };
		const api = opsApi(clock);
		const net = network();
		const logs: string[] = [];
		const { scaler, state, activity, answer } = scalerOn(clock, api, net, logs);
		report(clock, api, ['web-2']);
		net.unwell.add('web-2');
		await scaler.watchTick();
		expect(answer('done', 'taken out')).toMatchObject({ word: 'rotation', server: 'web-2', direction: 'out' });
		await scaler.checkTick();
		expect(state().alerts[0]).toMatchObject({ kind: 'server-out', level: 'red', part: null });
		expect(state().watchers?.servers.map((row) => [row.server, row.verdict])).toEqual([
			['web-1', 'well'],
			['web-2', 'unwell'],
		]);
		expect(activity().map((line) => line.kind)).toEqual(['rotation', 'rotation']);
		await scaler.watchTick();
		expect(api.rotation.get('web-2')).toMatchObject({ state: 'out', by: 'db-1' });
		expect(logs).toContain("red: web-2 left Cloudflare's rotation: taken out");
	});

	it('raises each server’s alert once in 15 minutes, within the lengths state.json allows', async () => {
		const clock: Clock = { now: START };
		const api = opsApi(clock);
		const net = network();
		const { scaler, state, activity, answer } = scalerOn(clock, api, net);
		// Both unwell: both kept, one warning each, not raised again a round later.
		report(clock, api, ['web-1', 'web-2']);
		net.unwell.add('web-1');
		net.unwell.add('web-2');
		await scaler.watchTick();
		await scaler.checkTick();
		clock.now += WATCH_EVERY_MS;
		report(clock, api, ['web-1', 'web-2']);
		await scaler.watchTick();
		await scaler.checkTick();
		expect(state().alerts.map((alert) => alert.server)).toEqual(['web-2', 'web-1']);
		expect(state().alerts.map((alert) => alert.text)).toEqual([
			'web-2 is unwell, kept in: it holds the last address of shop, api, admin',
			'web-1 is unwell, kept in: it holds the last address of shop, api, admin',
		]);
		// web-1 well again: web-2 is taken out, and a long refusal is cut to the alert's and the activity's lengths.
		report(clock, api, ['web-2']);
		net.unwell.delete('web-1');
		await scaler.watchTick();
		answer('refused', 'x'.repeat(400));
		await scaler.checkTick();
		expect(state().alerts[0]).toMatchObject({ kind: 'refused', part: null });
		expect(state().alerts[0]?.text).toHaveLength(240);
		expect(activity().at(-1)?.text).toHaveLength(400);
	});
});

/**
 * The watchers on three stand-in servers (web-1 and web-2 serve the shop, the API and the admin; db-1 only watches):
 * each runs its scaler (this workspace) and its host helper, receive-release.sh, lib.sh and env-lock.sh as they ship,
 * with one stand-in operations address between them. Docker's `run` starts rotate.ts itself (Node strips its types),
 * with the release's env/rotation.env and Cloudflare a stand-in that keeps the zone's A records in a file.
 */
describe('the watchers on three stand-in servers', () => {
	const HERE = dirname(fileURLToPath(import.meta.url));
	const BIN = resolve(HERE, '../../../docker/production/bin');
	const ID = '20261219-060000-0123abcd';
	const ZONE = 'c'.repeat(32);
	const NAMES = { shop: 'sahatextile.example', api: 'api.sahatextile.example', admin: 'admin.sahatextile.example' };
	const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const args = process.argv.slice(2);
if (args[0] !== 'run') process.exit(0);
const settings = Object.fromEntries(
	fs.readFileSync(args[args.indexOf('--env-file') + 1], 'utf8').split('\\n').filter(Boolean)
		.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
);
const program = args.indexOf('dist/rotate.js');
fs.appendFileSync(path.join(process.env.STAND_IN, 'runs.log'), args.slice(program + 1, program + 3).join(' ') + '\\n');
const run = spawnSync(process.execPath, ['--conditions=@saha-textile/source', '--no-warnings', '--import',
	process.env.STAND_IN_CLOUDFLARE, process.env.STAND_IN_ROTATE, ...args.slice(program + 1)],
	{ env: { ...settings, STAND_IN_DNS: path.join(process.env.STAND_IN, 'dns.json') }, stdio: 'inherit' });
process.exit(run.status ?? 1);
`;
	const CLOUDFLARE = `import { readFileSync, writeFileSync } from 'node:fs';
const file = process.env.STAND_IN_DNS;
globalThis.fetch = async (input, init = {}) => {
	if (init.headers?.Authorization !== 'Bearer ' + process.env.CLOUDFLARE_DNS_TOKEN) return new Response('{}', { status: 403 });
	const url = new URL(String(input));
	const records = JSON.parse(readFileSync(file, 'utf8'));
	const method = init.method ?? 'GET';
	if (method === 'GET') return Response.json({ success: true, result: records });
	if (method === 'DELETE') {
		const id = url.pathname.split('/').at(-1);
		writeFileSync(file, JSON.stringify(records.filter((record) => record.id !== id)));
		return Response.json({ success: true, result: { id } });
	}
	const body = JSON.parse(init.body);
	records.push({ id: body.name + '-' + body.content, name: body.name, content: body.content, proxied: body.proxied });
	writeFileSync(file, JSON.stringify(records));
	return Response.json({ success: true, result: {} });
};
`;
	/** Every round spawns three host helpers and their scripts: a busy machine can take minutes over a run. */
	const STAND_IN_MS = 240_000;
	let dir = '';
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function stage(options: { dns?: Array<'web-1' | 'web-2'> } = {}) {
		dir = mkdtempSync(join(tmpdir(), 'saha-textile-watchers-stand-in-'));
		const clock: Clock = { now: START };
		const api = opsApi(clock);
		const net = network();
		writeFileSync(join(dir, 'cloudflare.mjs'), CLOUDFLARE);
		const record = (server: StandInServer, part: keyof typeof NAMES) => ({
			id: `${NAMES[part]}-${server.publicAddress}`,
			name: NAMES[part],
			content: server.publicAddress,
			proxied: true,
		});
		writeFileSync(
			join(dir, 'dns.json'),
			JSON.stringify(
				SERVERS.filter((server) =>
					(options.dns ?? ['web-1', 'web-2']).includes(server.name as 'web-1'),
				).flatMap((server) => (['shop', 'api', 'admin'] as const).map((part) => record(server, part))),
			),
		);
		const machines = SERVERS.map((server) => {
			const root = join(dir, server.name);
			const bin = join(root, 'stand-in-bin');
			const release = join(root, 'releases', ID);
			mkdirSync(join(release, 'layout'), { recursive: true });
			mkdirSync(join(release, 'env'), { recursive: true });
			mkdirSync(bin, { recursive: true });
			cpSync(BIN, join(release, 'bin'), { recursive: true });
			writeFileSync(
				join(release, 'release.env'),
				`DEPLOY_ENV=production\nSCALER_IMAGE=registry.example/saha-textile-server-scaler@sha256:${'e'.repeat(64)}\n`,
			);
			writeFileSync(
				join(release, 'env', 'rotation.env'),
				`CLOUDFLARE_DNS_TOKEN=${'k'.repeat(40)}\nCLOUDFLARE_ZONE_ID=${ZONE}\nSTOREFRONT_HOST=${NAMES.shop}\nAPI_HOST=${NAMES.api}\nADMIN_HOST=${NAMES.admin}\n`,
			);
			writeFileSync(
				join(release, 'layout', 'server.env'),
				`LAYOUT_SERVER=${server.name}\nLAYOUT_PARTS=${[...server.parts, 'mongo'].join(' ')}\nPRIVATE_IP=${server.privateAddress}\n`,
			);
			spawnSync('ln', ['-s', release, join(root, 'current')]);
			for (const folder of ['requests', 'out', 'host'])
				mkdirSync(join(root, 'scaler', folder), { recursive: true });
			writeFileSync(join(bin, 'docker'), DOCKER);
			writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
			writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
			writeFileSync(join(bin, 'curl'), `#!/bin/sh\necho ${server.publicAddress}\n`);
			for (const name of ['docker', 'id', 'sleep', 'curl']) chmodSync(join(bin, name), 0o755);
			const env = {
				...process.env,
				PATH: `${bin}:${process.env.PATH ?? ''}`,
				SAHA_TEXTILE_ROOT: root,
				STAND_IN: dir,
				STAND_IN_ROTATE: join(HERE, 'rotate.ts'),
				STAND_IN_CLOUDFLARE: pathToFileURL(join(dir, 'cloudflare.mjs')).href,
				RECEIVE_RELEASE: join(BIN, 'receive-release.sh'),
				CGROUP_ROOT: join(dir, 'cgroup'),
			};
			const paths = pathsOf({ SCALER_DIR: join(root, 'scaler'), STATUS_DIR: join(root, 'status') });
			const scaler = new Scaler({
				paths,
				io: diskIo,
				fetch: net.from(server.name),
				now: () => clock.now,
				system: new SystemReader(join(dir, 'proc'), join(dir, 'cgroup')),
				edge: new EdgeFigures(),
				ops: new OpsReader(OPS, undefined, api.fetch, async () => null),
				watch: new WatchClient(OPS, OPS_TOKEN, api.fetch, async () => 'web-1'),
				edgeStatusUrl: 'http://edge:8090/edge-status',
				log: () => undefined,
			});
			const helper = () => {
				const run = spawnSync('bash', [join(BIN, 'scaler-host.sh'), '--once'], { encoding: 'utf8', env });
				expect(run.status, run.stderr).toBe(0);
				return run.stdout;
			};
			const state = () =>
				scalerStateSchema.parse(JSON.parse(readFileSync(join(paths.out, 'state.json'), 'utf8')));
			return { server, root, scaler, helper, state };
		});
		const by = (name: string) =>
			machines.find((machine) => machine.server.name === name) as (typeof machines)[number];
		const carried: string[] = [];
		/** One round on every server: its host helper, its checks (which take in the helper's answers), its watcher. */
		const round = async (times = 1) => {
			for (let i = 0; i < times; i++) {
				for (const machine of machines) {
					carried.push(machine.helper());
					await machine.scaler.checkTick();
					await machine.scaler.watchTick();
				}
				clock.now += WATCH_EVERY_MS;
			}
		};
		/** Each public name's addresses, by server. */
		const dns = () => {
			const records = JSON.parse(readFileSync(join(dir, 'dns.json'), 'utf8')) as Array<{
				name: string;
				content: string;
			}>;
			return Object.fromEntries(
				Object.values(NAMES).map((name) => [
					name,
					records
						.filter((item) => item.name === name)
						.map((item) => SERVERS.find((server) => server.publicAddress === item.content)?.name)
						.sort(),
				]),
			);
		};
		const runs = () => {
			try {
				return readFileSync(join(dir, 'runs.log'), 'utf8').trim().split('\n');
			} catch {
				return [];
			}
		};
		return { clock, api, net, by, round, dns, runs, carried };
	}

	const everywhere = (servers: string[]) => ({
		[NAMES.shop]: servers,
		[NAMES.api]: servers,
		[NAMES.admin]: servers,
	});

	it(
		'take a server two watchers saw unwell for 30 s out of Cloudflare, and put it back after a minute well',
		async () => {
			const world = stage();
			await world.round();
			expect(
				JSON.parse(readFileSync(join(world.by('web-2').root, 'scaler', 'host', 'self.json'), 'utf8')),
			).toEqual({
				server: 'web-2',
				privateAddress: '10.10.0.2',
				publicAddress: '203.0.113.2',
				parts: ['shop', 'api', 'admin'],
			});
			world.net.unwell.add('web-2');
			await world.round(3);
			expect(world.dns()).toEqual(everywhere(['web-1', 'web-2']));
			// Within a minute of the first failed check: one watcher's host helper has taken it out, once.
			await world.round(3);
			expect(world.dns()).toEqual(everywhere(['web-1']));
			expect(world.runs()).toEqual(['web-2 out']);
			expect(world.carried.join('')).toMatch(/scaler request \w+: rotation web-2 out -> exit 0/);
			expect(world.api.rotation.get('web-2')?.state).toBe('out');
			// The watcher that made the change says so in its state.json, for the console's Servers tab.
			const changer = world.by(world.api.rotation.get('web-2')?.by ?? '').state();
			expect(changer.alerts[0]).toMatchObject({ kind: 'server-out', level: 'red' });
			expect(changer.watchers?.servers.find((row) => row.server === 'web-2')).toMatchObject({
				rotation: 'out',
				verdict: 'unwell',
				views: { 'web-1': { ok: false, detail: 'shop answered 503', fresh: true } },
			});
			// Well again: back within a minute and a half, and only then.
			world.net.unwell.clear();
			await world.round(5);
			expect(world.dns()).toEqual(everywhere(['web-1']));
			await world.round(4);
			expect(world.dns()).toEqual(everywhere(['web-1', 'web-2']));
			expect(world.runs()).toEqual(['web-2 out', 'web-2 in']);
			expect(world.api.rotation.get('web-2')?.state).toBe('in');
		},
		STAND_IN_MS,
	);

	it(
		'never take the last address of a name',
		async () => {
			const both = stage();
			both.net.unwell.add('web-1');
			both.net.unwell.add('web-2');
			await both.round(8);
			// The first two watchers agreed on leaves; the other then holds every name's last address and stays.
			expect(both.runs()).toHaveLength(1);
			const [gone] = both.runs()[0]?.split(' ') ?? [];
			const kept = gone === 'web-1' ? 'web-2' : 'web-1';
			expect(both.dns()).toEqual(everywhere([kept]));
			expect(
				both
					.by('db-1')
					.state()
					.watchers?.servers.find((row) => row.server === kept),
			).toMatchObject({
				verdict: 'kept',
				note: 'kept in: it holds the last address of shop, api, admin',
			});
		},
		STAND_IN_MS,
	);

	it(
		'leave a server a person took out to that person',
		async () => {
			// web-2 was taken out by a person: unwell, the watchers' change is refused and nothing recorded, so once well
			// it is not put back by them.
			const held = stage({ dns: ['web-1'] });
			held.net.unwell.add('web-2');
			await held.round(6);
			expect(held.runs()).toEqual(['web-2 out']);
			expect(held.dns()).toEqual(everywhere(['web-1']));
			expect(held.api.rotation.has('web-2')).toBe(false);
			const asker = held.by('db-1').state();
			expect(asker.alerts[0]).toMatchObject({ kind: 'refused', part: null });
			expect(asker.alerts[0]?.text).toContain('web-2 holds none of');
			held.net.unwell.clear();
			await held.round(10);
			expect(held.runs()).toEqual(['web-2 out']);
			expect(held.dns()).toEqual(everywhere(['web-1']));
		},
		STAND_IN_MS,
	);
});
