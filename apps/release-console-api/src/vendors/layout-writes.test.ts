import { afterEach, describe, expect, it, vi } from 'vitest';

import { cfWrites } from './cf-writes.js';
import { doWrites } from './do-writes.js';

/**
 * Run › Layout's writes on the console's own DigitalOcean and Cloudflare paths (layouts brief D3, A-8), against a
 * stubbed HTTP: each call is recorded as "METHOD path body", answered in order.
 */

function http(answers: { status: number; body: unknown }[]) {
	const sent: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit = {}) => {
			const u = new URL(url);
			sent.push(`${init.method ?? 'GET'} ${u.pathname}${u.search}${init.body ? ` ${String(init.body)}` : ''}`);
			const a = answers.shift() ?? { status: 200, body: {} };
			return { status: a.status, ok: a.status < 400, headers: new Headers(), json: async () => a.body };
		}),
	);
	return sent;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('the Cloud Firewall writes', () => {
	it('lists firewalls with their rules and what they cover', async () => {
		http([
			{
				status: 200,
				body: {
					firewalls: [
						{
							id: 'fw-1',
							name: 'saha-textile-production-web-1',
							inbound_rules: [{ protocol: 'tcp', ports: '443' }],
							outbound_rules: [{ protocol: 'icmp' }],
							droplet_ids: [7],
							tags: ['saha-textile-production-web-1'],
						},
						{ id: 'fw-2' },
					],
				},
			},
		]);
		expect(await doWrites.firewalls('k')).toEqual([
			{
				id: 'fw-1',
				name: 'saha-textile-production-web-1',
				inbound_rules: [{ protocol: 'tcp', ports: '443' }],
				outbound_rules: [{ protocol: 'icmp' }],
				droplet_ids: [7],
				tags: ['saha-textile-production-web-1'],
			},
			{ id: 'fw-2', name: '', inbound_rules: [], outbound_rules: [], droplet_ids: [], tags: [] },
		]);
	});

	it('replaces a firewall whole, and tags a droplet (the tag made first, or already there)', async () => {
		const sent = http([
			{ status: 200, body: { firewall: {} } },
			{ status: 201, body: { tag: { name: 't' } } },
			{ status: 204, body: null },
			{ status: 422, body: { message: 'tag exists' } },
			{ status: 204, body: null },
		]);
		await doWrites.updateFirewall('k', 'fw-1', { name: 'n', tags: ['t'] });
		await doWrites.tagDroplet('k', 'saha-textile-production-web-1', 7);
		await doWrites.tagDroplet('k', 'saha-textile-production-web-1', 7);
		expect(sent).toEqual([
			'PUT /v2/firewalls/fw-1 {"name":"n","tags":["t"]}',
			'POST /v2/tags {"name":"saha-textile-production-web-1"}',
			'POST /v2/tags/saha-textile-production-web-1/resources {"resources":[{"resource_id":"7","resource_type":"droplet"}]}',
			'POST /v2/tags {"name":"saha-textile-production-web-1"}',
			'POST /v2/tags/saha-textile-production-web-1/resources {"resources":[{"resource_id":"7","resource_type":"droplet"}]}',
		]);
		http([{ status: 403, body: {} }]);
		await expect(doWrites.tagDroplet('k', 't', 7)).rejects.toMatchObject({ status: 403 });
	});
});

describe('moving a public name in place (brief A-8)', () => {
	const records = (list: { id: string; type: string; content: string }[]) => ({
		status: 200,
		body: { success: true, result: list },
	});
	const ok = { status: 200, body: { success: true, result: {} } };

	it('edits the old record to the new address, and removes any second one', async () => {
		const sent = http([
			records([
				{ id: 'a', type: 'A', content: '203.0.113.1' },
				{ id: 'b', type: 'A', content: '203.0.113.1' },
				{ id: 't', type: 'TXT', content: 'v=spf1' },
			]),
			ok,
			ok,
		]);
		expect(await cfWrites.repointHost('k', 'z', 'sahatextile.com', '203.0.113.1', '203.0.113.2')).toBe('moved');
		expect(sent.slice(1)).toEqual([
			'PATCH /client/v4/zones/z/dns_records/a {"content":"203.0.113.2"}',
			'DELETE /client/v4/zones/z/dns_records/b',
		]);
	});

	it('makes the record when there is none, and only tidies when it already points there', async () => {
		const made = http([records([]), ok]);
		expect(await cfWrites.repointHost('k', 'z', 'api.sahatextile.com', '', '203.0.113.2')).toBe('moved');
		expect(made[1]).toMatch(
			/^POST \/client\/v4\/zones\/z\/dns_records \{"type":"A","name":"api\.sahatextile\.com","content":"203\.0\.113\.2","proxied":true/,
		);
		const there = http([
			records([
				{ id: 'new', type: 'A', content: '203.0.113.2' },
				{ id: 'old', type: 'A', content: '203.0.113.1' },
			]),
			ok,
		]);
		expect(await cfWrites.repointHost('k', 'z', 'sahatextile.com', '203.0.113.1', '203.0.113.2')).toBe('kept');
		expect(there.slice(1)).toEqual(['DELETE /client/v4/zones/z/dns_records/old']);
	});

	it('never overwrites a record that points somewhere else', async () => {
		http([records([{ id: 'x', type: 'CNAME', content: 'elsewhere.example' }])]);
		await expect(
			cfWrites.repointHost('k', 'z', 'sahatextile.com', '203.0.113.1', '203.0.113.2'),
		).rejects.toMatchObject({
			status: 409,
			message:
				'sahatextile.com points to elsewhere.example (CNAME), not 203.0.113.1; the console does not overwrite it.',
		});
	});
});
