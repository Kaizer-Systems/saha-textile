import { describe, expect, it } from 'vitest';

import {
	byPart,
	clockSeconds,
	diskParts,
	edgeNow,
	gigabytes,
	liveMap,
	liveMapOfServers,
	mainPart,
	megabytes,
	memoryStack,
	partOf,
	perSecond,
	serviceName,
	share,
	size,
	tracedAs,
	upFor,
	valuesOf,
} from './fleet-pages';

import type { DockerSnapshot, MacSnapshot, Series } from '@saha-textile/release-console-contracts';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe('Fleet pages’ words and figures', () => {
	it('names containers by service and puts them in the layout’s groups', () => {
		expect(serviceName('saha-textile-api')).toBe('api');
		expect(
			[
				'edge',
				'storefront',
				'admin',
				'api',
				'api-2',
				'worker',
				'mongo',
				'redis',
				'stack-meilisearch-1',
				'release-console',
				'release-console-api-1',
				'x',
			].map((n) => partOf(`saha-textile-${n}`)),
		).toEqual(['web', 'web', 'web', 'app', 'app', 'app', 'data', 'data', 'data', 'tools', 'tools', 'tools']);
		expect(
			byPart([
				{ name: 'saha-textile-mongo' },
				{ name: 'saha-textile-edge' },
				{ name: 'saha-textile-api' },
				{ name: 'saha-textile-admin' },
			]).map((c) => c.name),
		).toEqual(['saha-textile-admin', 'saha-textile-edge', 'saha-textile-api', 'saha-textile-mongo']);
	});

	it('writes sizes, rates and shares as D2 does', () => {
		expect([size(null), size(undefined), size(412 * MIB), size(1.4 * GIB)]).toEqual(['—', '—', '412 MB', '1.4 GB']);
		expect([megabytes(null), megabytes(1402 * MIB)]).toEqual(['—', '1,402']);
		expect([gigabytes(9.3 * GIB), gigabytes(80 * GIB)]).toEqual(['9.3', '80']);
		expect([perSecond(null), perSecond(20 * MIB), perSecond(2.1 * MIB), perSecond(0.01 * MIB)]).toEqual([
			'—',
			'20',
			'2.1',
			'0.01',
		]);
		expect([share(1, 4), share(null, 4), share(1, null)]).toEqual([25, 0, 0]);
	});

	it('says how long since a moment, and its time', () => {
		const now = Date.parse('2026-12-05T12:00:00Z');
		expect(upFor(null, now)).toBe('—');
		expect(upFor('2026-12-05T11:07:00Z', now)).toBe('53 min');
		expect(upFor('2026-12-05T07:00:00Z', now)).toBe('5 h');
		expect(upFor('2026-11-23T12:00:00Z', now)).toBe('12 d');
		expect(upFor('2026-12-05T12:05:00Z', now)).toBe('0 min');
		expect(clockSeconds('2026-12-05T10:02:14Z')).toMatch(/^\d\d:\d\d:14$/);
	});

	it('reads a history line, or nothing', () => {
		const lines: Series[] = [{ source: 'mac', name: 'cpu', points: [[1, 5]] }];
		expect(valuesOf(lines, 'mac', 'cpu')).toEqual([5]);
		expect(valuesOf(lines, 'mac', 'mem')).toEqual([]);
		expect(valuesOf(undefined, 'mac', 'cpu')).toEqual([]);
	});

	it('stacks the three biggest containers and the others, as shares of the machine', () => {
		const line = (name: string, values: number[]): Series => ({
			source: `container:saha-textile-${name}`,
			name: 'mem',
			points: values.map((v, i) => [i, v]),
		});
		const lines = [
			line('a', [10, 10, 10]),
			line('b', [40, 40]),
			line('c', [20, 20]),
			line('d', [5, 5]),
			line('e', [1, 1]),
			{ source: 'container:saha-textile-a', name: 'cpu', points: [[0, 1]] } as Series,
		];
		const s = memoryStack(lines, 100);
		expect(s.names).toEqual(['b', 'c', 'a', 'others']);
		expect(s.series.map((x) => x.values)).toEqual([
			[40, 40],
			[20, 20],
			[10, 10],
			[6, 6],
		]);
		expect(memoryStack(lines.slice(0, 2), 100).names).toEqual(['b', 'a']);
		expect(memoryStack([], 100).series).toEqual([]);
		expect(memoryStack(lines, null).series).toEqual([]);
	});

	it('says what fills the disk, and nothing without the Mac’s disk', () => {
		const mac = { disk: { total: 100 * GIB, used: 60 * GIB, free: 40 * GIB } } as MacSnapshot;
		const d = diskParts(mac, { images: 20 * GIB, containers: 0, volumes: 5 * GIB, buildCache: 5 * GIB });
		expect(d?.parts.map((p) => [p.label, Math.round(p.pct)])).toEqual([
			['Images', 20],
			['Volumes', 5],
			['Build cache', 5],
			['Other', 30],
			['Free', 40],
		]);
		expect([d?.centre, d?.under, d?.used]).toEqual(['60%', 'of 100 GB', 60]);
		expect(d?.line).toBe('60 of 100 GB · images 20 GB · volumes 5.0 GB');
		expect(diskParts(mac, null)?.parts[3]?.pct).toBe(60);
		expect(diskParts({ disk: null } as unknown as MacSnapshot, null)).toBeNull();
		expect(diskParts(null, null)).toBeNull();
	});

	it('reads the edge’s last minute', () => {
		expect(edgeNow(undefined)).toBeNull();
		expect(edgeNow([[0, 211.6, 0.002, 600]])).toEqual({ perSecond: 10, p95: 212, errors: 0.2 });
		expect(edgeNow([[0, null, 0, 60]])?.p95).toBeNull();
	});

	it('fits a container’s name in its box on the map', async () => {
		const { mapLabel } = await import('./fleet-pages');
		expect(mapLabel('saha-textile-fy2526-audit-mongo')).toBe('audit-mongo');
		expect(mapLabel('saha-textile-stack-meilisearch-1')).toBe('meilisearch-1');
		expect(mapLabel('saha-textile-api')).toBe('api');
		expect(mapLabel('saha-textile-averyveryverylongname')).toBe('averyveryveryl');
	});

	it('names containers as the traces name their services', () => {
		expect(
			['storefront', 'worker', 'api', 'api-2', 'mongo', 'redis', 'meilisearch', 'edge', 'release-console'].map(
				(n) => tracedAs(`saha-textile-${n}`),
			),
		).toEqual(['shop', 'worker', 'API', 'API', 'MongoDB', 'Redis', 'search', null, null]);
	});
});

describe('the live map (D2.2)', () => {
	const c = (name: string, state = 'running') => ({
		name: `saha-textile-${name}`,
		image: name,
		state,
		status: 'Up',
		ports: '',
	});
	const st = (name: string, cpu: number, mem: number) => ({
		name: `saha-textile-${name}`,
		cpuPercent: cpu,
		memoryBytes: mem,
		memoryLimitBytes: 100,
		netRxBytes: 0,
		netTxBytes: 0,
		blockReadBytes: 0,
		blockWriteBytes: 0,
		pids: 1,
	});
	const docker = {
		containers: [c('edge'), c('storefront'), c('api'), c('worker'), c('mongo'), c('redis'), c('stopped', 'exited')],
		stats: [
			st('edge', 1, 10),
			st('storefront', 38, 50),
			st('api', 46, 54),
			st('worker', 64, 91),
			st('mongo', 18, 63),
		],
	} as unknown as DockerSnapshot;
	const links = [
		{ from: 'saha-textile-edge', to: 'saha-textile-storefront', connections: 2 },
		{ from: 'saha-textile-storefront', to: 'saha-textile-api', connections: 9 },
		{ from: 'saha-textile-api', to: 'saha-textile-mongo', connections: 4 },
		{ from: 'saha-textile-worker', to: 'saha-textile-redis', connections: 1 },
		{ from: 'saha-textile-mongo', to: 'saha-textile-api', connections: 1 },
		{ from: 'saha-textile-gone', to: 'saha-textile-api', connections: 1 },
	];
	const edge = { perSecond: 3.25, p95: 40, errors: 0.5 };
	const traced = [
		{ from: 'API', to: 'MongoDB', calls: 10, ms: 2.4 },
		{ from: 'shop', to: 'API', calls: 10, ms: 30 },
	];

	it('puts every running container in its group’s box, and the hot one in amber', () => {
		const m = liveMap(docker, links, 'traffic', edge, traced);
		expect(m.boxes.map((b) => b.label)).toEqual(['WEB · THIS MAC', 'APP · THIS MAC · RAM 91%', 'DATA · THIS MAC']);
		expect(m.nodes.map((n) => [n.label, n.right])).toEqual([
			['edge', '1% CPU'],
			['storefront', '38% CPU'],
			['api', '46% CPU'],
			['worker', 'RAM 91%'],
			['mongo', '18% CPU'],
			['redis', '0% CPU'],
		]);
		expect(m.nodes.find((n) => n.label === 'worker')?.stroke).toBe('#ffb547');
		expect(m.width).toBe(150 + 3 * 220);
		expect(
			liveMap({ containers: [c('mongo')], stats: [] } as unknown as DockerSnapshot, [], 'traffic', null, [])
				.width,
		).toBe(760);
	});

	it('draws a line for each connection, the visitors’ line first, with the mode’s words', () => {
		const m = liveMap(docker, links, 'traffic', edge, traced);
		expect(m.paths.map((p) => [p.key, p.label, p.anchor])).toEqual([
			['visitors', '3.3 req/s', 'start'],
			['saha-textile-edge>saha-textile-storefront', '2 open', 'start'],
			['saha-textile-storefront>saha-textile-api', '9 open', 'end'],
			['saha-textile-api>saha-textile-mongo', '4 open', 'end'],
			['saha-textile-worker>saha-textile-redis', '1 open', 'end'],
			['saha-textile-mongo>saha-textile-api', '1 open', 'start'],
		]);
		expect(m.paths.find((p) => p.key.startsWith('saha-textile-worker'))?.slow).toBe(true);
		const latency = liveMap(docker, links, 'latency', edge, traced);
		expect(latency.paths.map((p) => p.label)).toEqual(['p95 40 ms', '', '30 ms', '2 ms', '', '']);
		expect(latency.nodes.map((n) => n.right)).toEqual(['● 40 ms', '', '30 ms', '', '2 ms', '']);
		const errors = liveMap(docker, links, 'errors', { ...edge, perSecond: 12 }, []);
		expect(errors.paths[0]?.label).toBe('0.50% errors');
		expect(errors.nodes.map((n) => n.right)).toEqual(['0.50%', '', '', '', '', '']);
		expect(liveMap(docker, links, 'traffic', { ...edge, perSecond: 12 }, []).paths[0]?.label).toBe('12 req/s');
	});

	it('draws nothing to say without a request log, and a blank map with nothing running', () => {
		expect(liveMap(docker, [], 'latency', { ...edge, p95: null }, []).paths[0]?.label).toBe('');
		expect(liveMap(docker, [], 'latency', { ...edge, p95: null }, []).nodes[0]?.right).toBe('');
		expect(liveMap(docker, [], 'traffic', null, []).paths[0]?.label).toBe('');
		const empty = liveMap(null, [], 'traffic', null, []);
		expect([empty.nodes, empty.paths, empty.width]).toEqual([[], [], 760]);
		// A front end without an edge still gets the visitors' line.
		const noEdge = liveMap(
			{ containers: [c('admin')], stats: [] } as unknown as DockerSnapshot,
			[],
			'traffic',
			edge,
			[],
		);
		expect(noEdge.paths[0]?.key).toBe('visitors');
		expect(noEdge.nodes[0]?.right).toBe('0% CPU');
	});

	it('keys a server’s boxes by its name, so its lines still join', () => {
		const m = liveMap(docker, links, 'traffic', null, [], 'APP-1', 'app-1');
		expect(m.nodes.map((n) => [n.key, n.server]).slice(0, 2)).toEqual([
			['app-1/saha-textile-edge', 'app-1'],
			['app-1/saha-textile-storefront', 'app-1'],
		]);
		expect(m.paths[1]?.key).toBe('app-1/saha-textile-edge>app-1/saha-textile-storefront');
		expect(liveMap(docker, [], 'traffic', null, []).nodes[0]?.key).toBe('saha-textile-edge');
	});

	it('gives a server’s containers behind the edge their requests’ p95 and errors (owner msg 53, decision 7)', () => {
		const served = [
			{ container: 'saha-textile-storefront', p95: 120, errors: 0 },
			{ container: 'saha-textile-api', p95: null, errors: 2.5 },
		];
		const latency = liveMap(docker, links, 'latency', edge, [], 'APP-1', 'app-1', served);
		// The shop's p95 at its box and on the edge's line into it; the API (no p95) and the rest say nothing.
		expect(latency.nodes.map((n) => n.right)).toEqual(['● 40 ms', '120 ms', '', '', '', '']);
		expect(latency.paths.map((p) => p.label)).toEqual(['p95 40 ms', '120 ms', '', '', '', '']);
		const errors = liveMap(docker, links, 'errors', edge, [], 'APP-1', 'app-1', served);
		expect(errors.nodes.map((n) => n.right)).toEqual(['0.50%', '0.00%', '2.50%', '', '', '']);
		expect(errors.paths.map((p) => p.label)).toEqual(['0.50% errors', '0.00%', '', '', '', '']);
		// The traces' time wins over the edge's figures where tracing is on.
		expect(liveMap(docker, links, 'latency', edge, traced, 'APP-1', 'app-1', served).nodes[2]?.right).toBe('30 ms');
	});

	it('names what a server mostly runs, its tools aside', () => {
		expect(mainPart(['saha-textile-edge', 'saha-textile-api-1', 'saha-textile-api-2'])).toBe('app');
		expect(mainPart(['saha-textile-mongo', 'saha-textile-release-console-agent'])).toBe('data');
		expect(mainPart(['saha-textile-edge', 'saha-textile-mongo'])).toBe('web');
		expect(mainPart(['saha-textile-release-console-agent'])).toBe('tools');
		expect(mainPart([])).toBe('tools');
	});

	it('draws a box a server on several, placed as traffic flows, with each one’s own lines', () => {
		const of = (names: string[], hot = '') =>
			({
				containers: names.map((n) => c(n)),
				stats: names.map((n) => st(n, 5, n === hot ? 95 : 20)),
			}) as unknown as DockerSnapshot;
		const m = liveMapOfServers(
			[
				{ name: 'db-1', docker: of(['mongo', 'redis']), links: [] },
				{
					name: 'app-1',
					docker: of(['api-1', 'worker'], 'worker'),
					links: [{ from: 'saha-textile-api-1', to: 'saha-textile-worker', connections: 1 }],
				},
				{
					name: 'web-1',
					docker: of(['edge', 'storefront']),
					links: [{ from: 'saha-textile-edge', to: 'saha-textile-storefront', connections: 3 }],
				},
				{ name: 'empty', docker: { containers: [], stats: [] } as unknown as DockerSnapshot, links: [] },
			],
			'latency',
		);
		expect(m.boxes.map((b) => [b.label, b.part])).toEqual([
			['WEB-1', 'web'],
			['APP-1 · RAM 95%', 'app'],
			['DB-1', 'data'],
			['EMPTY', 'tools'],
		]);
		expect(m.nodes.map((n) => n.key)).toEqual([
			'web-1/saha-textile-edge',
			'web-1/saha-textile-storefront',
			'app-1/saha-textile-api-1',
			'app-1/saha-textile-worker',
			'db-1/saha-textile-mongo',
			'db-1/saha-textile-redis',
		]);
		expect(m.paths.map((p) => p.key)).toEqual([
			'visitors',
			'web-1/saha-textile-edge>web-1/saha-textile-storefront',
			'app-1/saha-textile-api-1>app-1/saha-textile-worker',
		]);
		expect(m.nodes.map((n) => n.right)).toEqual(['', '', '', '', '', '']);
		expect(m.width).toBe(150 + 4 * 220 + 50);
		// Two boxes with the same group sit by name.
		const twin = liveMapOfServers(
			[
				{ name: 'web-2', docker: of(['edge']), links: [] },
				{ name: 'web-1', docker: of(['edge']), links: [] },
			],
			'traffic',
		);
		expect(twin.boxes.map((b) => b.label)).toEqual(['WEB-1', 'WEB-2']);
		// The edge's figures on several servers: the visitors' line and the edge's line into the shop.
		const read = liveMapOfServers(
			[
				{
					name: 'web-1',
					docker: of(['edge', 'storefront']),
					links: [{ from: 'saha-textile-edge', to: 'saha-textile-storefront', connections: 3 }],
				},
			],
			'latency',
			edge,
			[{ container: 'saha-textile-storefront', p95: 90, errors: 0 }],
		);
		expect(read.paths.map((p) => p.label)).toEqual(['p95 40 ms', '90 ms']);
		expect(read.nodes.map((n) => n.right)).toEqual(['● 40 ms', '90 ms']);
	});
});

describe('one-line words in D2.4’s cells', () => {
	it('cuts long words with an ellipsis, and lists two mounts then how many more', async () => {
		const { short, mounts } = await import('./fleet-container');
		expect(short('mongod --replSet rs0 --bind_ip_all --auth', 20)).toBe('mongod --replSet rs…');
		expect(short('node', 20)).toBe('node');
		expect(mounts([])).toBe('none');
		expect(mounts(['volume /data/db', 'bind /run/secrets/a (read only)', 'bind /b', 'bind /c'])).toBe(
			'/data/db · /run/secrets/a (read only) · +2',
		);
	});
});
