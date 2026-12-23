import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { CheckHistory } from './check-history.js';

import type { ProductCtx } from '../products/kit.js';

vi.mock('../vendors/tls-check.js', () => ({ checkHost: vi.fn(async () => ({ expiresOn: '2027-01-28T14:23:00Z' })) }));

const dir = mkdtempSync(join(tmpdir(), 'rc-uptime-tab-'));
process.env['CONSOLE_DATA_DIR'] = dir;
afterAll(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	rmSync(dir, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllGlobals());

const history = new CheckHistory(() => dir);
const ctx = (stack: unknown, keep: CheckHistory | null = history) =>
	({
		history: keep ?? undefined,
		repo: {
			environments: [
				{ name: 'local', label: 'Local', cloudId: null, domains: ['localhost'] },
				{ name: 'production', label: 'Production', cloudId: 'do', domains: ['example.com'] },
			],
		},
		helper: vi.fn(async () => {
			if (stack === 'down') throw new Error('helper down');
			return { stack };
		}),
	}) as unknown as ProductCtx;

describe('Uptime’s checks carry their 60 beats (G-07)', () => {
	it('records each address and the stack into the console’s history, and puts the beats under the address', async () => {
		const { uptimeScreen } = await import('../products/watch.js');
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (url.endsWith('robots.txt')) throw new Error('offline');
				return { status: 200, arrayBuffer: async () => new ArrayBuffer(4) };
			}),
		);
		type Tables = {
			tables: { beatsUnder: string; rows: { id: string; cells: Record<string, unknown>; beats?: string[] }[] }[];
		};
		const checks = uptimeScreen.tabs['checks'] as unknown as (c: ProductCtx) => Promise<{ view: Tables }>;
		const tab = async (c: ProductCtx) => (await checks(c)).view;
		const v = await tab(ctx({ status: 200, body: { status: 'degraded' } }));
		const t = v.tables[0] as (typeof v.tables)[number];
		expect(t.beatsUnder).toBe('url');
		expect(t.rows.map((r) => [r.id, r.cells['status'], r.beats?.length, r.beats?.at(-1)])).toEqual([
			['https://example.com/', 200, 60, 'ok'],
			['https://example.com/robots.txt', 'offline', 60, 'failed'],
			['local', 'degraded', 60, 'slow'],
		]);
		const down = await tab(ctx({ status: 503, body: null }));
		expect(down.tables[0]?.rows.at(-1)?.cells['status']).toBe('answered 503');
		const none = await tab(ctx('down'));
		expect(none.tables[0]?.rows.at(-1)?.cells['status']).toBe('not running');
		expect(none.tables[0]?.rows.at(-1)?.beats?.at(-1)).toBe('none');
		// A context without the history (the screens' sweeps) checks without keeping anything.
		const bare = await tab(ctx('down', null));
		expect(bare.tables[0]?.rows.map((r) => r.beats)).toEqual([undefined, undefined, undefined]);
	});
});
