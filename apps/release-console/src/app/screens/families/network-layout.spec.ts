import { describe, expect, it } from 'vitest';

import { boxText, vpcDrawing, vpcHead } from './network-layout';

import type { NetFlow, NetNode, NetVpc } from '@saha-textile/release-console-contracts';

const node = (key: string, over: Partial<NetNode> = {}): NetNode => ({
	key,
	kind: 'server',
	name: key,
	address: null,
	parts: [],
	data: false,
	hot: false,
	live: false,
	...over,
});
const flow = (from: string, to: string, kind: NetFlow['kind'], over: Partial<NetFlow> = {}): NetFlow => ({
	from,
	to,
	kind,
	parts: [],
	connections: null,
	perSecond: null,
	...over,
});
const vpc = (nodes: NetNode[], flows: NetFlow[], over: Partial<NetVpc> = {}): NetVpc => ({
	id: 'v1',
	name: 'saha-textile-production',
	region: 'blr1',
	range: '10.0.0.0/24',
	environment: 'production',
	firewall: { names: ['edge'], rules: 6 },
	nodes,
	flows,
	live: true,
	...over,
});

/** The approved picture's network: a balancer, two servers (one busy), a database server and a peer. */
const PICTURE = vpc(
	[
		node('lb:1', { kind: 'balancer', name: 'load balancer', address: '203.0.113.9' }),
		node('web-1', { address: '10.0.0.11', parts: ['edge', 'shop'], live: true }),
		node('app-1', { address: '10.0.0.12', parts: ['api'], hot: true }),
		node('db-1', { address: '10.0.0.21', parts: ['mongo'], data: true }),
		node('peer:v2', { kind: 'peer', name: 'sgp1', address: '10.104.0.0/20' }),
	],
	[
		flow('lb:1', 'web-1', 'web', { perSecond: 184 }),
		flow('web-1', 'app-1', 'app'),
		flow('app-1', 'db-1', 'data', { connections: 3, parts: ['mongo'] }),
		flow('v1', 'peer:v2', 'peering'),
	],
);

describe("DigitalOcean › Networking's live map (R2 frame 13)", () => {
	it('lands every box, line and label where the approved picture draws them', () => {
		const d = vpcDrawing(PICTURE);
		expect(d.height).toBe(230);
		expect(d.head).toBe('VPC saha-textile-production · 10.0.0.0/24 · Cloud Firewall: 6 rules');
		expect(d.boxes.map((b) => [b.text, b.x, b.y, b.w, b.h, b.stroke, b.tx, b.ty])).toEqual([
			['load balancer', 40, 90, 120, 40, '#5ed6ff', 56, 115],
			['web-1 .11', 230, 60, 110, 36, '#5ed6ff', 246, 83],
			['app-1 .12', 230, 130, 110, 36, '#ffb547', 246, 153],
			['db-1 .21', 430, 95, 110, 36, '#9b7bff', 446, 118],
			['sgp1 peer', 610, 95, 120, 36, '#ff4fd8', 624, 118],
		]);
		expect(d.boxes[2]).toMatchObject({ fill: '#2a1d08', ink: '#ffb547' });
		expect(d.lines.map((l) => [l.d, l.colour, l.width, l.opacity, l.dash, l.slow, l.label, l.lx, l.ly])).toEqual([
			['M160,110 C195,110 195,78 230,78', '#5ed6ff', 2.2, null, null, false, '184 req/s', 170, 96],
			['M340,78 C380,78 380,148 340,148', '#9b7bff', 1.6, '.8', null, false, null, 372, 70],
			['M340,148 C385,148 385,113 430,113', '#ff4fd8', 2.2, null, null, false, '3 open', 372, 140],
			['M540,113 L610,113', '#ff4fd8', 1.4, null, '2 8', true, 'peering', 548, 105],
		]);
		expect(d.boxes.map((b) => b.title)).toEqual([
			'load balancer · load balancer · 203.0.113.9',
			'web-1 · 10.0.0.11 · edge, shop · its agent sends',
			'app-1 · 10.0.0.12 · api · no agent sending',
			'db-1 · 10.0.0.21 · mongo · no agent sending',
			'sgp1 · peered network · 10.104.0.0/20',
		]);
	});

	it('grows for a tall column, draws lines going back, and leaves out a line whose box is not on the map', () => {
		const d = vpcDrawing(
			vpc(
				[
					node('a', { address: '10.0.0.2' }),
					node('b'),
					node('c'),
					node('db', { data: true, parts: ['redis'] }),
					node('lb', { kind: 'balancer', name: 'edge-balancer' }),
					node('p', { kind: 'peer', name: 'sgp1' }),
				],
				[
					flow('db', 'a', 'app', { connections: 0 }),
					flow('lb', 'b', 'web'),
					flow('gone', 'a', 'app'),
					flow('v1', 'nowhere', 'peering'),
				],
				{ firewall: { names: ['one'], rules: 1 } },
			),
		);
		expect(d.height).toBe(254);
		expect(d.head).toContain('Cloud Firewall: 1 rule');
		expect(d.boxes.map((b) => [b.key, b.x, b.y])).toEqual([
			['lb', 40, 109],
			['a', 230, 44],
			['b', 230, 114],
			['c', 230, 184],
			['db', 430, 114],
			['p', 610, 114],
		]);
		expect(d.lines.map((l) => [l.d, l.label])).toEqual([
			['M430,132 C385,132 385,62 340,62', '0 open'],
			['M160,129 C195,129 195,132 230,132', null],
		]);
		expect(d.boxes[4]?.title).toBe('db · no private address · redis · no agent sending');
		expect(d.boxes[0]?.title).toBe('edge-balancer · load balancer');
		expect(d.boxes[5]?.title).toBe('sgp1 · peered network');
		expect(d.boxes[2]?.title).toBe('b · no private address · parts not known yet · no agent sending');
	});

	it('centres fewer columns, and draws nothing for a network with nothing in it', () => {
		const one = vpcDrawing(vpc([node('solo', { address: '10.0.0.5' })], [], { firewall: null }));
		expect(one.head).toBe('VPC saha-textile-production · 10.0.0.0/24 · no Cloud Firewall');
		expect(one.boxes[0]).toMatchObject({ x: 325, y: 95, text: 'solo .5' });
		const two = vpcDrawing(vpc([node('s'), node('d', { data: true })], [flow('s', 'd', 'data')]));
		expect(two.boxes.map((b) => b.x)).toEqual([230, 430]);
		expect(two.lines[0]?.label).toBeNull();
		const three = vpcDrawing(vpc([node('lb', { kind: 'balancer' }), node('s'), node('d', { data: true })], []));
		expect(three.boxes.map((b) => b.x)).toEqual([130, 325, 515]);
		const none = vpcDrawing(vpc([], []));
		expect(none).toMatchObject({ height: 230, boxes: [], lines: [] });
	});

	it("words a box: a server's last address part, a peer, a long name cut short", () => {
		expect(boxText(node('web-1', { address: '10.0.0.11' }))).toBe('web-1 .11');
		expect(boxText(node('lb', { kind: 'balancer', name: 'shop-balancer', address: '1.2.3.4' }))).toBe(
			'shop-balancer',
		);
		expect(boxText(node('p', { kind: 'peer', name: 'sgp1' }))).toBe('sgp1 peer');
		expect(boxText(node('long', { name: 'saha-textile-production-web-1', address: '10.0.0.200' }))).toBe(
			'saha-textile-production-w…',
		);
		expect(vpcHead(vpc([], [], { firewall: { names: ['a', 'b'], rules: 0 } }))).toContain(
			'Cloud Firewall: 0 rules',
		);
	});
});
