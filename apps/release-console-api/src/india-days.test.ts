import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Readings, findings } from './local/local-alerts.js';
import { ago, india, when } from './products/kit.js';
import { PRODUCT_SCREENS } from './products/registry.js';
import { keyAttention } from './projects/attention.js';
import { AttentionService } from './projects/attention.service.js';

import type { ProductCtx } from './products/kit.js';
import type { Project } from '@saha-textile/release-console-contracts';

/**
 * A day the console writes or counts is the day in India: at half past one at night there, the clock of the world (UTC)
 * still says the evening before.
 */
const NIGHT = '2027-03-31T20:00:00.000Z';

beforeEach(() => vi.useFakeTimers({ now: Date.parse(NIGHT), toFake: ['Date'] }));
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

/** Vendors answer locally by address; the first matching route wins. */
function vendor(...routes: [RegExp, unknown][]) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string | URL) => {
			const body = routes.find(([re]) => re.test(String(url)))?.[1] ?? {};
			return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
		}),
	);
}
let n = 0;
const ctx = (over: Partial<ProductCtx> = {}): ProductCtx =>
	({
		key: `india-days-${++n}`,
		id: null,
		range: '24h',
		repository: 'owner/shop',
		repo: { id: 'shop', environments: [{ name: 'staging', label: 'Staging', cloudId: null, domains: [] }] },
		keyRefs: [],
		consoleKey: () => 'value',
		envTags: () => ({}),
		pruneEnvTags: vi.fn(),
		recent: () => [],
		recentAll: () => [],
		localRequests: () => [],
		writeKey: async () => 'write-key',
		...over,
	}) as unknown as ProductCtx;
const tab = async (screen: string, name: string, c = ctx()) =>
	JSON.stringify(await PRODUCT_SCREENS[screen]?.tabs[name]?.(c));
const form = async (screen: string, name: string, c = ctx()) =>
	JSON.stringify(await PRODUCT_SCREENS[screen]?.forms?.[name]?.read(c));

describe('the console’s times in words', () => {
	it('are India’s, on both sides of its midnight', () => {
		expect(when('2027-03-31T18:29:59Z')).toBe('2027-03-31 23:59');
		expect(when('2027-03-31T18:30:00Z')).toBe('2027-04-01 00:00');
		expect(when('2027-04-01T01:30:00+05:30')).toBe('2027-04-01 01:30');
		expect(ago('2026-12-31T20:00:00Z')).toBe('2027-01-01');
	});

	it('leave a day alone, a text and an impossible time as they are', () => {
		for (const words of ['2027-03-31', 'Tomorrow', '2027-03-31T10:00:99Z']) expect(india(words)).toBe(words);
	});
});

describe('a new snapshot', () => {
	it('is offered the name of today in India', async () => {
		vendor(
			[/\/droplets\/1$/, { droplet: { id: 1, name: 'web' } }],
			[/\/droplets\?/, { droplets: [{ id: 1, name: 'web' }] }],
			[/\/volumes/, { volumes: [{ id: 'v1', name: 'data', size_gigabytes: 1 }] }],
			[/\/regions/, { regions: [{ slug: 'blr1', available: true }] }],
			[/\/nfs\?/, { shares: [{ id: 's1', name: 'files', size_gib: 50 }] }],
		);
		expect(await form('droplets', 'snapshot')).toContain('web-2027-04-01');
		expect(await form('volumes', 'snapshot')).toContain('data-2027-04-01');
		expect(await form('dobackups', 'take')).toContain('snapshot-2027-04-01');
		expect(await form('nfs', 'op', ctx({ id: 's1' }))).toContain('files-2027-04-01');
	});
});

describe('lists that count or sort by day', () => {
	it('count a PIN entered since midnight in India as today’s', async () => {
		const entry = (at: string) => ({ at, action: 'x', detail: 'y', projectId: null });
		const auditLog = () => [entry('2027-03-31T18:29:59.000Z'), entry('2027-03-31T18:30:00.000Z'), entry(NIGHT)];
		expect(await tab('audit', 'list', ctx({ auditLog } as unknown as Partial<ProductCtx>))).toMatch(
			/"With the PIN, today","value":"?2/,
		);
	});

	it('start the release calendar at this month in India and put a release on its day there', async () => {
		vendor([
			/\/deployments\?/,
			[{ id: 1, environment: 'staging', sha: 'a', ref: 'main', created_at: '2027-03-31T18:30:00Z' }],
		]);
		const month = await tab('calendar', 'month');
		expect(month).toContain('Releases and freezes · 2027-04');
		expect(month).toContain('1 ✓ 1 release');
		expect(month).not.toContain('"2027-03"');
	});

	it('count a visit at half past midnight in India in its first hour', async () => {
		vendor([/\/deployments\?/, []]);
		// Two visits at 00:29 there (18:59 the evening before in UTC), nine at 09:05.
		const localRequests = () => [
			[Date.parse('2027-03-30T18:59:00Z'), null, 0, 2],
			[Date.parse('2027-03-30T03:35:00Z'), null, 0, 9],
		];
		expect(await tab('calendar', 'month', ctx({ localRequests } as unknown as Partial<ProductCtx>))).toContain(
			'local traffic): 0:00, 9:00.',
		);
	});

	it('writes when a container wrote a line, and says whose clock that is', async () => {
		const helper = async (_method: string, path: string) =>
			path.startsWith('/logs')
				? { lines: [`${NIGHT} up`, 'plain words'] }
				: { containers: [{ name: 'api', state: 'running' }], stats: [] };
		const log = await tab('tail', 'scroll', ctx({ helper } as unknown as Partial<ProductCtx>));
		expect(log).toContain('When (India)');
		expect(log).toContain('"at":"01:30:00","line":"up"');
	});

	it('write when a file in a bucket changed', async () => {
		vendor(
			[
				/list-type=2/,
				`<Contents><Key>a.jpg</Key><Size>2048</Size><LastModified>${NIGHT}</LastModified></Contents><Contents><Key>b.jpg</Key></Contents>`,
			],
			[/digitaloceanspaces\.com\/$/, '<Buckets><Bucket><Name>media</Name></Bucket></Buckets>'],
		);
		const files = await tab('spaces', 'files');
		expect(files).toContain('2027-04-01 01:30');
		expect(files).toContain('"at":""');
	});
});

describe('what needs the owner', () => {
	it('names the day in India on which a key or a deploy token ends, and since when old keys are kept', async () => {
		const key = { id: 'k', label: 'Key', kind: 'do-read', state: 'expiring', expiresAt: NIGHT, note: '' };
		const project = {
			id: 'acme',
			name: 'Acme',
			keys: [key],
			repositories: [
				{
					id: 'shop',
					name: 'shop',
					sourceCode: { vendor: 'none', keyId: null },
					cloud: [],
					edge: [],
					environments: [{ name: 'staging', label: 'Staging', cloudId: 'do1', domains: [] }],
				},
			],
		} as unknown as Project;
		expect(keyAttention(project)[0]?.detail).toBe('Ends 2027-04-01.');
		const readings: Readings = { mac: null, docker: null, helper: true, jobs: null, projects: [project] };
		expect(findings(readings).found.map((f) => f.detail)).toContain('Expiry 2027-04-01.');

		const service = new AttentionService(
			{
				project: () => project,
				rotation: () => ({
					pending: [],
					lastChanged: [],
					graceNames: ['OLD'],
					graceAt: '2027-01-31T20:00:00Z',
				}),
			} as never,
			{ runs: async () => ({ state: 'error' }), ops: async () => ({ state: 'error' }) } as never,
			{ firing: () => [] } as never,
			{
				deployTokens: async () =>
					[NIGHT, null, '2099-01-01T00:00:00Z'].map((expiresAt) => ({
						repositoryId: 'shop',
						environment: 'staging',
						name: 'acme-staging',
						expiresAt,
					})),
			} as never,
		);
		const items = await service.forProject('acme');
		const tokens = items.filter((i) => i.kind === 'deploy-token-expiring');
		expect(tokens.map((i) => i.title)).toEqual(['staging: the deploy token ends 2027-04-01']);
		expect(items.find((i) => i.kind === 'old-keys')?.detail).toContain('OLD kept since 2027-02-01.');
	});
});
