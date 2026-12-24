import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { alertContainer, alertIn, lifeLines } from './fleet-alerts';
import { dockerEvents, fleetEvents, hexCells, hexLabels, markAt, orbSvg, requestFigures } from './fleet-figures';
import { memoryShare, ownLimit } from './fleet-pages';
import { fleetRows } from './fleet-server';
import {
	agentEvents,
	agentsState,
	diskLineOf,
	keptStopped,
	livePill,
	releaseOf,
	releaseTag,
	releaseTime,
	silentSince,
	troubleOf,
	upWords,
} from './fleet-source';
import { productHex } from './product-parts';
import { KitHex } from '../kit/hex';

import type {
	AgentFrame,
	AgentSeen,
	Alert,
	DockerSnapshot,
	ProductTable,
} from '@saha-textile/release-console-contracts';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const at = '2026-12-07T10:00:00.000Z';
const now = Date.parse(at);
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();

const box = (name: string, over: Partial<AgentFrame['containers'][number]> = {}): AgentFrame['containers'][number] => ({
	name: `saha-textile-${name}`,
	service: name,
	image: 'ghcr.io/x/api:1',
	digest: '',
	state: 'running',
	health: 'healthy',
	restarts: 0,
	startedAt: iso(3_600_000),
	release: null,
	oomKilled: false,
	cpu: 1,
	mem: 100 * MIB,
	memLimit: 4 * GIB,
	netRx: null,
	netTx: null,
	blkRead: null,
	blkWrite: null,
	...over,
});
const frame = (containers: AgentFrame['containers'], over: Partial<AgentFrame> = {}): AgentFrame => ({
	v: 1,
	server: 'app-1',
	environment: 'production',
	at,
	seq: 1,
	host: {
		cores: [10],
		cpu: 10,
		memTotal: 4 * GIB,
		memUsed: GIB,
		diskTotal: 80 * GIB,
		diskUsed: 16 * GIB,
		netRx: null,
		netTx: null,
		load1: null,
		uptimeS: 12 * 86_400,
	},
	containers,
	links: [],
	...over,
});
const seen = (over: Partial<AgentSeen> = {}): AgentSeen => ({
	environment: 'production',
	server: 'app-1',
	enrolledAt: iso(86_400_000),
	lastAt: iso(0),
	silent: false,
	frame: null,
	...over,
});
const alert = (over: Partial<Alert> = {}): Alert => ({
	id: 1,
	rule: 'container-down',
	subject: 'saha-textile-worker',
	level: 'amber',
	title: 'worker is exited',
	detail: '',
	firedAt: iso(600_000),
	resolvedAt: null,
	acknowledgedAt: null,
	snoozedUntil: null,
	...over,
});

describe('a container with no memory limit of its own (D2.4, D3b, P5, honeycomb)', () => {
	it('reads Docker’s “limit” at the machine’s memory as no limit, and shares memory of the machine then', () => {
		expect(ownLimit(512 * MIB, 16 * GIB)).toBe(512 * MIB);
		// Docker prints the machine's memory rounded ("15.59GiB" of 15.595 GiB): still the machine.
		expect(ownLimit(15.59 * GIB, 15.595 * GIB)).toBeNull();
		expect(ownLimit(null, 16 * GIB)).toBeNull();
		expect(ownLimit(512 * MIB, null)).toBe(512 * MIB);
		expect(memoryShare({ memoryBytes: 4 * GIB, memoryLimitBytes: 16 * GIB }, 16 * GIB)).toBe(25);
		expect(memoryShare({ memoryBytes: 256 * MIB, memoryLimitBytes: 512 * MIB }, 16 * GIB)).toBe(50);
		expect(memoryShare(undefined, 16 * GIB)).toBe(0);
	});

	it('colours the honeycomb by the machine’s memory for such a container', () => {
		const d = {
			at,
			reachable: true,
			version: null,
			cpus: 2,
			memoryTotal: 8 * GIB,
			containers: [],
			stats: [
				{
					name: 'saha-textile-api',
					cpuPercent: 10,
					memoryBytes: 2 * GIB,
					memoryLimitBytes: 8 * GIB,
					netRxBytes: null,
					netTxBytes: null,
					blockReadBytes: null,
					blockWriteBytes: null,
					pids: 1,
				},
			],
		} as DockerSnapshot;
		expect(hexCells(d, 'memory')[0]).toMatchObject({ ram: 25, label: 'api', full: 'api' });
	});
});

describe('honeycomb names (P2)', () => {
	it('keeps short names, and tells apart two that would read the same', () => {
		expect(
			hexLabels([
				'saha-textile-mongo',
				'saha-textile-fy2526-audit-mongo',
				'saha-textile-redis',
				'saha-textile-release-console',
				'saha-textile-stack-meilisearch-1',
				'saha-textile-fy2526-audit-meilisearch-1',
			]),
		).toEqual(['mongo', 'au-mongo', 'redis', 'console', 'st-meili', 'au-meili']);
		// Two that have no word before their service keep their name.
		expect(hexLabels(['saha-textile-mongo', 'mongo'])).toEqual(['mongo', 'mongo']);
		expect(hexLabels(['saha-textile-storefront', 'storefront'])).toEqual(['storefro', 'storefro']);
	});
});

describe('the phone’s orb when a server’s agent went silent (P1)', () => {
	it('says so in amber instead of what the counts show', () => {
		const svg = orbSvg(3, 3, 0, false, 'agent silent');
		expect(svg).toContain('>3/3<');
		expect(svg).toContain('fill="#ffb547">agent silent<');
		expect(orbSvg(0, 0, 0, true, 'agent silent')).toContain('>—<');
	});
});

describe('Fleet’s events (D2.1) and release flags', () => {
	it('lists each container’s last start: restarted (out of memory), healthy or started, with its image', () => {
		const d = {
			containers: [
				{
					name: 'saha-textile-worker',
					image: 'api',
					state: 'running',
					status: 'Up',
					ports: '',
					restarts: 1,
					startedAt: iso(60_000),
					oomKilled: true,
				},
				{
					name: 'saha-textile-shop',
					image: 'shop',
					state: 'running',
					status: 'Up',
					ports: '',
					restarts: 2,
					startedAt: iso(50_000),
					oomKilled: false,
				},
				{
					name: 'saha-textile-api-2',
					image: 'ghcr.io/x/saha-textile-api:4b1c9e2a@sha256:91f2',
					state: 'running',
					status: 'Up (healthy)',
					ports: '',
					restarts: 0,
					startedAt: iso(40_000),
					health: 'healthy',
				},
				{
					name: 'saha-textile-edge',
					image: '',
					state: 'running',
					status: 'Up',
					ports: '',
					startedAt: iso(30_000),
				},
				{ name: 'saha-textile-mongo', image: 'mongo', state: 'exited', status: 'Exited', ports: '' },
			],
		} as unknown as DockerSnapshot;
		expect(dockerEvents(d).map((e) => [e.tone, e.text])).toEqual([
			['a', 'worker restarted · out of memory'],
			['a', 'shop restarted'],
			['g', 'api-2 healthy · image api:4b1c9e2a'],
			['g', 'edge started'],
		]);
		expect(dockerEvents(null)).toEqual([]);
		// Other events join the alerts and runs, newest first.
		expect(fleetEvents([], [], 2, dockerEvents(d)).map((e) => e.text)).toEqual([
			'edge started',
			'api-2 healthy · image api:4b1c9e2a',
		]);
	});

	it('places a moment on a line at its nearest reading, and nowhere outside it', () => {
		expect(markAt([10, 20, 30], 22)).toBe(1);
		expect(markAt([10, 20, 30], 29)).toBe(2);
		expect(markAt([10, 20, 30], 9)).toBeNull();
		expect(markAt([10, 20, 30], 31)).toBeNull();
		expect(markAt([10], 10)).toBeNull();
	});

	it('names a server’s releases (live at their first start), its backups and a restart not all came back from', () => {
		const release = '20261202-091200-4b1c9e2a';
		const a = frame([
			box('api-1', { release, startedAt: iso(5000) }),
			box('api-2', { release, startedAt: iso(9000) }),
			box('edge', { release: null }),
		]);
		const b = frame([box('mongo', { release, startedAt: iso(7000) })], {
			server: 'db-1',
			backup: { lastAt: iso(3_600_000), failedAt: iso(60_000), reason: 'disk full' },
		});
		const c = frame([box('redis', { release, startedAt: iso(20_000) })], {
			server: 'db-2',
			backup: { lastAt: null, failedAt: iso(30_000), reason: null },
			boot: { failedAt: iso(20_000), reason: 'These parts did not come back: Redis.' },
		});
		expect(releaseOf(a)).toBe(release);
		expect(releaseOf(frame([box('edge')]))).toBeNull();
		// A deploy's release went live at its folder's own time (UTC), not when its containers last started.
		const d = frame([box('edge', { release: null })], {
			server: 'web-9',
			boot: { failedAt: iso(10_000), reason: null },
		});
		expect(agentEvents([a, b, c, d]).map((e) => [e.at, e.tone, e.text])).toEqual([
			[iso(3_600_000), 'g', 'backup done'],
			[iso(60_000), 'r', 'backup failed · disk full'],
			[iso(30_000), 'r', 'backup failed'],
			[iso(20_000), 'r', 'These parts did not come back: Redis.'],
			[iso(10_000), 'r', 'not every part came back after a restart'],
			['2026-12-02T09:12:00.000Z', 'v', `release ${release} live`],
		]);
		// A folder of another name: when the first of its containers started; with no start read, no event.
		const named = frame([box('api-1', { release: 'staging-hotfix', startedAt: iso(9000) })]);
		const silent = frame([box('api-1', { release: 'staging-quiet', startedAt: null })], { server: 'app-2' });
		expect(agentEvents([named, silent]).map((e) => [e.at, e.text])).toEqual([
			[iso(9000), 'release staging-hotfix live'],
		]);
		expect(releaseTime(release)).toBe('2026-12-02T09:12:00.000Z');
		expect(releaseTime('20261302-091200-4b1c9e2a')).toBeNull();
		expect(releaseTime('staging-hotfix')).toBeNull();
		// Its hour and minute in this computer's time, as Events' clock writes them.
		expect(releaseTag(release)).toBe(
			new Date('2026-12-02T09:12:00.000Z').toTimeString().slice(0, 5).replace(':', ''),
		);
		expect(releaseTag('staging-20261205-1000')).toBe('1000');
	});
});

describe('a server’s words from its agent (D2.3, P3, P1)', () => {
	it('says how long it has been up and what fills its disk', () => {
		expect(upWords(frame([]))).toBe('up 12 d');
		expect(upWords(frame([], { host: { ...frame([]).host, uptimeS: null } }))).toBeNull();
		expect(diskLineOf(frame([]))).toBe('16 of 80 GB');
		expect(
			diskLineOf(
				frame([], {
					volumes: [
						{ name: 'a', compose: 'mongo_data', bytes: 1.5 * GIB },
						{ name: 'b', compose: '', bytes: null },
					],
				}),
			),
		).toBe('16 of 80 GB · volumes 1.5 GB');
		expect(diskLineOf(frame([], { host: { ...frame([]).host, diskTotal: null } }))).toBeNull();
		expect(diskLineOf(frame([], { host: { ...frame([]).host, diskUsed: null } }))).toBeNull();
	});

	it('names its trouble as P1 does: stopped or restarting first, then unhealthy, then near its limit', () => {
		expect(troubleOf(frame([box('api-1'), box('worker', { mem: 900 * MIB, memLimit: GIB })]))).toBe(
			'worker near limit',
		);
		expect(troubleOf(frame([box('worker', { mem: null, memLimit: GIB })]))).toBeNull();
		expect(troubleOf(frame([box('api-1', { health: 'unhealthy' }), box('worker', { state: 'dead' })]))).toBe(
			'worker stopped',
		);
		// Stopped on purpose (the old copy a data move keeps, under restart: unless-stopped) is no trouble; killed for
		// its memory is.
		expect(troubleOf(frame([box('mongo', { state: 'exited' })]))).toBeNull();
		expect(troubleOf(frame([box('mongo', { state: 'exited', oomKilled: true })]))).toBe('mongo stopped');
		expect([keptStopped({ state: 'exited' }), keptStopped({ state: 'running' })]).toEqual([true, false]);
		expect(troubleOf(frame([box('worker', { state: 'restarting' })]))).toBe('worker restarting');
		expect(troubleOf(frame([box('worker', { state: 'paused' })]))).toBe('worker paused');
		expect(troubleOf(frame([box('api-1', { health: 'unhealthy' })]))).toBe('api-1 unhealthy');
		// A container with no limit of its own is never "near limit".
		expect(troubleOf(frame([box('api-1', { mem: 4 * GIB, memLimit: 4 * GIB })]))).toBeNull();
	});

	it('knows whether the environment’s agents send, went silent, wait or are not linked', () => {
		expect(agentsState([], false)).toBeNull();
		expect(agentsState([], true)).toBe('none');
		expect(agentsState([seen(), seen({ silent: true })], true)).toBe('live');
		expect(agentsState([seen({ silent: true })], true)).toBe('silent');
		expect(agentsState([seen({ lastAt: null })], true)).toBe('waiting');
		const when = new Date(now - 300_000).toTimeString().slice(0, 5);
		expect(silentSince([seen({ lastAt: iso(600_000) }), seen({ lastAt: iso(300_000) })])).toBe(
			`silent since ${when}`,
		);
		expect(silentSince([seen({ lastAt: null })])).toBe('silent');
	});

	it('draws the title row’s pill: LIVE, SILENT or —', () => {
		expect(livePill(false, false, null, false)).toBe('live');
		expect(livePill(false, true, null, false)).toBe('off');
		expect(livePill(true, false, 'live', false)).toBe('live');
		expect(livePill(true, false, 'silent', true)).toBe('silent');
		expect(livePill(true, false, 'none', true)).toBe('live');
		expect(livePill(true, false, 'waiting', false)).toBe('off');
	});
});

describe('the alerts of the environment on the top switch, and a container’s life on its timeline (D2.6, P8)', () => {
	it('keeps a server’s alerts to its environment and shows the console’s own under every one', () => {
		const server = alert({ rule: 'container-memory', subject: 'staging/app-1/saha-textile-api-1' });
		expect(alertIn(server, 'staging')).toBe(true);
		expect(alertIn(server, 'production')).toBe(false);
		// An alert about no server shows under every environment (review R3 #2).
		expect(alertIn(alert(), 'local')).toBe(true);
		expect(alertIn(alert({ rule: 'key-expiring', subject: 'GitHub key' }), 'production')).toBe(true);
	});

	it('finds the container an alert is about', () => {
		expect(alertContainer(alert())).toBe('saha-textile-worker');
		expect(alertContainer(alert({ rule: 'disk', subject: 'mac' }))).toBeNull();
		expect(alertContainer(alert({ subject: 'gone' }))).toBeNull();
		expect(alertContainer(alert({ rule: 'container-memory', subject: 'staging/app-1/saha-textile-api-1' }))).toBe(
			'saha-textile-api-1',
		);
		expect(alertContainer(alert({ rule: 'agent-silent', subject: 'staging/app-1' }))).toBeNull();
	});

	it('writes its stop and how soon it was back, as D2.6 and P8 do', () => {
		const a = alert();
		const killed = { started: iso(297_000), finished: iso(300_000), oomKilled: true, restarts: 1 };
		expect(lifeLines(a, killed, now, false)).toEqual([
			{ at: iso(300_000), tone: 'r', text: 'container killed · out of memory · back in 3 s' },
		]);
		expect(lifeLines(a, killed, now, true)[0]?.text).toBe('killed · back in 3 s');
		const stopped = { started: iso(900_000), finished: iso(300_000), oomKilled: false, restarts: 0 };
		expect(lifeLines(a, stopped, now, true)).toEqual([{ at: iso(300_000), tone: 'a', text: 'stopped' }]);
		const slow = { ...killed, started: iso(0) };
		expect(lifeLines(a, slow, now, true)[0]?.text).toBe('killed · back in 5 min');
		// A server's agent gives only the start: it started again inside the alert's time.
		const again = { started: iso(120_000), finished: null, oomKilled: true, restarts: 2 };
		expect(lifeLines(a, again, now, false)[0]).toEqual({
			at: iso(120_000),
			tone: 'r',
			text: 'container started again · out of memory',
		});
		expect(lifeLines(a, { ...again, oomKilled: false }, now, true)[0]).toMatchObject({
			tone: 'a',
			text: 'started again',
		});
		expect(lifeLines(a, { ...again, restarts: 0 }, now, true)).toEqual([]);
		expect(lifeLines(a, { ...again, started: iso(3_600_000) }, now, true)).toEqual([]);
		// Outside an ended alert's time, or with no life read, nothing.
		expect(lifeLines(alert({ resolvedAt: iso(500_000) }), killed, now, true)).toEqual([]);
		expect(lifeLines(a, null, now, true)).toEqual([]);
	});
});

describe('the Processes honeycombs (d-74, d-75)', () => {
	const table = (over: Partial<ProductTable> = {}): ProductTable => ({
		title: 'Where the CPU goes now',
		columns: [
			{ key: 'name', label: 'Container', mono: true },
			{ key: 'cpu', label: 'CPU %', mono: true },
		],
		rows: [
			{
				id: 'a',
				name: 'saha-textile-stack-meilisearch-1',
				cells: { name: 'saha-textile-stack-meilisearch-1', cpu: 12.4 },
				tone: null,
			},
			{ id: 'b', name: 'saha-textile-redis', cells: { cpu: 140 }, tone: null },
			{ id: 'c', name: 'saha-textile-api', cells: { name: 'saha-textile-api', cpu: '—' }, tone: null },
		],
		empty: 'No stats.',
		opens: false,
		hex: { group: 'this computer', label: 'name', value: 'cpu' },
		...over,
	});

	it('draws a hexagon a row, named without the stack’s prefix and coloured by its CPU', () => {
		expect(productHex(table())).toEqual([
			{
				k: 'hex',
				groups: [
					{
						name: 'this computer',
						cells: [
							{
								label: 'stack-meilisea',
								value: 12,
								title: 'saha-textile-stack-meilisearch-1 · CPU % 12.4',
							},
							{ label: 'redis', value: 100, title: 'saha-textile-redis · CPU % 140' },
							// No figure: drawn as nothing read, never 0 (review R3 #10).
							{ label: 'api', value: null, title: 'saha-textile-api · CPU % —' },
						],
					},
				],
			},
		]);
	});

	it('draws none for a table that asks for none or has no rows, and names an unknown column by its key', () => {
		expect(productHex(table({ hex: undefined }))).toEqual([]);
		expect(productHex(table({ rows: [] }))).toEqual([]);
		const odd = productHex(table({ hex: { group: 'g', label: 'pid', value: 'load' } }));
		expect(odd[0]?.groups[0]?.cells[2]).toEqual({ label: 'api', value: null, title: 'saha-textile-api · load —' });
	});
});

describe('unknown figures are never drawn as zero (review R3 #10)', () => {
	it('says — for a minute with no requests, and leaves it out of the p95 line', () => {
		const [, p95] = requestFigures({
			series: [
				[now - 120_000, 200, 0, 60],
				[now - 60_000, 300, 0, 60],
				[now, null, 0, 0],
			],
		} as never);
		expect([p95?.value, p95?.unit, p95?.line]).toEqual(['—', '', [200, 300]]);
		const [, quiet] = requestFigures({ series: [[now, 250, 0, 60]] } as never);
		expect([quiet?.value, quiet?.unit]).toEqual(['250', 'ms']);
	});

	it('draws a hexagon nothing measured in the kit’s colour for no reading, without a glow', () => {
		TestBed.resetTestingModule();
		const f = TestBed.createComponent(KitHex);
		f.componentRef.setInput('groups', [
			{
				name: 'blr1',
				cells: [
					{ label: 'web-1', value: null, title: 'web-1 · not measured yet' },
					{ label: 'app-1', value: 90, title: 'app-1' },
				],
			},
		]);
		f.detectChanges();
		const [unread, hot] = [...(f.nativeElement as HTMLElement).querySelectorAll('polygon')];
		expect(unread?.getAttribute('fill')).toBe('rgba(134, 167, 187, 0.25)');
		expect(unread?.style.filter).toBe('none');
		expect(hot?.style.filter).toContain('9px');
		const [inkUnread, inkHot] = [...(f.nativeElement as HTMLElement).querySelectorAll('text')];
		expect([inkUnread?.getAttribute('fill'), inkHot?.getAttribute('fill')]).toEqual(['#e2f6ff', '#021019']);
	});
});

describe('a server container stopped on purpose (review R3 #6)', () => {
	const docker = (over: Record<string, unknown>[], stats: Record<string, unknown>[], memoryTotal: number | null) =>
		({ at, reachable: true, version: null, cpus: 2, memoryTotal, containers: over, stats }) as DockerSnapshot;
	const row = (name: string, state: string, oomKilled = false) => ({
		name,
		image: 'mongo:9.0.4',
		state,
		status: state,
		ports: '',
		restarts: 0,
		startedAt: iso(60_000),
		health: 'none',
		oomKilled,
	});
	const stat = (name: string, memoryBytes: number | null, memoryLimitBytes: number | null) => ({
		name,
		cpuPercent: 1,
		memoryBytes,
		memoryLimitBytes,
		netRxBytes: null,
		netTxBytes: null,
		blockReadBytes: null,
		blockWriteBytes: null,
		pids: 1,
	});

	it('lists the kept old copy as kept stopped, never as a warning; this Mac’s stopped ones as before', () => {
		const d = docker(
			[
				row('saha-textile-mongo', 'exited'),
				row('saha-textile-worker', 'exited'),
				row('saha-textile-redis', 'exited', true),
			],
			[],
			4 * GIB,
		);
		const rows = fleetRows(d, [], [], now, true);
		expect(rows.map((r) => [r.short, r.up, r.warn])).toEqual([
			['worker', 'kept stopped', false],
			['mongo', 'kept stopped (old copy)', false],
			['redis', 'exited', true],
		]);
		expect(fleetRows(d, [], [], now).map((r) => [r.up, r.warn])[1]).toEqual(['exited', true]);
	});

	it('words an opened phone row with its memory and share, or — for what is not known', () => {
		const d = docker(
			[
				row('saha-textile-api', 'running'),
				row('saha-textile-shop', 'running'),
				row('saha-textile-edge', 'running'),
			],
			[
				stat('saha-textile-api', 512 * MIB, GIB),
				stat('saha-textile-shop', 256 * MIB, null),
				stat('saha-textile-edge', null, null),
			],
			null,
		);
		expect(fleetRows(d, [], [], now).map((r) => [r.short, r.openSub])).toEqual([
			['edge', '—'],
			['shop', '256 MB · —'],
			['api', '512 MB · 50%'],
		]);
	});
});
