import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRegistry } from './agent-registry.js';
import { AgentsController } from './agents.controller.js';
import { REQUESTS_SOURCE, frameRows, latencyName } from './fleet-rules.js';
import { ConsoleStore } from '../store/console-store.js';

import { requestsViewSchema } from '@saha-textile/release-console-contracts';

import type { AgentEnvelope, AgentFrame, AgentRequests, RequestsView } from '@saha-textile/release-console-contracts';

const T0 = Date.parse('2026-12-07T05:00:00.000Z');
const MB = 1024 ** 2;

/** Two seconds of the edge: three quick shop pages and one slow API call that failed. */
const counts = (count: number, e5: number, buckets: number[]) => ({
	count,
	e5,
	e4: 0,
	p95: null,
	errorShare: count ? e5 / count : 0,
	buckets,
});
const REQUESTS: AgentRequests = {
	seconds: 2,
	...counts(4, 1, [3, 0, 0, 0, 0, 0, 1, 0, 0, 0]),
	services: [
		{ service: 'api', ...counts(1, 1, [0, 0, 0, 0, 0, 0, 1, 0, 0, 0]) },
		{ service: 'storefront', ...counts(3, 0, [3, 0, 0, 0, 0, 0, 0, 0, 0, 0]) },
	],
};

const frameAt = (ms: number, seq: number, requests: AgentRequests | null = REQUESTS): AgentFrame => ({
	v: 1,
	server: 'web-1',
	environment: 'staging',
	at: new Date(ms).toISOString(),
	seq,
	host: {
		cores: [10],
		cpu: 10,
		memTotal: 1024 * MB,
		memUsed: 512 * MB,
		diskTotal: null,
		diskUsed: null,
		netRx: null,
		netTx: null,
		load1: null,
		uptimeS: 100,
	},
	containers: [
		{
			name: 'api',
			service: 'api',
			image: 'api',
			digest: '',
			state: 'running',
			health: 'none',
			restarts: 0,
			startedAt: null,
			release: null,
			oomKilled: false,
			cpu: 1,
			mem: MB,
			memLimit: null,
			netRx: null,
			netTx: null,
			blkRead: null,
			blkWrite: null,
		},
	],
	links: [],
	...(requests ? { requests } : {}),
});
const seal = (frame: AgentFrame, privateKey: string): AgentEnvelope => {
	const text = JSON.stringify(frame);
	const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
	return { frame: text, sig: sign(null, Buffer.from(text), key).toString('base64') };
};

describe('the edge’s requests in a server’s history (owner msg 53, decision 7)', () => {
	it('turns them into rates a second, in all and per service, under a source no container can have', () => {
		const rows = frameRows(frameAt(T0, 0), null);
		expect(rows).toContainEqual([REQUESTS_SOURCE, 'req_rate', 2]);
		expect(rows).toContainEqual([REQUESTS_SOURCE, 'e5_rate', 0.5]);
		expect(rows).toContainEqual([REQUESTS_SOURCE, latencyName(6), 0.5]);
		expect(rows).toContainEqual(['@requests:api', 'e5_rate', 0.5]);
		expect(rows).toContainEqual(['@requests:storefront', 'lat_0', 1.5]);
		// Every frame with requests gives every service of the edge a row, 0 for the admin that had none.
		expect(rows.filter((r) => r[0].startsWith('@'))).toHaveLength(4 * 13);
		expect(rows).toContainEqual(['@requests:admin', 'req_rate', 0]);
		expect(frameRows(frameAt(T0, 0, null), null).some((r) => r[0].startsWith('@'))).toBe(false);
	});
});

describe('an environment’s requests, as this Mac’s request log answers them', () => {
	let store: ConsoleStore;
	let agents: AgentRegistry;
	beforeEach(() => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-requests-'));
		store = new ConsoleStore();
		agents = new AgentRegistry(store);
	});
	afterEach(() => {
		agents.onModuleDestroy();
		store.onModuleDestroy();
		delete process.env['CONSOLE_DATA_DIR'];
	});

	it('reads a point a minute from the live frames, then the stored points, servers added up', () => {
		const { privateKey } = agents.enrol('staging', 'web-1', T0);
		agents.enrol('staging', 'app-1', T0);
		// Nothing sent yet: nothing to read, and it says why.
		const none = agents.requests('staging', undefined, 15, T0);
		expect(none).toMatchObject({ source: 'none', readAt: null, series: [], services: [], routes: [] });
		expect(none.note).toContain('No request figures yet');
		// A frame every 2 s for 12 minutes; one in the middle carries no requests (an agent's first frame after a start).
		let now = T0;
		for (let i = 0; i <= 360; i++) {
			now = T0 + i * 2000;
			agents.accept(seal(frameAt(now, i, i === 300 ? null : REQUESTS), privateKey), now);
		}
		const live = agents.requests('staging', undefined, 5, now);
		expect(live.source).toBe('edge');
		expect(live.note).toBeNull();
		expect(live.series.length).toBeGreaterThanOrEqual(5);
		// Each point: a minute's requests (2 a second), p95 inside the slow bucket, a quarter of them server errors.
		for (const [, p95, errors, perMinute] of live.series) {
			expect(perMinute).toBe(120);
			expect(p95).toBe(1800);
			expect(errors).toBe(0.25);
		}
		expect(live.readAt).toBe(new Date(live.series.at(-1)?.[0] as number).toISOString());
		expect(live.services.map((s) => s.service)).toEqual(['storefront', 'api']);
		const [shop, api] = live.services as [RequestsView['services'][number], RequestsView['services'][number]];
		expect(shop.count).toBe(3 * api.count);
		expect([shop.errorRate, api.errorRate, api.clientErrorRate]).toEqual([0, 1, 0]);
		expect(api.p95).toBe(1950);
		expect(shop.apdex).toBe(1);
		// From the stored 30-second points over the hour: the same figures.
		const hour = agents.requests('staging', 'web-1', 60, now);
		expect(hour.series.length).toBeGreaterThan(20);
		expect(hour.series.every(([, , errors, perMinute]) => perMinute === 120 && errors === 0.25)).toBe(true);
		expect(hour.services[0]).toMatchObject({ service: 'storefront', perMinute: expect.any(Number) });
		// Another server of the environment, with no edge: nothing; another environment: nothing.
		expect(agents.requests('staging', 'app-1', 5, now).source).toBe('none');
		expect(agents.requests('production', undefined, 5, now).series).toEqual([]);
		// The requests are never listed as a container.
		expect(agents.containers('staging', 'web-1', ['cpu'], 5, 10, now).map((s) => s.source)).toEqual([
			'container:api',
		]);
		expect(agents.containers('staging', 'web-1', ['cpu'], 60, 10, now).map((s) => s.source)).toEqual([
			'container:api',
		]);
	});

	it('adds up two servers’ edges, and counts a quiet minute as no errors', () => {
		const web1 = agents.enrol('staging', 'web-1', T0);
		const web2 = agents.enrol('staging', 'web-2', T0);
		const quiet = { seconds: 2, ...counts(0, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), services: [] };
		for (let i = 0; i < 10; i++) {
			const at = T0 + i * 2000;
			agents.accept(seal(frameAt(at, i), web1.privateKey), at);
			agents.accept(seal({ ...frameAt(at, i), server: 'web-2' }, web2.privateKey), at);
		}
		const both = agents.requests('staging', undefined, 5, T0 + 18_000);
		expect(both.series).toHaveLength(1);
		expect(both.series[0]?.[3]).toBe(240);
		const silent = agents.enrol('staging', 'web-3', T0);
		agents.accept(seal({ ...frameAt(T0, 0, quiet), server: 'web-3' }, silent.privateKey), T0);
		expect(agents.requests('staging', 'web-3', 5, T0).series).toEqual([[T0, null, 0, 0]]);
	});

	it('averages a quiet service over every frame, not only the frames it had a request in (review R2 #1)', () => {
		const { privateKey } = agents.enrol('staging', 'web-1', T0);
		// The shop at 1 a second in every 2-second frame; the API once every 30 s (one frame in 15).
		const shop = { service: 'storefront', ...counts(2, 0, [2, 0, 0, 0, 0, 0, 0, 0, 0, 0]) };
		const api = { service: 'api', ...counts(1, 0, [1, 0, 0, 0, 0, 0, 0, 0, 0, 0]) };
		let now = T0;
		for (let i = 0; i <= 360; i++) {
			now = T0 + i * 2000;
			const withApi = i % 15 === 0;
			const requests: AgentRequests = {
				seconds: 2,
				...counts(withApi ? 3 : 2, 0, [withApi ? 3 : 2, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
				services: withApi ? [api, shop] : [shop],
			};
			agents.accept(seal(frameAt(now, i, requests), privateKey), now);
		}
		// Twelve minutes, 25 requests to the API: about 2 a minute, read from the stored points (not 30 a minute).
		const hour = agents.requests('staging', undefined, 60, now).services.find((s) => s.service === 'api');
		expect(hour?.count).toBeGreaterThanOrEqual(23);
		expect(hour?.count).toBeLessThanOrEqual(25);
		// And from the live frames: five minutes, about 10.
		const five = agents.requests('staging', undefined, 5, now).services.find((s) => s.service === 'api');
		expect(five?.count).toBeGreaterThanOrEqual(9);
		expect(five?.count).toBeLessThanOrEqual(11);
		// The admin served nothing: not listed, never a share of nothing (review R2 #11).
		expect(agents.requests('staging', undefined, 60, now).services.map((s) => s.service)).toEqual([
			'storefront',
			'api',
		]);
	});

	it('counts a live minute only for the part of it inside the window (review R2 #2)', () => {
		const { privateKey } = agents.enrol('staging', 'web-1', T0);
		// The shop at 1 a second, every 2 s for a minute and a half.
		const shop = { service: 'storefront', ...counts(2, 0, [2, 0, 0, 0, 0, 0, 0, 0, 0, 0]) };
		const requests: AgentRequests = {
			seconds: 2,
			...counts(2, 0, [2, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
			services: [shop],
		};
		for (let i = 0; i <= 45; i++)
			agents.accept(seal(frameAt(T0 + i * 2000, i, requests), privateKey), T0 + i * 2000);
		// 30 s into a minute, the last minute touches two minutes: 60 requests, not 120.
		const one = agents.requests('staging', undefined, 1, T0 + 90_000).services[0];
		expect(one).toMatchObject({ service: 'storefront', count: 60, perMinute: 60 });
		// Frames stamped ahead of the console's clock add nothing beyond it: the window's 30 s since the first frame.
		const ahead = agents.requests('staging', undefined, 1, T0 + 30_000).services[0];
		expect(ahead?.count).toBe(30);
	});

	it('takes a zero-count service from an older agent without a division by nothing (review R2 #11)', () => {
		const { privateKey } = agents.enrol('staging', 'web-1', T0);
		const odd: AgentRequests = {
			...REQUESTS,
			services: [...REQUESTS.services, { service: 'admin', ...counts(0, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) }],
		};
		for (let i = 0; i < 40; i++) agents.accept(seal(frameAt(T0 + i * 2000, i, odd), privateKey), T0 + i * 2000);
		for (const minutes of [5, 60])
			expect(() =>
				requestsViewSchema.parse(agents.requests('staging', undefined, minutes, T0 + 80_000)),
			).not.toThrow();
	});

	it('reads the stored points through the index, never a scan of every row (review R2 #12)', () => {
		const db = store.db();
		const asked: string[] = [];
		const prepare = db.prepare.bind(db);
		const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
			asked.push(sql);
			return prepare(sql);
		});
		agents.enrol('staging', 'web-1', T0);
		agents.requests('staging', undefined, 60, T0);
		spy.mockRestore();
		const sql = asked.find((q) => q.includes('FROM fleet_samples')) as string;
		const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('staging/web-1', 30, '@requests', '@requests;', 0) as {
			detail: string;
		}[];
		expect(plan.map((p) => p.detail).join(' ')).toContain(
			'USING INDEX fleet_samples_lookup (agent=? AND tier=? AND source>? AND source<?)',
		);
	});
});

describe('the requests route', () => {
	const VIEW: RequestsView = {
		source: 'none',
		note: null,
		minutes: 15,
		readAt: null,
		services: [],
		routes: [],
		series: [],
	};
	const make = (remote: boolean) => {
		const agents = { requests: vi.fn(() => VIEW) };
		const far = { enabled: () => remote, get: vi.fn(async () => VIEW) };
		const c = new AgentsController(
			agents as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			far as never,
		);
		return { c, agents, far };
	};

	it('reads here, or from the console on its server, and checks the question', async () => {
		const here = make(false);
		expect(await here.c.requests({ environment: 'staging', minutes: '15' })).toEqual(VIEW);
		await here.c.requests({ environment: 'staging', server: 'web-1', minutes: '60' });
		expect(here.agents.requests.mock.calls).toEqual([
			['staging', undefined, 15],
			['staging', 'web-1', 60],
		]);
		await expect(here.c.requests({ environment: 'Staging', minutes: '15' })).rejects.toThrow();
		const there = make(true);
		expect(await there.c.requests({ environment: 'staging', minutes: '15' })).toEqual(VIEW);
		expect(there.far.get).toHaveBeenCalledWith('/api/agents/requests', { environment: 'staging', minutes: '15' });
		expect(there.agents.requests).not.toHaveBeenCalled();
	});
});
