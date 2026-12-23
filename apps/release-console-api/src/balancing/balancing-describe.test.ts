import { describe, expect, it, vi } from 'vitest';

import { BalancingDescriber, rotationRows } from './balancing-describe.js';

const container = (name: string, service: string, state = 'running') => ({ name, service, state });
const copy = (name: string, sharePct: number | null, traffic: 'in' | 'out' = 'in') => ({
	name,
	part: 'shop',
	number: 1,
	traffic,
	check: null,
	passes: 2,
	fails: 0,
	sharePct,
});
function describer(frame: unknown, view: unknown = { state: 'error', message: 'no' }) {
	const projects = {
		repository: () => ({
			repo: { environments: [{ name: 'production', label: 'Production' }] },
		}),
	};
	const balancing = { view: vi.fn(async () => view) };
	const agents = {
		view: vi.fn(() => ({
			agents: [
				{ server: 'saha-textile-production', frame },
				{ server: 'other', frame: null },
			],
		})),
	};
	return new BalancingDescriber(projects as never, balancing as never, agents as never);
}
const shop = {
	containers: [
		container('saha-textile-storefront-1', 'storefront'),
		container('saha-textile-storefront-2', 'storefront'),
		container('saha-textile-storefront-3', 'storefront', 'exited'),
		container('saha-textile-api-1', 'api'),
	],
	scaler: { copies: [copy('saha-textile-storefront-1', 52), copy('saha-textile-storefront-2', 48)] },
};
const S = 'saha-textile-production';

describe('what a copy out of traffic or back changes (dialog 1)', () => {
	it('draws the picture’s rows: this copy, the other’s share, the copies in traffic, and the phone’s short ones', async () => {
		const d = await describer(shop).describe('traffic', 'p', 'r', 'production', {
			server: S,
			copy: 'saha-textile-storefront-2',
			direction: 'out',
		});
		expect(d).toMatchObject({
			vendor: 'Production',
			where: `Nginx on ${S} (edge-1), a graceful reload`,
			means: 'No visitor is cut off and nothing restarts. The last copy in traffic can never be taken out.',
			named: `storefront-2 on ${S}: taken out of traffic`,
		});
		expect(d.rows).toEqual([
			{
				label: 'storefront-2',
				now: { text: 'taking traffic', chip: 'g' },
				after: { text: 'out of traffic', chip: 'a' },
			},
			{
				label: 'storefront-1',
				now: { text: '52% of shop requests', chip: null },
				after: { text: '100% of shop requests', chip: null },
			},
			{
				label: 'Shop copies in traffic',
				now: { text: '2 of 2', chip: null },
				after: { text: '1 of 2', chip: null },
			},
		]);
		expect(d.phoneRows).toEqual([
			{ label: 'this copy', now: { text: 'in', chip: 'g' }, after: { text: 'out', chip: 'a' } },
			{ label: 'the other', now: { text: '52%', chip: null }, after: { text: '100%', chip: null } },
			{ label: 'in traffic', now: { text: '2 of 2', chip: null }, after: { text: '1 of 2', chip: null } },
		]);
	});

	it('puts a copy back, a worker with its own words, and reads what is not measured as “—”', async () => {
		const held = {
			...shop,
			scaler: { copies: [copy('saha-textile-storefront-1', 100), copy('saha-textile-storefront-2', 0, 'out')] },
		};
		const back = await describer(held).describe('traffic', 'p', 'r', 'production', {
			server: S,
			copy: 'saha-textile-storefront-2',
			direction: 'in',
		});
		expect(back.rows[0]).toEqual({
			label: 'storefront-2',
			now: { text: 'out of traffic', chip: 'a' },
			after: { text: 'taking traffic', chip: 'g' },
		});
		expect(back.rows[1]?.after.text).toBe('50% of shop requests');
		expect(back.rows[2]).toMatchObject({ now: { text: '1 of 2' }, after: { text: '2 of 2' } });
		expect(back.phoneRows?.[1]).toMatchObject({ now: { text: '100%' }, after: { text: '50%' } });
		expect(back.means).toBe('It takes requests again after 2 passing checks. Nothing restarts.');
		// No scaler figures: shares unknown, every copy counted in.
		const bare = await describer({ containers: shop.containers }).describe('traffic', 'p', 'r', 'production', {
			server: S,
			copy: 'saha-textile-storefront-1',
			direction: 'out',
		});
		expect(bare.rows[1]).toMatchObject({ now: { text: '—' }, after: { text: '—' } });
		expect(bare.phoneRows?.[1]).toMatchObject({ now: { text: '—' }, after: { text: '—' } });
		// Shares measured as zero: the others split it evenly.
		const zero = {
			containers: [...shop.containers, container('saha-textile-storefront-4', 'storefront')],
			scaler: {
				copies: [
					copy('saha-textile-storefront-1', 0),
					copy('saha-textile-storefront-2', 0),
					copy('saha-textile-storefront-4', 0),
				],
			},
		};
		const even = await describer(zero).describe('traffic', 'p', 'r', 'production', {
			server: S,
			copy: 'saha-textile-storefront-4',
			direction: 'out',
		});
		expect(even.rows[1]?.after.text).toBe('50% of shop requests');
		expect(even.phoneRows).toHaveLength(2);
		const worker = await describer({ containers: [container('saha-textile-worker-2', 'worker')] }).describe(
			'traffic',
			'p',
			'r',
			'production',
			{ server: S, copy: 'saha-textile-worker-2', direction: 'out' },
		);
		expect(worker.where).toBe(`the worker on ${S}: it stops taking new jobs and finishes the one it has`);
		expect(worker.rows[0]?.now.text).toBe('taking jobs');
		expect(worker.rows.at(-1)).toMatchObject({ label: 'Worker copies in traffic', now: { text: '1 of 1' } });
		const workerBack = await describer(null).describe('traffic', 'p', 'r', 'staging', {
			server: 'gone',
			copy: 'odd-name',
			direction: 'in',
		});
		expect(workerBack.vendor).toBe('staging');
		expect(workerBack.rows.at(-1)?.label).toBe(' copies in traffic');
		const w2 = await describer({ containers: [] }).describe('traffic', 'p', 'r', 'production', {
			server: S,
			copy: 'saha-textile-worker-1',
			direction: 'in',
		});
		expect(w2.where).toBe(`the worker on ${S}: it takes new jobs again`);
	});
});

describe('what a scale and an approval change', () => {
	it('reads the running copies and says how the copies change', async () => {
		const up = await describer(shop).describe('scale', 'p', 'r', 'production', {
			server: S,
			part: 'shop',
			copies: 3,
		});
		expect(up).toMatchObject({
			where: `Production · ${S} · the Scale workflow`,
			rows: [{ label: `shop on ${S}`, now: { text: '2 running' }, after: { text: '3 running' } }],
			means: 'the new copies start beside the running ones and take visitors once ready; nothing stops',
		});
		const down = await describer(shop).describe('scale', 'p', 'r', 'production', {
			server: S,
			part: 'api',
			copies: 1,
		});
		expect(down.means).toBe('the highest-numbered copies finish their requests (30 s), then stop');
		const none = await describer(null).describe('scale', 'p', 'r', 'production', {
			server: S,
			part: 'worker',
			copies: 2,
		});
		expect(none.rows[0]?.now.text).toBe('—');
	});

	it('names the change an approval lets run, or stops', async () => {
		const d = describer(shop);
		const t = await d.describe('traffic-review', 'p', 'r', 'production', {
			server: S,
			copy: 'saha-textile-api-2',
			direction: 'in',
			approve: true,
		});
		expect(t.rows[0]).toEqual({
			label: 'Api-2 back in traffic',
			now: { text: 'waiting for approval', chip: null },
			after: { text: 'approved', chip: 'g' },
		});
		expect(t.means).toBe('GitHub runs it: api-2 back in traffic');
		const t2 = await d.describe('traffic-review', 'p', 'r', 'production', { server: S, copy: 'x', approve: false });
		expect(t2.rows[0]?.label).toBe('X out of traffic');
		expect(t2.means).toBe('the change does not run');
		const r = await d.describe('rotation-review', 'p', 'r', 'production', {
			server: 'web-2',
			direction: 'in',
			approve: false,
		});
		expect(r.rows[0]).toMatchObject({ label: 'Web-2 back in the rotation', after: { chip: 'r' } });
		const r2 = await d.describe('rotation-review', 'p', 'r', 'production', { server: 'web-2', approve: true });
		expect(r2.named).toBe('web-2 out of the rotation: approved');
		const s = await d.describe('scale-review', 'p', 'r', 'production', {
			server: S,
			part: 'shop',
			copies: 3,
			approve: true,
		});
		expect(s.generic).toBe('A change was approved from another device.');
	});
});

describe('what a server out of the rotation or back changes (dialog 2)', () => {
	const view = {
		state: 'ok',
		data: {
			zone: 'sahatextile.com',
			servers: [
				{ name: 'saha-textile-production', parts: ['shop', 'api', 'admin'], address: '203.0.113.11' },
				{ name: 'saha-textile-production-2', parts: ['shop', 'api'], address: '203.0.113.12' },
				{ name: 'saha-textile-production-3', parts: ['shop', 'api'], address: '203.0.113.13' },
			],
			names: [
				{ part: 'shop', host: 'sahatextile.com', addresses: ['203.0.113.11', '203.0.113.12'] },
				{ part: 'api', host: 'api.sahatextile.com', addresses: ['203.0.113.11', '203.0.113.12'] },
				{ part: 'admin', host: 'admin.sahatextile.com', addresses: ['203.0.113.11'] },
			],
		},
	};
	it('lists the names that server holds, before and after, and where visitors go', async () => {
		const d = await describer(null, view).describe('rotation', 'p', 'r', 'production', {
			server: 'saha-textile-production-2',
			direction: 'out',
		});
		expect(d.where).toBe('Cloudflare · sahatextile.com · 2 DNS records removed');
		expect(d.rows).toEqual([
			{
				label: 'sahatextile.com',
				now: { text: '203.0.113.11, 203.0.113.12', chip: null },
				after: { text: '203.0.113.11', chip: null },
			},
			{
				label: 'api.sahatextile.com',
				now: { text: '203.0.113.11, 203.0.113.12', chip: null },
				after: { text: '203.0.113.11', chip: null },
			},
			{
				label: 'Visitors',
				now: { text: 'about half each', chip: null },
				after: { text: 'all on saha-textile-production', chip: 'a' },
			},
		]);
		expect(d.phoneRows).toEqual([
			{ label: 'shop', now: { text: '.11 · .12', chip: null }, after: { text: '.11', chip: null } },
			{ label: 'api', now: { text: '.11 · .12', chip: null }, after: { text: '.11', chip: null } },
			{ label: 'visitors', now: { text: 'half each', chip: null }, after: { text: 'all .11', chip: 'a' } },
		]);
	});

	it('reads nothing when Cloudflare or the layout could not be read', async () => {
		const d = await describer(null).describe('rotation', 'p', 'r', 'production', {
			server: 'web-2',
			direction: 'out',
		});
		expect(d.rows).toEqual([
			{ label: 'Visitors', now: { text: '—', chip: null }, after: { text: '—', chip: null } },
		]);
	});

	it('puts a server back, with one name, many holders, none, or no reading at all', () => {
		const back = rotationRows(view.data as never, 'saha-textile-production-3', true);
		expect(back.where).toBe('Cloudflare · sahatextile.com · 2 DNS records added');
		expect(back.rows[0]?.after.text).toBe('203.0.113.11, 203.0.113.12, 203.0.113.13');
		expect(back.rows.at(-1)?.after).toEqual({ text: 'shared by 3', chip: null });
		expect(back.means).toMatch(/sends it visitors again/);
		const admin = rotationRows(view.data as never, 'saha-textile-production', false);
		expect(admin.rows[2]).toMatchObject({ label: 'admin.sahatextile.com', after: { text: '—' } });
		expect(admin.rows.at(-1)?.after.text).toBe('all on saha-textile-production-2');
		const three = {
			...view.data,
			names: view.data.names.map((n) => ({ ...n, addresses: ['203.0.113.11', '203.0.113.12', '203.0.113.13'] })),
		};
		expect(rotationRows(three as never, 'saha-textile-production-3', false).rows.at(-1)?.now.text).toBe(
			'about a third each',
		);
		const four = {
			...three,
			servers: [...three.servers, { name: 'p4', parts: ['shop'], address: '203.0.113.14' }],
			names: three.names.map((n) => ({ ...n, addresses: [...(n.addresses ?? []), '203.0.113.14'] })),
		};
		expect(rotationRows(four as never, 'p4', false).rows.at(-1)?.now.text).toBe('about a 1/4 each');
		const alone = rotationRows(
			{ ...view.data, names: view.data.names.map((n) => ({ ...n, addresses: ['203.0.113.11'] })) } as never,
			'saha-textile-production',
			false,
		);
		expect(alone.rows.at(-1)).toMatchObject({ now: { text: 'all on one' }, after: { text: '—' } });
		const unread = rotationRows(null, 'web-2', false);
		expect(unread).toMatchObject({ where: 'Cloudflare · the zone · 0 DNS records removed' });
		expect(unread.rows).toEqual([
			{ label: 'Visitors', now: { text: '—', chip: null }, after: { text: '—', chip: null } },
		]);
		const noAddress = {
			...view.data,
			servers: [{ name: 'web-9', parts: ['shop'], address: null }],
			names: [{ part: 'shop', host: null, addresses: null }],
		};
		const back9 = rotationRows(noAddress as never, 'web-9', true);
		expect(back9.rows[0]).toMatchObject({ label: 'shop', now: { text: '—' }, after: { text: '—' } });
		expect(back9.where).toBe('Cloudflare · sahatextile.com · 1 DNS record added');
		expect(back9.phoneRows?.at(-1)?.after).toEqual({ text: 'all .', chip: 'a' });
	});
});
