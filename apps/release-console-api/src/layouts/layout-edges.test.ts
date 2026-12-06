import { describe, expect, it, vi } from 'vitest';

import {
	type EdgeDeps,
	addAllowances,
	hostsOf,
	liveEdges,
	mergeRules,
	settleDns,
	settleFirewalls,
	unionOf,
} from './layout-edges.js';
import { VendorError } from '../vendors/http.js';

import type { DoFirewall } from '../vendors/do-writes.js';

/** Run › Layout's edges against a stand-in DigitalOcean and Cloudflare: nothing here reaches either. */

const CF = { addresses: ['173.245.48.0/20'] };
const OUT = [{ protocol: 'tcp', ports: '0', destinations: { addresses: ['0.0.0.0/0', '::/0'] } }];
/** A server's layout firewall as firewall.mjs's digitalOceanFirewall writes it. */
const wanted = (server: string, inbound: Record<string, unknown>[]) => ({
	server,
	body: {
		name: `saha-textile-production-${server}`,
		tags: [`saha-textile-production-${server}`],
		inbound_rules: inbound,
		outbound_rules: OUT,
	},
});
const firewall = (over: Partial<DoFirewall>): DoFirewall => ({
	id: 'fw',
	name: 'saha-textile-production-db-1',
	inbound_rules: [],
	outbound_rules: [],
	droplet_ids: [],
	tags: [],
	...over,
});

function deps(firewalls: DoFirewall[] = []) {
	const writes: string[] = [];
	const d: EdgeDeps = {
		do: {
			firewalls: vi.fn(async () => firewalls),
			createFirewall: vi.fn(async (_k, body) => {
				writes.push(`create ${String(body['name'])}`);
				return 'new';
			}),
			updateFirewall: vi.fn(async (_k, id, body) => {
				writes.push(`update ${id} ${JSON.stringify(body['inbound_rules'])}`);
			}),
			tagDroplet: vi.fn(async (_k, tag, id) => {
				writes.push(`tag ${id} ${tag}`);
			}),
		},
		cf: {
			zone: vi.fn(async (_k, name) => ({ id: `z-${name}`, name, accountId: 'a' })),
			repointHost: vi.fn(async (_k, zone, host, from, to) => {
				writes.push(`${zone} ${host} ${from} → ${to}`);
				return host.startsWith('www.') ? ('kept' as const) : ('moved' as const);
			}),
		},
		ranges: vi.fn(async () => []),
	};
	return { d, writes };
}

describe('the Cloud Firewall, never cutting a path in use', () => {
	it('merges rules by protocol and port, joining their sources', () => {
		expect(
			mergeRules(
				[
					{ protocol: 'tcp', ports: '443', sources: CF },
					{ protocol: 'tcp', ports: '6379', sources: { tags: ['a'] } },
					{ protocol: 'tcp', ports: '443', sources: { addresses: ['103.21.244.0/22'], tags: ['b'] } },
					{ protocol: 'tcp', ports: '6379', sources: { tags: ['a', 'c'] } },
					{ protocol: 'icmp' },
					{ protocol: 'icmp' },
				],
				'sources',
			),
		).toEqual([
			{
				protocol: 'tcp',
				ports: '443',
				sources: { addresses: ['173.245.48.0/20', '103.21.244.0/22'], tags: ['b'] },
			},
			{ protocol: 'tcp', ports: '6379', sources: { tags: ['a', 'c'] } },
			{ protocol: 'icmp', sources: {} },
		]);
	});

	it('only ever adds to a firewall at Save: its own rules, droplets and tags stay', () => {
		const existing = firewall({
			name: 'web-1',
			inbound_rules: [{ protocol: 'tcp', ports: '443', sources: CF }],
			outbound_rules: OUT,
			droplet_ids: [7],
			tags: ['old'],
		});
		const w = wanted('web-1', [
			{ protocol: 'tcp', ports: '27017', sources: { tags: ['saha-textile-production-app-1'] } },
		]);
		expect(unionOf(existing, w.body)).toEqual({
			name: 'web-1',
			inbound_rules: [
				{ protocol: 'tcp', ports: '443', sources: CF },
				{ protocol: 'tcp', ports: '27017', sources: { tags: ['saha-textile-production-app-1'] } },
			],
			outbound_rules: OUT,
			droplet_ids: [7],
			tags: ['old', 'saha-textile-production-web-1'],
		});
		expect(unionOf(existing, { name: 'x' })).toMatchObject({ inbound_rules: existing.inbound_rules });
	});

	it('adds allowances where a firewall already guards the droplet, and holds the rest for the deploy', async () => {
		const guard = firewall({ id: 'create-job', name: 'web-1', droplet_ids: [1] });
		const layoutFw = firewall({
			id: 'fw-app',
			name: 'saha-textile-production-app-1',
			inbound_rules: [{ protocol: 'tcp', ports: '6379', sources: { tags: ['saha-textile-production-web-1'] } }],
			tags: ['saha-textile-production-app-1'],
		});
		const taken = firewall({ id: 'fw-db', name: 'other', tags: ['saha-textile-production-db-2'] });
		const { d, writes } = deps([guard, layoutFw, taken]);
		const droplets: Record<string, { id: number; tags: string[]; publicIp: string | null }> = {
			// Guarded by id: its layout firewall is made.
			'web-1': { id: 1, tags: [], publicIp: null },
			// Guarded by its tag: its layout firewall gains the new port.
			'app-1': { id: 2, tags: ['saha-textile-production-app-1'], publicIp: null },
			// No firewall, its tag unused: tagged now, firewall later.
			'db-1': { id: 3, tags: [], publicIp: null },
			// No firewall, but its tag already brings one: left alone until the deploy has finished.
			'db-2': { id: 4, tags: [], publicIp: null },
		};
		const out = await addAllowances(
			'k',
			[
				wanted('web-1', [{ protocol: 'tcp', ports: '443', sources: CF }]),
				wanted('app-1', [
					{ protocol: 'tcp', ports: '4000', sources: { tags: ['saha-textile-production-web-1'] } },
				]),
				wanted('db-1', []),
				wanted('db-2', []),
				wanted('db-3', []),
			],
			(name) => droplets[name],
			d,
		);
		expect(out).toEqual({ added: ['web-1', 'app-1'], held: ['db-1', 'db-2', 'db-3'] });
		expect(writes).toEqual([
			'tag 1 saha-textile-production-web-1',
			'create saha-textile-production-web-1',
			'update fw-app [{"protocol":"tcp","ports":"6379","sources":{"tags":["saha-textile-production-web-1"]}},{"protocol":"tcp","ports":"4000","sources":{"tags":["saha-textile-production-web-1"]}}]',
			'tag 3 saha-textile-production-db-1',
		]);
		// A body with no tags is named by its name.
		const bare = deps([guard]);
		await addAllowances('k', [{ server: 'web-1', body: { name: 'bare' } }], () => droplets['web-1'], bare.d);
		expect(bare.writes).toEqual(['tag 1 bare', 'create bare']);
	});

	it('sets each firewall to exactly the layout once the deploy has finished', async () => {
		const { d, writes } = deps([firewall({ id: 'fw-web', name: 'saha-textile-production-web-1' })]);
		const words = await settleFirewalls(
			'k',
			[wanted('web-1', [{ protocol: 'tcp', ports: '443', sources: CF }]), wanted('db-1', []), wanted('db-9', [])],
			(name) =>
				name === 'db-9'
					? undefined
					: {
							id: name === 'web-1' ? 1 : 3,
							tags: name === 'db-1' ? ['saha-textile-production-db-1'] : [],
							publicIp: null,
						},
			d,
		);
		expect(words).toEqual([
			"web-1's firewall holds only this layout's rules",
			"db-1's firewall made",
			'db-9 has no droplet, so its firewall waits for it',
		]);
		expect(writes).toEqual([
			'tag 1 saha-textile-production-web-1',
			'update fw-web [{"protocol":"tcp","ports":"443","sources":{"addresses":["173.245.48.0/20"]}}]',
			'create saha-textile-production-db-1',
		]);
	});
});

describe('the public names of a part that moved (brief A-8)', () => {
	const domains = [
		'sahatextile.com',
		'www.sahatextile.com',
		'admin.sahatextile.com',
		'api.sahatextile.com',
		'shop.elsewhere.example',
	];

	it('names each part’s hosts from the environment’s domains', () => {
		expect(hostsOf('API_HOST', domains)).toEqual(['api.sahatextile.com']);
		expect(hostsOf('ADMIN_HOST', domains)).toEqual(['admin.sahatextile.com']);
		expect(hostsOf('STOREFRONT_HOST', domains)).toEqual([
			'sahatextile.com',
			'www.sahatextile.com',
			'shop.elsewhere.example',
		]);
	});

	it('moves each name in place in its zone, leaving names outside the zones alone', async () => {
		const { d, writes } = deps();
		const ips: Record<string, string> = { 'web-1': '203.0.113.1', 'web-2': '203.0.113.2' };
		const words = await settleDns(
			'k',
			['sahatextile.com'],
			domains,
			[
				{ part: 'shop', host: 'STOREFRONT_HOST', from: 'web-1', to: 'web-2' },
				{ part: 'api', host: 'API_HOST', from: 'gone', to: 'web-2' },
			],
			(name) => ips[name] ?? null,
			d,
		);
		expect(words).toEqual([
			'sahatextile.com → web-2 (203.0.113.2)',
			'www.sahatextile.com already → web-2 (203.0.113.2)',
			'shop.elsewhere.example is not in a Cloudflare zone, so it is left alone',
			'api.sahatextile.com → web-2 (203.0.113.2)',
		]);
		expect(writes).toEqual([
			'z-sahatextile.com sahatextile.com 203.0.113.1 → 203.0.113.2',
			'z-sahatextile.com www.sahatextile.com 203.0.113.1 → 203.0.113.2',
			// The old server is gone: only a record already pointing at the new one is accepted.
			'z-sahatextile.com api.sahatextile.com  → 203.0.113.2',
		]);
		await expect(
			settleDns(
				'k',
				[],
				domains,
				[{ part: 'api', host: 'API_HOST', from: 'web-1', to: 'nowhere' }],
				() => null,
				d,
			),
		).rejects.toThrow(new VendorError("nowhere has no public address, so api's names stay on web-1.", 409));
	});

	it('uses the console’s own write paths when nothing stands in', () => {
		expect(Object.keys(liveEdges.do)).toEqual(
			expect.arrayContaining(['firewalls', 'updateFirewall', 'tagDroplet']),
		);
		expect(typeof liveEdges.cf.repointHost).toBe('function');
		expect(typeof liveEdges.ranges).toBe('function');
	});
});
