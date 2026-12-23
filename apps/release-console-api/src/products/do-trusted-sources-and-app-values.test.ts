import { afterEach, describe, expect, it, vi } from 'vitest';

import { databasesScreen } from './do-platform.js';
import { doSecretsScreen } from './do-services.js';

import type { ProductCtx } from './kit.js';

/** DigitalOcean answers locally by method and address; the first matching route wins. */
type Route = [RegExp, number, unknown];
function digitalocean(routes: Route[]) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			const line = `${init?.method ?? 'GET'} ${String(url)}`;
			const hit = routes.find(([re]) => re.test(line));
			const status = hit?.[1] ?? 200;
			return new Response(status === 204 ? null : JSON.stringify(hit?.[2] ?? {}), { status });
		}),
	);
}
let n = 0;
const ctx = (over: Partial<ProductCtx> = {}): ProductCtx =>
	({
		key: `do-trusted-key-${++n}`,
		id: null,
		writeKey: async () => `do-trusted-write-${n}`,
		...over,
	}) as unknown as ProductCtx;
const shown = (v: unknown) => JSON.stringify(v);

afterEach(() => vi.unstubAllGlobals());

describe('a managed database’s trusted sources', () => {
	it('ticks the droplets already trusted and leaves address rules out of the list', async () => {
		digitalocean([
			[
				/databases\/d1\/firewall/,
				200,
				{
					rules: [
						{ type: 'droplet', value: '7' },
						{ type: 'ip_addr', value: '203.0.113.9' },
					],
				},
			],
			[
				/droplets/,
				200,
				{
					droplets: [
						{ id: 7, name: 'web-production' },
						{ id: 8, name: 'worker' },
					],
				},
			],
			[/databases/, 200, { databases: [{ id: 'd1', name: 'shop', engine: 'mongodb' }] }],
		]);
		const view = shown(await databasesScreen.forms?.['op']?.read(ctx({ id: 'd1' })));
		expect(view).toContain('Droplets that may connect');
		expect(view).toContain('"value":["7"]');
		expect(view).not.toContain('203.0.113.9');
	});
});

describe('the values App Platform apps hold', () => {
	it('calls an encrypted value a secret and any other value plain, by app and component', async () => {
		digitalocean([
			[
				/apps/,
				200,
				{
					apps: [
						{
							id: 'a1',
							spec: {
								name: 'blog',
								envs: [{ key: 'TOKEN', type: 'SECRET' }],
								workers: [{ name: 'mailer', envs: [{ key: 'REGION', type: 'GENERAL' }] }],
							},
						},
					],
				},
			],
		]);
		const view = shown(await doSecretsScreen.tabs['list']?.(ctx()));
		expect(view).toContain('"name":"TOKEN","app":"blog","where":"app","kind":"secret"');
		expect(view).toContain('"name":"REGION","app":"blog","where":"mailer","kind":"plain"');
	});
});
