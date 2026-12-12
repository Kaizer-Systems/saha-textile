import { describe, expect, it, vi } from 'vitest';

import { FamiliesG2Controller } from './families-g2.controller.js';
import {
	CHECKS,
	FAILED_SIZE_MS,
	FamiliesG2Service,
	MEASURED,
	PAGE_CAP,
	SIZE_MS,
	cpuPoints,
	policyBeats,
	serviceName,
	usedPoints,
	windowSeconds,
} from './families-g2.service.js';
import { VendorError } from '../vendors/http.js';

import type { ProductCtx } from '../products/kit.js';
import type { ProductsService } from '../products/products.service.js';
import type { VendorAnswer } from '@saha-textile/release-console-contracts';

const NOW = Date.parse('2026-12-07T06:00:00.000Z');
const CTX = { key: 'k', zones: ['sahatextile.com'] } as unknown as ProductCtx;
const ok = <T>(data: T): VendorAnswer<T> => ({ state: 'ok', readAt: new Date(NOW).toISOString(), data });

function make(context: VendorAnswer<ProductCtx> = ok(CTX)) {
	const products = { readContext: vi.fn(async () => context) } as unknown as ProductsService;
	const s = new FamiliesG2Service(products);
	s.now = () => NOW;
	return s;
}
const data = <T>(a: VendorAnswer<T>): T => {
	if (a.state !== 'ok') throw new Error(a.message);
	return a.data;
};
/** A monitoring answer: one series per labels, its points. */
const series = (...list: [Record<string, string>, [number, number][]][]) => ({
	data: { result: list.map(([metric, values]) => ({ metric, values: values.map(([t, v]) => [t, String(v)]) })) },
});

describe('the R2 reads’ figures', () => {
	it('reads a policy’s window, a CPU share from seconds per mode, and a share used from free and size', () => {
		expect([windowSeconds('5m'), windowSeconds('1h'), windowSeconds('soon')]).toEqual([300, 3600, 300]);
		const cpu = series(
			[
				{ mode: 'idle' },
				[
					[0, 10],
					[60, 40],
					[120, 40],
				],
			],
			[
				{ mode: 'user' },
				[
					[0, 10],
					[60, 40],
					[120, 40],
				],
			],
		);
		// Half the time idle, then a reading where nothing moved (skipped).
		expect(cpuPoints(cpu)).toEqual([[60, 50]]);
		expect(cpuPoints(null)).toEqual([]);
		const free = series(
			[{ mountpoint: '/boot' }, [[0, 9]]],
			[
				{ mountpoint: '/' },
				[
					[0, 25],
					[60, 10],
				],
			],
		);
		const size = series([{ mountpoint: '/boot' }, [[0, 10]]], [{ mountpoint: '/' }, [[0, 100]]]);
		expect(usedPoints(free, size, (l) => l['mountpoint'] === '/')).toEqual([[0, 75]]);
		expect(usedPoints(free, size)).toEqual([[0, 10]]);
		expect(usedPoints(free, null)).toEqual([]);
	});

	it('marks each window over the threshold failed, near it slow, under it ok, unmeasured none, the worst droplet first', () => {
		const beats = policyBeats(
			[
				[
					[0, 50],
					[300, 75],
					[600, 95],
				],
				[[0, 85]],
			],
			0,
			300,
			'GreaterThan',
			80,
		);
		expect(beats.slice(0, 4)).toEqual(['failed', 'slow', 'failed', 'none']);
		expect(beats).toHaveLength(CHECKS);
		const low = policyBeats(
			[
				[
					[0, 5],
					[300, 10.5],
					[600, 20],
				],
			],
			0,
			300,
			'LessThan',
			10,
		);
		expect(low.slice(0, 3)).toEqual(['failed', 'slow', 'ok']);
	});

	it('names a product charge by its service', () => {
		expect(serviceName('Spaces Subscription')).toBe('Spaces');
		expect(serviceName('Droplets')).toBe('Droplets');
		expect(serviceName(' Usage')).toBe(' Usage');
	});
});

describe('DigitalOcean › Spaces: each bucket’s size (G-14)', () => {
	const page = (sizes: (number | string)[], next = '') =>
		`<ListBucketResult>${sizes.map((s) => `<Contents><Key>k</Key><Size>${s}</Size></Contents>`).join('')}<IsTruncated>${next ? 'true' : 'false'}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ''}</ListBucketResult>`;

	it('adds up each bucket’s list a thousand at a time, says which have a CDN, and keeps the sizes for an hour', async () => {
		const s = make();
		s.bucketList = async () => [
			{ name: 'saha-textile-media', created: '', region: 'sgp1' },
			{ name: 'saha-textile-media-dev', created: '', region: 'sgp1' },
		];
		s.doMaybe = vi.fn(async () => [{ origin: 'saha-textile-media.sgp1.digitaloceanspaces.com' }]);
		const s3 = vi.fn(async (_c: ProductCtx, path: string, _r: string, bucket: string) => {
			if (bucket === 'saha-textile-media-dev')
				throw new VendorError('Spaces answered 403 to /: AccessDenied.', 403);
			return path.includes('continuation-token=a%2Bb') ? page([5, 'x']) : page([1000, 2000], 'a+b');
		});
		s.s3 = s3;
		const a = data(await s.spaces('p', 'r'));
		expect(a.buckets).toEqual([
			{
				name: 'saha-textile-media',
				region: 'sgp1',
				cdn: true,
				bytes: 3005,
				objects: 4,
				partial: false,
				error: '',
			},
			{
				name: 'saha-textile-media-dev',
				region: 'sgp1',
				cdn: false,
				bytes: null,
				objects: null,
				partial: false,
				error: 'Spaces answered 403 to /: AccessDenied.',
			},
		]);
		expect(s3).toHaveBeenCalledTimes(3);
		await s.spaces('p', 'r');
		expect(s3).toHaveBeenCalledTimes(3);
		s.now = () => NOW + SIZE_MS;
		await s.spaces('p', 'r');
		expect(s3).toHaveBeenCalledTimes(6);
	});

	it('stops at the page cap and says the size is at least that, and stops when a truncated page names no next', async () => {
		const s = make();
		s.bucketList = async () => [{ name: 'big', created: '', region: 'sgp1' }];
		s.doMaybe = async () => [];
		s.s3 = vi.fn(async () => page([1], 'more'));
		expect(data(await s.spaces('p', 'r')).buckets[0]).toMatchObject({ objects: PAGE_CAP, partial: true });
		const t = make();
		t.bucketList = async () => [{ name: 'odd', created: '', region: 'sgp1' }];
		t.doMaybe = async () => [];
		t.s3 = vi.fn(async () => '<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>');
		expect(data(await t.spaces('p', 'r')).buckets[0]).toMatchObject({ objects: 0, partial: false });
		expect(t.s3).toHaveBeenCalledTimes(1);
	});

	it('passes on why DigitalOcean is not readable, and says when the vendor could not be reached', async () => {
		const none = make({ state: 'not-connected', message: 'Link a key.' });
		expect(await none.spaces('p', 'r')).toEqual({ state: 'not-connected', message: 'Link a key.' });
		const s = make();
		s.bucketList = async () => {
			throw new Error('socket hang up');
		};
		expect(await s.spaces('p', 'r')).toEqual({
			state: 'error',
			message: 'The vendor could not be reached: socket hang up',
		});
	});
});

describe('DigitalOcean › Monitoring: each alert policy’s last 60 checks (G-16)', () => {
	const DROPLETS = [
		{ id: 1, name: 'saha-textile-staging', tags: ['staging'] },
		{ id: 2, name: 'saha-textile-production', tags: ['production'] },
	];
	const policy = (over: Record<string, unknown>) => ({
		uuid: 'u',
		description: 'High',
		type: 'v1/insights/droplet/cpu',
		compare: 'GreaterThan',
		value: 80,
		window: '5m',
		entities: [],
		tags: [],
		alerts: { email: ['a@b.test'], slack: [] },
		enabled: true,
		...over,
	});

	it('is empty without a policy, and passes on why DigitalOcean is not readable', async () => {
		const s = make();
		s.doMaybe = vi.fn(async () => []);
		expect(data(await s.policies('p', 'r'))).toEqual({ policies: [] });
		expect(s.doMaybe).toHaveBeenCalledTimes(1);
		expect((await make({ state: 'error', message: 'No.' }).policies('p', 'r')).state).toBe('error');
	});

	it('measures each kind it knows from DigitalOcean’s monitoring, for the droplets each policy watches', async () => {
		const s = make();
		const end = Math.floor(NOW / 1000 / 300) * 300;
		const t = end - 150;
		s.doMaybe = vi.fn(async (_k: string, path: string) =>
			path === '/droplets'
				? DROPLETS
				: [
						policy({ entities: ['1'] }),
						policy({
							uuid: 'm',
							type: 'v1/insights/droplet/memory_utilization_percent',
							tags: ['production'],
							alerts: { email: [], slack: [{ channel: 'ops' }] },
						}),
						policy({ uuid: 'd', type: 'v1/insights/droplet/disk_utilization_percent', value: 85 }),
						policy({
							uuid: 'l',
							type: 'v1/insights/droplet/load_1',
							compare: 'LessThan',
							value: 1,
							window: '1h',
						}),
						policy({ uuid: 'b', type: 'v1/insights/droplet/public_outbound_bandwidth', enabled: false }),
						policy({ uuid: 'g', entities: ['99'] }),
					],
		);
		const metric = vi.fn(async (_k: string, path: string) => {
			if (path.includes('/cpu?'))
				return series(
					[
						{ mode: 'idle' },
						[
							[t - 60, 0],
							[t, 6],
						],
					],
					[
						{ mode: 'user' },
						[
							[t - 60, 0],
							[t, 54],
						],
					],
				);
			if (path.includes('memory_available')) return series([{}, [[t, 5]]]);
			if (path.includes('memory_total')) return series([{}, [[t, 100]]]);
			if (path.includes('filesystem_free'))
				return path.includes('host_id=2') ? null : series([{ mountpoint: '/' }, [[t, 20]]]);
			if (path.includes('filesystem_size')) return series([{ mountpoint: '/' }, [[t, 100]]]);
			if (path.includes('load_1')) throw new Error('down');
			return null;
		});
		s.doMetric = metric;
		const rows = data(await s.policies('p', 'r')).policies;
		const [cpu, mem, disk, load, bandwidth, gone] = rows;
		expect(cpu).toMatchObject({
			rule: 'CPU > 80% for 5m',
			on: 'saha-textile-staging',
			tell: 'email',
			enabled: true,
			note: '',
		});
		expect(cpu?.beats.at(-1)).toBe('failed');
		expect(cpu?.beats.slice(0, -1).every((b) => b === 'none')).toBe(true);
		expect(mem).toMatchObject({
			rule: 'Memory > 80% for 5m',
			on: 'saha-textile-production, tag production',
			tell: 'Slack',
		});
		expect(mem?.beats.at(-1)).toBe('failed');
		expect(disk).toMatchObject({ rule: 'Disk > 85% for 5m', on: 'saha-textile-staging, saha-textile-production' });
		expect(disk?.beats.at(-1)).toBe('slow');
		expect(load).toMatchObject({
			rule: 'Load (1 min) < 1 for 1h',
			note: 'DigitalOcean measured nothing yet (its metrics agent).',
		});
		expect(bandwidth).toMatchObject({
			rule: 'public_outbound_bandwidth > 80 for 5m',
			enabled: false,
			note: 'The console does not measure this kind of alert.',
		});
		expect(bandwidth?.beats.every((b) => b === 'none')).toBe(true);
		expect(gone).toMatchObject({ on: 'its droplets are gone', note: 'No droplet to measure.' });
		expect(Object.keys(MEASURED)).toContain('v1/insights/droplet/load_15');
	});

	it('reads the load of the window it is asked for, and watches every droplet when a policy names none', async () => {
		const s = make();
		s.doMaybe = vi.fn(async (_k: string, path: string) =>
			path === '/droplets' ? [] : [policy({ type: 'v1/insights/droplet/load_5', alerts: {} })],
		);
		const row = data(await s.policies('p', 'r')).policies[0];
		expect(row).toMatchObject({ on: 'all droplets', tell: '', note: 'No droplet to measure.' });
		const t = make();
		const at = Math.floor(NOW / 1000 / 300) * 300 - 100;
		t.doMaybe = vi.fn(async (_k: string, path: string) =>
			path === '/droplets' ? DROPLETS.slice(0, 1) : [policy({ type: 'v1/insights/droplet/load_15', value: 2 })],
		);
		t.doMetric = vi.fn(async (_k: string, path: string) =>
			path.includes('/load_15?') ? series([{}, [[at, 0.5]]]) : null,
		);
		expect(data(await t.policies('p', 'r')).policies[0]?.beats.at(-1)).toBe('ok');
	});
});

describe('Cloudflare › Security: the last day’s events (G-17)', () => {
	const zone = { id: 'z1', name: 'sahatextile.com', account: 'a', plan: 'Free Website', raw: {} };
	const event = {
		action: 'block',
		clientCountryName: 'NL',
		clientIP: '192.0.2.40',
		clientRequestHTTPMethodName: 'GET',
		clientRequestPath: '/.env',
		datetime: '2026-12-07T05:39:58Z',
		source: 'firewallManaged',
		description: 'Sensitive files',
	};

	it('reads the events newest first and the threats count over the same day', async () => {
		const s = make();
		s.cfZone = async () => zone;
		const graph = vi.fn(async (_c: ProductCtx, query: string, _v: Record<string, unknown>) =>
			query.includes('firewallEventsAdaptive')
				? { viewer: { zones: [{ firewallEventsAdaptive: [event] }] } }
				: {
						viewer: {
							zones: [{ httpRequests1hGroups: [{ sum: { threats: 20 } }, { sum: { threats: 4 } }] }],
						},
					},
		);
		s.cfGraph = graph;
		expect(data(await s.security('p', 'r'))).toEqual({
			zone: 'sahatextile.com',
			threats: 24,
			events: [
				{
					at: '2026-12-07T05:39:58Z',
					country: 'NL',
					action: 'block',
					ip: '192.0.2.40',
					method: 'GET',
					path: '/.env',
					source: 'firewallManaged',
					rule: 'Sensitive files',
				},
			],
		});
		expect(graph.mock.calls[0]?.[2]).toEqual({
			zone: 'z1',
			since: '2026-12-06T06:00:00.000Z',
			until: '2026-12-07T06:00:00.000Z',
		});
	});

	it('has no threats count when Cloudflare gives none, and says so when it gives no events', async () => {
		const s = make();
		s.cfZone = async () => zone;
		s.cfGraph = async (_c: ProductCtx, query: string) =>
			query.includes('firewallEventsAdaptive') ? { viewer: { zones: [{}] } } : null;
		expect(data(await s.security('p', 'r'))).toEqual({ zone: 'sahatextile.com', threats: null, events: [] });
		s.cfGraph = async () => null;
		expect(await s.security('p', 'r')).toEqual({
			state: 'error',
			message: 'Cloudflare did not return the security events for this key (it needs Analytics read).',
		});
		expect((await make({ state: 'not-connected', message: 'No edge.' }).security('p', 'r')).state).toBe(
			'not-connected',
		);
	});
});

describe('Governance › Costs: DigitalOcean’s bill (G-24)', () => {
	it('reads this month by service from its preview and the months before from the invoices', async () => {
		const s = make();
		s.doRead = vi.fn(async () => ({
			invoice_preview: { invoice_uuid: 'prev', invoice_period: '2026-12', amount: '36.00' },
			invoices: [
				{ invoice_period: '2026-11', amount: '5.00' },
				{ invoice_period: '2026-10', amount: 0 },
				{ invoice_period: '', amount: '1' },
				{ invoice_period: '2026-09', amount: 'n/a' },
			],
		}));
		s.doMetric = vi.fn(async () => ({
			product_charges: {
				items: [
					{ name: 'Volumes', amount: '6.84' },
					{ name: 'Droplets', amount: '24.12' },
					{ name: 'Spaces Subscription', amount: '5.04' },
					{ name: 'Snapshots', amount: '0.00' },
				],
			},
		}));
		expect(data(await s.costs('p', 'r'))).toEqual({
			month: { period: '2026-12', amount: 36 },
			parts: [
				{ name: 'Droplets', amount: 24.12 },
				{ name: 'Volumes', amount: 6.84 },
				{ name: 'Spaces', amount: 5.04 },
			],
			months: [
				{ period: '2026-09', amount: 0 },
				{ period: '2026-10', amount: 0 },
				{ period: '2026-11', amount: 5 },
			],
		});
		expect(s.doMetric).toHaveBeenCalledWith('k', '/customers/my/invoices/prev/summary');
	});

	it('has no month before its preview exists, no split when the summary fails, and says when the key may not read billing', async () => {
		const s = make();
		s.doRead = async () => ({});
		s.doMetric = vi.fn(async () => null);
		expect(data(await s.costs('p', 'r'))).toEqual({ month: null, parts: [], months: [] });
		expect(s.doMetric).not.toHaveBeenCalled();
		s.doRead = async () => ({ invoice_preview: { invoice_uuid: 'x', invoice_period: '2026-12', amount: '1' } });
		s.doMetric = async () => {
			throw new Error('down');
		};
		expect(data(await s.costs('p', 'r')).parts).toEqual([]);
		s.doRead = async () => {
			throw new VendorError('DigitalOcean refused /v2/customers/my/invoices for this key (403).', 403);
		};
		expect(await s.costs('p', 'r')).toEqual({
			state: 'error',
			message: 'DigitalOcean refused /v2/customers/my/invoices for this key (403).',
		});
		expect((await make({ state: 'not-connected', message: 'x' }).costs('p', 'r')).state).toBe('not-connected');
	});
});

describe('the family reads’ addresses', () => {
	it('hand each read to the service', async () => {
		const answer = ok({});
		const families = {
			spaces: vi.fn(async () => answer),
			policies: vi.fn(async () => answer),
			security: vi.fn(async () => answer),
			costs: vi.fn(async () => answer),
		} as unknown as FamiliesG2Service;
		const c = new FamiliesG2Controller(families);
		for (const read of ['spaces', 'policies', 'security', 'costs'] as const) {
			expect(await c[read]('p', 'r')).toBe(answer);
			expect(families[read]).toHaveBeenCalledWith('p', 'r');
		}
	});
});

describe('the vendor reads the R2 pictures use', () => {
	it('reads Spaces signed with the console’s Spaces key, DigitalOcean with GETs and Cloudflare by its query', async () => {
		const seen: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: URL | string, init?: { method?: string }) => {
				const u = String(url);
				seen.push(`${init?.method ?? 'GET'} ${u.replace(/^https:\/\//, '')}`);
				if (u.includes('digitaloceanspaces.com'))
					return new Response(
						u.includes('list-type')
							? '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'
							: '<ListAllMyBucketsResult><Bucket><Name>b1</Name><CreationDate>2026-12-01</CreationDate></Bucket></ListAllMyBucketsResult>',
					);
				if (u.includes('/cdn/endpoints')) return new Response('{}', { status: 403 });
				if (u.includes('/zones?name='))
					return Response.json({ result: [{ id: 'z9', account: { id: 'a' }, plan: { name: 'Free' } }] });
				if (u.endsWith('/graphql')) return Response.json({ data: { viewer: {} } });
				return Response.json({ invoices: [], ok: true });
			}),
		);
		const s = new FamiliesG2Service({} as ProductsService);
		const ctx = {
			key: 'g2-reads-key',
			zones: ['sahatextile.com'],
			keyRefs: [],
			consoleKey: (name: string) => `${name}-value`,
		} as unknown as ProductCtx;
		expect(await s.bucketList(ctx)).toEqual([{ name: 'b1', created: '2026-12-01', region: 'sgp1' }]);
		expect(await s.s3(ctx, '/?list-type=2', 'sgp1', 'b1')).toContain('IsTruncated');
		expect(await s.doMaybe('g2-reads-key', '/cdn/endpoints', 'endpoints')).toEqual([]);
		expect(await s.doRead('g2-reads-key', '/customers/my/invoices')).toEqual({ invoices: [], ok: true });
		expect(await s.doMetric('g2-reads-key', '/monitoring/alerts')).toEqual({ invoices: [], ok: true });
		expect((await s.cfZone(ctx)).id).toBe('z9');
		expect(await s.cfGraph(ctx, 'query { viewer }', {})).toEqual({ viewer: {} });
		expect(seen.filter((x) => !x.startsWith('GET '))).toEqual(['POST api.cloudflare.com/client/v4/graphql']);
		expect(s.now()).toBeGreaterThan(0);
		vi.unstubAllGlobals();
	});
});

describe('readings with a part missing', () => {
	it('counts a CPU with no idle reading as busy, and a listed object with no size as empty', async () => {
		expect(
			cpuPoints(
				series([
					{ mode: 'user' },
					[
						[0, 0],
						[60, 30],
					],
				]),
			),
		).toEqual([[60, 100]]);
		const s = make();
		s.bucketList = async () => [{ name: 'b', created: '', region: 'sgp1' }];
		s.doMaybe = async () => [];
		s.s3 = async () =>
			'<ListBucketResult><Contents><Key>k</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>';
		expect(data(await s.spaces('p', 'r')).buckets[0]).toMatchObject({ bytes: 0, objects: 1 });
	});
});

describe('DigitalOcean › Certificates (G-15)', () => {
	it('reads DigitalOcean’s certificates in the Domains shape, and passes on why it cannot', async () => {
		const s = make();
		s.doMaybe = vi.fn(async () => [
			{
				name: 'a',
				dns_names: ['sahatextile.com'],
				state: 'verified',
				type: 'lets_encrypt',
				not_after: '2027-01-28T00:00:00Z',
			},
			{ name: 'b', dns_names: [], state: 'pending', type: 'custom', not_after: '' },
		]);
		expect(data(await s.certificates('p', 'r'))).toEqual({
			certificates: [
				{
					zone: '',
					hosts: ['sahatextile.com'],
					status: 'verified',
					issuer: 'lets_encrypt',
					expiresOn: '2027-01-28T00:00:00Z',
				},
				{ zone: '', hosts: [], status: 'pending', issuer: 'uploaded', expiresOn: null },
			],
			hosts: [],
		});
		expect(s.doMaybe).toHaveBeenCalledWith('k', '/certificates', 'certificates');
		expect((await make({ state: 'not-connected', message: 'x' }).certificates('p', 'r')).state).toBe(
			'not-connected',
		);
		const families = { certificates: vi.fn(async () => ok({})) } as unknown as FamiliesG2Service;
		expect(await new FamiliesG2Controller(families).certificates('p', 'r')).toEqual(ok({}));
	});
});

describe('review R7 L12: a failed bucket listing', () => {
	it('is read again after a minute, while a size that was read is kept for the hour', async () => {
		const s = make();
		s.bucketList = async () => [{ name: 'b', created: '', region: 'sgp1' }];
		s.doMaybe = async () => [];
		let fail = true;
		s.s3 = vi.fn(async () => {
			if (fail) throw new VendorError('Spaces answered 503 to /.', 503);
			return '<ListBucketResult><Contents><Size>7</Size></Contents><IsTruncated>false</IsTruncated></ListBucketResult>';
		});
		expect(data(await s.spaces('p', 'r')).buckets[0]?.bytes).toBeNull();
		fail = false;
		// Within the minute the failure stands; after it the bucket is listed again.
		s.now = () => NOW + 30_000;
		expect(data(await s.spaces('p', 'r')).buckets[0]?.bytes).toBeNull();
		s.now = () => NOW + FAILED_SIZE_MS;
		expect(data(await s.spaces('p', 'r')).buckets[0]?.bytes).toBe(7);
		// The size read is kept for the hour.
		s.now = () => NOW + FAILED_SIZE_MS + SIZE_MS - 1;
		await s.spaces('p', 'r');
		expect(s.s3).toHaveBeenCalledTimes(2);
	});
});
