import { describe, expect, it } from 'vitest';

import {
	type MapReading,
	alertsOf,
	crossConnections,
	environmentOf,
	frameOf,
	partsOf,
	privateIp,
	ramOf,
	serverName,
	vpcMaps,
} from './network-map.js';

import type { AgentFrame, Alert, LayoutServerPlan } from '@saha-textile/release-console-contracts';

const NOW = Date.parse('2026-12-07T04:30:00.000Z');
const ENVS = ['local', 'staging', 'production'];

const container = (name: string, service: string) => ({
	name,
	service,
	image: 'x',
	digest: '',
	state: 'running',
	health: 'healthy',
	restarts: 0,
	startedAt: null,
	release: null,
	oomKilled: false,
	cpu: 1,
	mem: 1,
	memLimit: null,
	netRx: 0,
	netTx: 0,
	blkRead: 0,
	blkWrite: 0,
});
function frame(server: string, over: Partial<AgentFrame> = {}, host: Partial<AgentFrame['host']> = {}): AgentFrame {
	return {
		v: 1,
		server,
		environment: 'production',
		at: new Date(NOW - 5000).toISOString(),
		seq: 1,
		host: {
			cores: [],
			cpu: 20,
			memTotal: 100,
			memUsed: 40,
			diskTotal: 100,
			diskUsed: 10,
			netRx: 0,
			netTx: 0,
			load1: 0,
			uptimeS: 0,
			...host,
		},
		containers: [],
		links: [],
		...over,
	};
}
const droplet = (id: number, name: string, vpc: string, over: Record<string, unknown> = {}) => ({
	id,
	name,
	vpc_uuid: vpc,
	tags: [] as string[],
	networks: {
		v4: [
			{ type: 'public', ip_address: '1.2.3.4' },
			{ type: 'private', ip_address: `10.0.0.${id}` },
		],
	},
	...over,
});
const alert = (subject: string) => ({ subject }) as Alert;
const planServer = (name: string, parts: string[], outbound: LayoutServerPlan['outbound'] = []) =>
	({ name, parts, outbound }) as unknown as LayoutServerPlan;

describe('reading a droplet', () => {
	it('finds its private address, or none', () => {
		expect(privateIp(droplet(11, 'web-1', 'v1'))).toBe('10.0.0.11');
		expect(privateIp({ networks: { v4: [{ type: 'public', ip_address: '1.2.3.4' }] } })).toBeNull();
		expect(privateIp({})).toBeNull();
	});

	it('knows its environment from the console tag, its layout tag or its name', () => {
		expect(environmentOf(droplet(1, 'x', 'v'), ENVS, { 'do:droplet:1': 'staging' })).toBe('staging');
		// A tag naming an environment the repository does not have is not believed.
		expect(environmentOf(droplet(1, 'x', 'v'), ENVS, { 'do:droplet:1': 'gone' })).toBeNull();
		expect(
			environmentOf(droplet(2, 'web-1', 'v', { tags: ['other', 'saha-textile-production-web-1'] }), ENVS, {}),
		).toBe('production');
		expect(environmentOf(droplet(3, 'saha-textile-staging', 'v'), ENVS, {})).toBe('staging');
		expect(environmentOf({ id: 4, name: 'stray' }, ENVS, {})).toBeNull();
	});

	it('names its server from its layout tag, else its own name', () => {
		const tagged = droplet(2, 'droplet-a', 'v', { tags: ['saha-textile-production-db-1'] });
		expect(serverName(tagged, 'production')).toBe('db-1');
		expect(serverName(tagged, 'staging')).toBe('droplet-a');
		expect(serverName(tagged, 'local')).toBe('droplet-a');
		expect(serverName(tagged, null)).toBe('droplet-a');
	});

	it("finds its server's agent, the parts it runs, its alerts and its memory", () => {
		const frames = [frame('web-1'), frame('saha-textile-staging', { environment: 'staging' })];
		expect(frameOf(frames, 'production', 'web-1', 'droplet-a')?.server).toBe('web-1');
		expect(frameOf(frames, 'staging', 'x', 'saha-textile-staging')?.server).toBe('saha-textile-staging');
		expect(frameOf(frames, null, 'web-1', 'x')?.server).toBe('web-1');
		expect(frameOf(frames, 'staging', 'web-1', 'x')).toBeNull();
		expect(
			partsOf(
				frame('a', {
					containers: [
						container('a-api-1', 'api'),
						container('a-api-2', 'api'),
						container('a-link-1', 'link'),
						container('a-edge-1', 'edge'),
					],
				}),
			),
		).toEqual(['api', 'edge']);
		const firing = [
			alert('production/web-1'),
			alert('production/web-1/api'),
			alert('production/web-10'),
			alert('staging/web-1'),
		];
		expect(alertsOf(firing, 'production', 'web-1')).toBe(2);
		expect(alertsOf(firing, null, 'web-1')).toBe(0);
		expect(ramOf(frame('a'))).toBe(40);
		expect(ramOf(frame('a', {}, { memUsed: null }))).toBeNull();
		expect(ramOf(frame('a', {}, { memTotal: 0 }))).toBeNull();
	});
});

describe('connections between servers', () => {
	it("counts each open connection into a server's link container on a part's port, to the server running it", () => {
		const web = frame('web-1', {
			containers: [container('w-api', 'api'), container('w-link', 'link')],
			links: [
				{ from: 'w-api', to: 'w-link', port: 27017, connections: 3 },
				{ from: 'w-api', to: 'w-link', port: 6379, connections: 2 },
				{ from: 'w-api', to: 'w-link', port: 7700, connections: 1 },
				// Not into the link container, a port no part uses, a part nobody else runs: none is a server's line.
				{ from: 'w-edge', to: 'w-api', port: 4000, connections: 9 },
				{ from: 'w-api', to: 'w-link', port: 1234, connections: 9 },
				{ from: 'w-api', to: 'w-link', port: 8080, connections: 9 },
			],
		});
		const where: Record<string, string> = { mongo: 'db-1', redis: 'db-1', search: 'search-1' };
		const runs = (part: string) => where[part] ?? null;
		const seen = crossConnections(new Map([['web-1', web]]), runs);
		expect([...seen.entries()].map(([k, v]) => [k, [...v.parts], v.connections])).toEqual([
			['web-1>db-1', ['mongo', 'redis'], 5],
			['web-1>search-1', ['search'], 1],
		]);
	});
});

const VPC = { id: 'v1', name: 'saha-textile-production', region: 'blr1', ip_range: '10.0.0.0/24' };
const PEER = { id: 'v2', name: 'saha-textile-tools', region: 'sgp1', ip_range: '10.104.0.0/20' };
const reading = (over: Partial<MapReading> = {}): MapReading => ({
	droplets: [],
	balancers: [],
	vpcs: [VPC, PEER, { id: 'v3', name: 'default-ams3', region: 'ams3', ip_range: '10.110.0.0/20' }],
	peerings: [],
	firewalls: [],
	envs: ENVS,
	envTags: {},
	plans: new Map(),
	frames: [],
	firing: [],
	perSecond: new Map(),
	now: NOW,
	...over,
});

describe('the VPC map', () => {
	it('draws nothing for an account with nothing in a VPC', () => {
		expect(vpcMaps(reading())).toEqual([]);
	});

	it("draws the picture's network: balancer, web and app servers, a database server, the peer, and the traffic", () => {
		const tag = (s: string) => ({ tags: [`saha-textile-production-${s}`, 'saha-textile-web'] });
		const droplets = [
			droplet(11, 'saha-textile-production-web-1', 'v1', tag('web-1')),
			droplet(12, 'saha-textile-production-app-1', 'v1', tag('app-1')),
			droplet(21, 'saha-textile-production-db-1', 'v1', { tags: ['saha-textile-production-db-1'] }),
			droplet(99, 'elsewhere', 'v9'),
		];
		const web = frame('web-1', {
			containers: [container('w-edge', 'edge'), container('w-shop', 'storefront'), container('w-link', 'link')],
			links: [{ from: 'w-shop', to: 'w-link', port: 4000, connections: 4 }],
		});
		const app = frame(
			'app-1',
			{
				containers: [container('a-api', 'api'), container('a-link', 'link')],
				links: [{ from: 'a-api', to: 'a-link', port: 27017, connections: 3 }],
			},
			{ memUsed: 90 },
		);
		// An old frame (the agent went quiet) is not live.
		const db = frame('db-1', { at: new Date(NOW - 10 * 60_000).toISOString() });
		const plans = new Map([
			[
				'production',
				[
					planServer('web-1', ['shop', 'admin'], [{ part: 'api', server: 'app-1', port: 4000, names: [] }]),
					planServer(
						'app-1',
						['api', 'worker'],
						[
							{ part: 'mongo', server: 'db-1', port: 27017, names: [] },
							{ part: 'redis', server: 'db-1', port: 6379, names: [] },
							{ part: 'search', server: 'off-map', port: 7700, names: [] },
							{ part: 'api', server: 'app-1', port: 4000, names: [] },
						],
					),
					planServer('db-1', ['mongo', 'redis']),
				],
			],
		]);
		const [map, ...rest] = vpcMaps(
			reading({
				droplets,
				balancers: [
					{
						id: 'lb1',
						name: 'saha-textile-production-lb',
						ip: '203.0.113.9',
						vpc_uuid: 'v1',
						droplet_ids: [11],
						tag: '',
					},
					{ id: 'lb2', name: 'by-tag', ip: '', vpc_uuid: 'v1', droplet_ids: [], tag: 'saha-textile-web' },
				],
				peerings: [
					{ id: 'p1', name: 'prod-tools', vpc_ids: ['v1', 'v2'] },
					{ id: 'p2', name: 'far-away', vpc_ids: ['v1', 'v8'] },
					{ id: 'p3', name: 'not-ours', vpc_ids: ['v2', 'v3'] },
				],
				firewalls: [
					{
						name: 'edge',
						droplet_ids: [11],
						tags: [],
						inbound_rules: [{}, {}],
						outbound_rules: [{}, {}, {}],
					},
					{
						name: 'data',
						droplet_ids: [],
						tags: ['saha-textile-production-db-1'],
						inbound_rules: [{}],
						outbound_rules: [],
					},
					{ name: 'unused', droplet_ids: [500], tags: ['x'], inbound_rules: [{}], outbound_rules: [] },
				],
				plans,
				frames: [web, app, db],
				firing: [alert('production/db-1/mongo')],
				perSecond: new Map([['lb1', 184]]),
			}),
		);
		expect(rest).toEqual([]);
		expect(map).toMatchObject({
			id: 'v1',
			name: 'saha-textile-production',
			region: 'blr1',
			range: '10.0.0.0/24',
			environment: 'production',
			firewall: { names: ['edge', 'data'], rules: 6 },
			live: true,
		});
		expect(
			map?.nodes.map((n) => [n.key, n.kind, n.name, n.address, n.parts.join(','), n.data, n.hot, n.live]),
		).toEqual([
			['lb:lb1', 'balancer', 'saha-textile-production-lb', '203.0.113.9', '', false, false, false],
			['lb:lb2', 'balancer', 'by-tag', null, '', false, false, false],
			['web-1', 'server', 'web-1', '10.0.0.11', 'edge,shop', false, false, true],
			['app-1', 'server', 'app-1', '10.0.0.12', 'api', false, true, true],
			['db-1', 'server', 'db-1', '10.0.0.21', 'mongo,redis', true, true, false],
			['peer:v2', 'peer', 'sgp1', '10.104.0.0/20', '', false, false, false],
			['peer:v8', 'peer', 'far-away', null, '', false, false, false],
		]);
		expect(map?.flows.map((f) => [f.from, f.to, f.kind, f.parts.join(','), f.connections, f.perSecond])).toEqual([
			['lb:lb1', 'web-1', 'web', '', null, 184],
			['lb:lb2', 'web-1', 'web', '', null, null],
			['lb:lb2', 'app-1', 'web', '', null, null],
			['web-1', 'app-1', 'app', 'api', 4, null],
			['app-1', 'db-1', 'data', 'mongo,redis', 3, null],
			['v1', 'peer:v2', 'peering', '', null, null],
			['v1', 'peer:v8', 'peering', '', null, null],
		]);
	});

	it('draws servers no agent reads from the layout, unmeasured, and a network no environment claims', () => {
		const maps = vpcMaps(
			reading({
				droplets: [
					droplet(5, 'saha-textile-staging', 'v1'),
					droplet(6, 'stray', 'v2'),
					droplet(7, 'saha-textile-staging-db', 'v1', { tags: ['saha-textile-staging-db'] }),
				],
				plans: new Map([
					[
						'staging',
						[
							planServer(
								'saha-textile-staging',
								['shop', 'api'],
								[{ part: 'mongo', server: 'db', port: 27017, names: [] }],
							),
							planServer('db', ['mongo']),
						],
					],
				]),
				frames: [
					frame('saha-textile-staging', {
						environment: 'staging',
						at: new Date(NOW - 10 * 60_000).toISOString(),
					}),
				],
			}),
		);
		expect(maps.map((m) => [m.name, m.environment, m.live, m.firewall])).toEqual([
			['saha-textile-production', 'staging', false, null],
			['saha-textile-tools', null, false, null],
		]);
		expect(maps[0]?.nodes.map((n) => [n.name, n.parts.join(','), n.data, n.live])).toEqual([
			['saha-textile-staging', 'shop,api', false, false],
			['db', 'mongo', true, false],
		]);
		expect(maps[0]?.flows).toEqual([
			{
				from: 'saha-textile-staging',
				to: 'db',
				kind: 'data',
				parts: ['mongo'],
				connections: null,
				perSecond: null,
			},
		]);
		expect(maps[1]?.nodes.map((n) => [n.name, n.parts])).toEqual([['stray', []]]);
	});

	it('adds a link only the agents see, counts none open on a quiet one, and skips a part nobody runs', () => {
		const tags = (name: string) => ({ tags: [`saha-textile-production-${name}`] });
		const [map] = vpcMaps(
			reading({
				vpcs: [VPC, { id: 'v4', name: 'far', region: 'nyc1', ip_range: '' }],
				droplets: [droplet(1, 'd1', 'v1', tags('s1')), droplet(2, 'd2', 'v1', tags('s2'))],
				peerings: [{ id: 'p', name: 'p', vpc_ids: ['v4', 'v1'] }],
				plans: new Map([
					[
						'production',
						[planServer('s1', ['api'], [{ part: 'mongo', server: 's2', port: 27017, names: [] }])],
					],
				]),
				frames: [
					frame('s1', {
						containers: [container('s1-api', 'api'), container('s1-link', 'link')],
						links: [{ from: 's1-api', to: 's1-link', port: 7700, connections: 2 }],
					}),
					frame('s2', {
						containers: [container('s2-worker', 'worker'), container('s2-link', 'link')],
						links: [{ from: 's2-worker', to: 's2-link', port: 4000, connections: 5 }],
					}),
				],
			}),
		);
		expect(map?.flows.map((f) => [f.from, f.to, f.kind, f.parts.join(','), f.connections])).toEqual([
			['s1', 's2', 'data', 'mongo', 0],
			['s2', 's1', 'app', 'api', 5],
			['v1', 'peer:v4', 'peering', '', null],
		]);
		expect(map?.nodes.at(-1)).toMatchObject({ name: 'nyc1', address: null });
	});
});
