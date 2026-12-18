import { afterEach, describe, expect, it, vi } from 'vitest';

import { CLOUDFLARE_API, RotationRefused, rotate, rotateIfMain, rotateMain } from './rotate.js';

const ZONE = 'f'.repeat(32);
const TOKEN = 't'.repeat(40);
const SHOP = 'sahatextile.example';
const API = 'api.sahatextile.example';
const MINE = '203.0.113.20';
const OTHER = '203.0.113.10';
const THIRD = '203.0.113.30';

interface ARecordRow {
	id: string;
	name: string;
	content: string;
	proxied: boolean;
}

/** Cloudflare's DNS records API for one zone, kept in memory; `refuse` answers a step with an error. */
function cloudflare(records: ARecordRow[], refuse: { method?: string; status?: number; body?: unknown } = {}) {
	const calls: string[] = [];
	let next = 100;
	const request = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? 'GET';
		calls.push(`${method} ${url.pathname}${url.search}`);
		expect(url.href.startsWith(`${CLOUDFLARE_API}/zones/${ZONE}/dns_records`)).toBe(true);
		expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
		if (refuse.method === method)
			return new Response(
				typeof refuse.body === 'string' ? refuse.body : JSON.stringify(refuse.body ?? { success: false }),
				{ status: refuse.status ?? 403 },
			);
		if (method === 'GET') return Response.json({ success: true, result: records });
		if (method === 'DELETE') {
			const id = url.pathname.split('/').at(-1);
			records.splice(
				records.findIndex((record) => record.id === id),
				1,
			);
			return Response.json({ success: true, result: { id } });
		}
		const body = JSON.parse(String(init?.body)) as Omit<ARecordRow, 'id'> & { type: string; ttl: number };
		expect(body).toMatchObject({ type: 'A', ttl: 1 });
		records.push({ id: `r${next++}`, name: body.name, content: body.content, proxied: body.proxied });
		return Response.json({ success: true, result: {} });
	}) as typeof fetch;
	return { request, calls, records };
}

const record = (id: string, name: string, content: string, proxied = true): ARecordRow => ({
	id,
	name,
	content,
	proxied,
});

describe('rotate', () => {
	const base = { zone: ZONE, token: TOKEN, server: 'web-2', address: MINE };

	it('takes the address out of every name it holds, saying how many addresses each keeps', async () => {
		const zone = cloudflare([
			record('a', SHOP, OTHER),
			record('b', SHOP, MINE),
			record('c', API, OTHER),
			record('d', API, THIRD),
			record('e', API, MINE),
		]);
		const lines = await rotate({ ...base, names: [SHOP, API], direction: 'out', request: zone.request });
		expect(lines).toEqual([
			`${SHOP}: web-2 taken out; 1 address left.`,
			`${API}: web-2 taken out; 2 addresses left.`,
		]);
		expect(zone.records.map((item) => item.id)).toEqual(['a', 'c', 'd']);
		expect(zone.calls[0]).toBe(`GET /client/v4/zones/${ZONE}/dns_records?type=A&per_page=5000`);
		expect(lines.join(' ')).not.toContain(MINE);
	});

	it('never takes the last address of a name: then nothing changes at all', async () => {
		const zone = cloudflare([record('a', SHOP, OTHER), record('b', SHOP, MINE), record('c', API, MINE)]);
		await expect(rotate({ ...base, names: [SHOP, API], direction: 'out', request: zone.request })).rejects.toThrow(
			new RotationRefused(`web-2 holds the last address of ${API}: nothing was changed.`),
		);
		expect(zone.records).toHaveLength(3);
		expect(zone.calls).toHaveLength(1);
	});

	it('refuses a server that holds none of its names: a person took it out, and it stays theirs', async () => {
		const zone = cloudflare([record('a', SHOP, OTHER)]);
		await expect(rotate({ ...base, names: [SHOP], direction: 'out', request: zone.request })).rejects.toThrow(
			`web-2 holds none of ${SHOP}: it is out already, so nothing was changed.`,
		);
	});

	it('puts the address back, proxied as the name’s other records are, and leaves a name that holds it', async () => {
		const zone = cloudflare([record('a', SHOP, OTHER, false), record('c', API, MINE)]);
		const admin = 'admin.sahatextile.example';
		const lines = await rotate({ ...base, names: [SHOP, API, admin], direction: 'in', request: zone.request });
		expect(lines).toEqual([
			`${SHOP}: web-2 put back; 2 addresses.`,
			`${API}: web-2 is in already.`,
			`${admin}: web-2 put back; 1 address.`,
		]);
		expect(zone.records.slice(2)).toEqual([
			{ id: 'r100', name: SHOP, content: MINE, proxied: false },
			{ id: 'r101', name: admin, content: MINE, proxied: true },
		]);
	});

	it('names the step Cloudflare refused, never the key', async () => {
		const list = cloudflare([], { method: 'GET', status: 403 });
		await expect(rotate({ ...base, names: [SHOP], direction: 'out', request: list.request })).rejects.toThrow(
			'Cloudflare refused the list of A records (403).',
		);
		const removing = cloudflare([record('a', SHOP, OTHER), record('b', SHOP, MINE)], {
			method: 'DELETE',
			status: 200,
			body: { success: false },
		});
		await expect(rotate({ ...base, names: [SHOP], direction: 'out', request: removing.request })).rejects.toThrow(
			`Cloudflare refused removing ${SHOP} (200).`,
		);
		const adding = cloudflare([], { method: 'POST', status: 500, body: 'not json' });
		const refused = rotate({ ...base, names: [SHOP], direction: 'in', request: adding.request });
		await expect(refused).rejects.toThrow(`Cloudflare refused adding ${SHOP} (500).`);
		await expect(refused).rejects.not.toThrow(TOKEN);
	});
});

describe('rotateMain', () => {
	const env = { CLOUDFLARE_DNS_TOKEN: TOKEN, CLOUDFLARE_ZONE_ID: ZONE, STOREFRONT_HOST: SHOP, API_HOST: API };
	const run = async (argv: string[], settings: Record<string, string | undefined>, request: typeof fetch) => {
		const out: string[] = [];
		const err: string[] = [];
		const code = await rotateMain(argv, settings, {
			request,
			stdout: (line) => out.push(line),
			stderr: (line) => err.push(line),
		});
		return { code, out, err };
	};

	it('takes a server out of its parts’ names and prints the lines', async () => {
		const zone = cloudflare([record('a', SHOP, OTHER), record('b', SHOP, MINE), record('c', API, OTHER)]);
		// The admin's name is not in the settings: it is left out; a part named twice counts once.
		const done = await run(['web-2', 'out', MINE, 'shop', 'admin', 'shop'], env, zone.request);
		expect(done).toEqual({ code: 0, out: [`${SHOP}: web-2 taken out; 1 address left.`], err: [] });
	});

	it('refuses bad arguments, bad settings, a server with no public name, and passes on a refusal', async () => {
		const zone = cloudflare([record('b', SHOP, MINE)]);
		expect((await run(['web-2', 'sideways', MINE, 'shop'], env, zone.request)).err).toEqual([
			'FAILED: Usage: rotate.js <server> out|in <public address> <part>… (shop, api, admin).',
		]);
		expect((await run(['web-2', 'out', MINE], env, zone.request)).code).toBe(1);
		expect(
			(await run(['web-2', 'out', MINE, 'shop'], { ...env, CLOUDFLARE_ZONE_ID: 'zone' }, zone.request)).err,
		).toEqual(['FAILED: The rotation settings (CLOUDFLARE_DNS_TOKEN, CLOUDFLARE_ZONE_ID) are missing or wrong.']);
		expect((await run(['web-2', 'out', MINE, 'admin'], env, zone.request)).err).toEqual([
			'FAILED: web-2 serves no public name this server knows, so it is in no rotation.',
		]);
		expect(await run(['web-2', 'out', MINE, 'shop'], env, zone.request)).toEqual({
			code: 1,
			out: [],
			err: [`FAILED: web-2 holds the last address of ${SHOP}: nothing was changed.`],
		});
		const unreachable = (async () => {
			throw new TypeError('fetch failed');
		}) as typeof fetch;
		expect((await run(['web-2', 'in', MINE, 'api'], env, unreachable)).err).toEqual([
			'FAILED: Cloudflare could not be reached.',
		]);
	});
});

describe('rotateIfMain', () => {
	const argv = process.argv;
	afterEach(() => {
		process.argv = argv;
		vi.restoreAllMocks();
	});

	it('runs only as the program, and exits with its code', async () => {
		expect(rotateIfMain(undefined, import.meta.url)).toBe(false);
		expect(rotateIfMain('/elsewhere/rotate.js', import.meta.url)).toBe(false);
		const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		vi.spyOn(console, 'log').mockImplementation(() => undefined);
		process.argv = ['node', '/opt/rotate.js'];
		const code = await new Promise<number>((done) => {
			expect(rotateIfMain('/opt/rotate.js', 'file:///opt/rotate.js', done)).toBe(true);
		});
		expect(code).toBe(1);
		expect(said).toHaveBeenCalledWith(expect.stringMatching(/^FAILED: Usage/));
	});

	it('reads its arguments, its settings file’s values and Cloudflare as the program', async () => {
		const printed = vi.spyOn(console, 'log').mockImplementation(() => undefined);
		const zone = cloudflare([record('a', SHOP, OTHER), record('b', SHOP, MINE)]);
		vi.stubGlobal('fetch', zone.request);
		vi.stubEnv('CLOUDFLARE_DNS_TOKEN', TOKEN);
		vi.stubEnv('CLOUDFLARE_ZONE_ID', ZONE);
		vi.stubEnv('STOREFRONT_HOST', SHOP);
		process.argv = ['node', '/opt/rotate.js', 'web-2', 'out', MINE, 'shop'];
		const code = await new Promise<number>((done) => rotateIfMain('/opt/rotate.js', 'file:///opt/rotate.js', done));
		expect(code).toBe(0);
		expect(printed).toHaveBeenCalledWith(`${SHOP}: web-2 taken out; 1 address left.`);
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});
});
