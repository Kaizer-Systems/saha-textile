import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { repositorySchema } from '@saha-textile/release-console-contracts';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ScalingActivity, linesOf } from './scaling-activity.js';
import { ScalingController } from './scaling.controller.js';
import { ScalingService, scaleAsk } from './scaling.service.js';
import { NotReady } from '../layouts/layouts.service.js';
import { HelperError } from '../runner/runner-client.js';
import { ConsoleStore } from '../store/console-store.js';
import { rowsOf } from '../store/whole.fixture.js';
import * as runs from '../vendors/github-actions-runs.js';
import { VendorError } from '../vendors/http.js';

vi.mock('../vendors/github-deploys.js', async (load) => ({
	...(await load<object>()),
	reviewServerDeploy: vi.fn(async () => undefined),
}));
vi.mock('../vendors/github-actions-runs.js', () => ({
	startWorkflow: vi.fn(async () => undefined),
	workflowRun: vi.fn(async () => null),
	workflowWaitingOn: vi.fn(async () => [41]),
}));

const req = { headers: { 'x-console-session': 's1' } } as never;
const NOW = Date.parse('2026-12-16T15:00:00.000Z');
const repo = repositorySchema.parse({
	id: 'saha-textile',
	name: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'Kaizer-Systems/saha-textile', keyId: 'gh' },
	environments: [
		{ name: 'local', label: 'Local' },
		{ name: 'production', label: 'Production', cloudId: 'digitalocean' },
	],
	cloud: [{ id: 'digitalocean', vendor: 'digitalocean' }],
});
const layout = {
	version: 1,
	environment: 'production',
	servers: { 'saha-textile-production': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['shop', 'api'] } },
};
const decision = (at: string, action: 'up' | 'down' | 'none', asked = false) => ({
	at,
	action,
	reason: 'p95 1,240 ms for 2 min',
	asked,
});
const part = (running: number, lastDecision: unknown = null) => ({
	mode: 'watch',
	running,
	inTraffic: running,
	lastDecision,
});
const frame = (over: Record<string, unknown> = {}) => ({
	scaler: {
		at: '2026-12-16T14:30:00.000Z',
		busy: false,
		parts: {
			shop: part(2, decision('2026-12-16T14:02:00.000Z', 'up')),
			api: part(2, decision('2026-12-16T14:02:00.000Z', 'none')),
			admin: part(1),
			worker: part(1, decision('2026-12-16T14:03:00.000Z', 'down', true)),
		},
		out: [],
		alerts: [
			{
				at: '2026-12-16T14:31:00.000Z',
				level: 'warning',
				kind: 'server-full',
				part: 'shop',
				text: 'wanted a copy but the server is full',
			},
			{ at: '2026-12-16T14:32:00.000Z', level: 'info', kind: 'scaled', part: 'shop', text: 'shop to 3' },
			{ at: '2026-12-16T14:33:00.000Z', level: 'red', kind: 'copy-failing', part: null, text: 'api-2 failing' },
		],
	},
	...over,
});

describe('Scaling › Activity’s lines from the scalers', () => {
	it('turns a frame’s decisions and alerts into lines, and none from a server without a scaler', () => {
		const lines = linesOf(frame() as never);
		expect(lines.map((l) => [l.kind, l.part, l.row.kind, l.row.change, l.row.result.text])).toEqual([
			['decision', 'shop', 'watch', 'would 2 → 3', 'watch only'],
			['decision', 'worker', 'change', '1 → 0', 'asked the server'],
			['server-full', 'shop', 'refused', 'server full', 'refused · alert sent'],
			['scaled', 'shop', 'change', 'scaled', 'info'],
			['copy-failing', '-', 'alert', 'copy failing', 'red'],
		]);
		expect(lines[4]?.row.part).toBe('server');
		expect(lines[4]?.row.result.tone).toBe('r');
		expect(linesOf({ scaler: null } as never)).toEqual([]);
		expect(linesOf({} as never)).toEqual([]);
	});

	describe('kept in the console’s database', () => {
		const dir = mkdtempSync(join(tmpdir(), 'release-console-scaling-'));
		process.env['CONSOLE_DATA_DIR'] = dir;
		const store = new ConsoleStore();
		afterAll(() => {
			store.onModuleDestroy();
			delete process.env['CONSOLE_DATA_DIR'];
		});

		it('keeps each line once as the frames arrive, a repeated decision once, and lets 90-day-old lines go', () => {
			let current = frame();
			let listener: ((env: string) => void) | null = null;
			const agents = {
				onFrame: vi.fn((fn: (env: string) => void) => {
					listener = fn;
					return () => (listener = null);
				}),
				view: vi.fn(() => ({
					agents: [
						{ server: 'saha-textile-production', frame: current },
						{ server: 'quiet', frame: null },
					],
				})),
			};
			const activity = new ScalingActivity(agents as never, store);
			activity.now = () => NOW;
			activity.onModuleInit();
			(listener as unknown as (env: string) => void)('production');
			(listener as unknown as (env: string) => void)('production');
			expect(activity.rows('production')).toHaveLength(5);
			// The same decision 30 s later: kept once; 6 minutes later: a new line.
			const again = (at: string) => {
				current = frame();
				current.scaler.parts.shop = part(2, decision(at, 'up'));
				activity.record('production');
			};
			again('2026-12-16T14:02:30.000Z');
			expect(activity.rows('production')).toHaveLength(5);
			again('2026-12-16T14:08:30.000Z');
			expect(activity.rows('production')).toHaveLength(6);
			current = frame();
			current.scaler.parts.shop = part(3, decision('2026-12-16T14:09:00.000Z', 'up'));
			activity.record('production');
			expect(activity.rows('production').map((r) => r.change)).toContain('would 3 → 4');
			// A line kept 91 days ago goes at the next frame.
			activity.now = () => NOW + 91 * 86_400_000;
			activity.record('production');
			expect(activity.rows('production')).toHaveLength(0);
			store
				.db()
				.prepare('INSERT INTO scaling_activity (env, server, at, kind, part, json) VALUES (?, ?, ?, ?, ?, ?)')
				.run('production', 's', '2099-01-01T00:00:00.000Z', 'x', 'shop', '{"bad":true}');
			expect(activity.rows('production')).toEqual([]);
			activity.onModuleDestroy();
			expect(listener).toBeNull();
			activity.onModuleDestroy();
		});

		it('keeps a frame’s lines together, or none of them', async () => {
			const agents = {
				onFrame: vi.fn(() => () => undefined),
				view: () => ({ agents: [{ server: 'saha-textile-production', frame: frame() }] }),
			};
			const rows = await rowsOf(() => {
				process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-scaling-'));
				const own = new ConsoleStore();
				const activity = new ScalingActivity(agents as never, own);
				activity.now = () => NOW;
				// Its table is there, as after the first frame of any server.
				activity.rows('production');
				return { store: own, run: () => activity.record('production') };
			});
			expect(rows).toBe(5);
		});

		it('keeps each server’s watcher alert as its own line, two in the same second included', () => {
			const at = '2026-12-19T06:00:40.000Z';
			const watcher = (server: string) => ({
				at,
				level: 'warning',
				kind: 'server-kept',
				part: null,
				server,
				text: `${server} is unwell, kept in`,
			});
			const current = frame();
			current.scaler.alerts = [
				watcher('web-1'),
				watcher('web-2'),
				{
					at,
					level: 'red',
					kind: 'server-out',
					part: null,
					server: 'web-3',
					text: 'web-3 left Cloudflare’s rotation',
				},
			] as never;
			const lines = linesOf(current as never).filter(
				(line) => line.row.by === 'scaler' && line.kind !== 'decision',
			);
			expect(lines.map((line) => [line.kind, line.part, line.row.part, line.row.change])).toEqual([
				['server-kept', 'server:web-1', 'web-1', 'server kept in rotation'],
				['server-kept', 'server:web-2', 'web-2', 'server kept in rotation'],
				['server-out', 'server:web-3', 'web-3', 'server out of rotation'],
			]);
			const agents = {
				onFrame: vi.fn(() => () => undefined),
				view: vi.fn(() => ({ agents: [{ server: 'saha-textile-production-db-1', frame: current }] })),
			};
			const activity = new ScalingActivity(agents as never, store);
			activity.now = () => Date.parse(at);
			activity.record('production');
			expect(
				activity
					.rows('production')
					.filter((row) => row.at === at)
					.map((row) => row.part)
					.sort(),
			).toEqual(['web-1', 'web-2', 'web-3']);
		});

		it('answers Activity with the scalers’ lines and the Scale workflow’s runs, newest first', async () => {
			const { s } = service();
			s.now = () => NOW;
			const get = vi.fn(async () => ({
				status: 200,
				headers: new Headers(),
				body: {
					workflow_runs: [
						{
							display_title: 'Scale production · shop → 3 · request 0123456789ab · main',
							status: 'completed',
							conclusion: 'success',
							created_at: '2026-12-16T14:40:00.000Z',
							html_url: 'https://github.com/x/1',
							actor: { login: 'owner' },
							run_number: 3,
						},
						{
							display_title: 'Scale production · api → 2 · main',
							status: 'completed',
							conclusion: 'failure',
							created_at: '2026-12-16T14:20:00.000Z',
							html_url: '',
							actor: {},
							run_number: 4,
						},
						{
							display_title: 'Scale production · api → 2 · main',
							status: 'waiting',
							created_at: '2026-12-16T14:10:00.000Z',
						},
						{
							display_title: 'Scale production · api → 3 · main',
							status: 'in_progress',
							created_at: '2026-12-16T14:05:00.000Z',
						},
						{
							display_title: 'Scale production · api → 1 · main',
							status: 'completed',
							conclusion: 'cancelled',
							created_at: '2026-12-16T14:04:00.000Z',
						},
						{
							display_title: 'Scale staging · api → 2 · staging',
							status: 'completed',
							created_at: '2026-12-16T14:00:00.000Z',
						},
						{ display_title: 'Deploy production', status: 'completed' },
						{
							display_title: 'Scale production · api → 2 · main',
							status: 'completed',
							created_at: '2026-01-01T00:00:00.000Z',
						},
					],
				},
			}));
			s.http = { get, send: vi.fn(), log: vi.fn() } as never;
			const view = await s.activity('saha-textile', 'saha-textile', 'production');
			expect(view.rows.map((r) => [r.part, r.change, r.by, r.result.text, r.url])).toEqual([
				['shop', '→ 3', 'owner · console · request 0123456789ab', 'done', 'https://github.com/x/1'],
				['shop', 'scaled', 'scaler', 'info', null],
				['api', '→ 2', 'someone · GitHub › Scale #4', 'refused or failed', null],
				['api', '→ 2', 'someone · GitHub › Scale #0', 'waiting for your approval', null],
				['api', '→ 3', 'someone · GitHub › Scale #0', 'running', null],
				['api', '→ 1', 'someone · GitHub › Scale #0', 'cancelled', null],
			]);
			s.http = { get: vi.fn(async () => ({ status: 403, headers: new Headers(), body: null })) } as never;
			expect((await s.activity('saha-textile', 'saha-textile', 'production')).rows).toHaveLength(1);
			s.http = { get: vi.fn(async () => Promise.reject(new Error('offline'))) } as never;
			expect((await s.activity('saha-textile', 'saha-textile', 'production')).rows).toHaveLength(1);
		});
	});
});

function service(opts: { layouts?: () => Promise<unknown> } = {}) {
	const projects = {
		repository: vi.fn(() => ({ project: { id: 'saha-textile', keys: [{ id: 'gh' }] }, repo })),
		valueOf: vi.fn(async () => 'github-key-not-real'),
	};
	const layouts = {
		reading: vi.fn(
			opts.layouts ??
				(async () => ({
					context: { envName: 'production', branch: 'main', target: 'production' },
					source: 'file',
					layout,
					problems: [],
					addresses: {},
				})),
		),
	};
	const lock = { confirm: vi.fn() };
	const store = { audit: vi.fn() };
	const lines = {
		rows: vi.fn(() => [
			{
				at: '2026-12-16T14:32:00.000Z',
				kind: 'change',
				part: 'shop',
				change: 'scaled',
				why: 'shop to 3',
				by: 'scaler',
				result: { text: 'info', tone: 'c' },
				url: null,
			},
		]),
	};
	const s = new ScalingService(projects as never, layouts as never, lock as never, store as never, lines as never);
	return { s, lock, store, layouts };
}

describe('scaling by hand and Settings', () => {
	beforeEach(() => vi.clearAllMocks());

	it('reads the layout Settings edits, and says why an environment has none', async () => {
		const { s } = service();
		expect(await s.view('saha-textile', 'saha-textile', 'production')).toMatchObject({
			state: 'ok',
			data: {
				environment: 'production',
				source: 'file',
				branch: 'main',
				file: 'docker/production/layouts/production.yaml',
				layout,
			},
		});
		const local = service({ layouts: async () => Promise.reject(new NotReady('Local runs here.')) });
		expect(await local.s.view('saha-textile', 'saha-textile', 'local')).toEqual({
			state: 'not-connected',
			message: 'Local runs here.',
		});
		const vendor = service({ layouts: async () => Promise.reject(new VendorError('GitHub answered 500.', 500)) });
		expect((await vendor.s.view('saha-textile', 'saha-textile', 'production')).state).toBe('error');
		const helper = service({ layouts: async () => Promise.reject(new HelperError('planner', 502)) });
		expect((await helper.s.view('saha-textile', 'saha-textile', 'production')).state).toBe('error');
		const broken = service({ layouts: async () => Promise.reject(new Error('boom')) });
		await expect(broken.s.view('saha-textile', 'saha-textile', 'production')).rejects.toThrow('boom');
	});

	it('starts scale.yml after the device check, follows its run and approves it', async () => {
		const { s, lock, store } = service();
		const c = new ScalingController(s);
		const body = { pin: '135790', server: 'saha-textile-production', part: 'shop', copies: 3, why: 'Sale evening' };
		const { request } = await c.startScale(req, 'saha-textile', 'saha-textile', 'production', body);
		expect(lock.confirm).toHaveBeenCalledWith(
			's1',
			'135790',
			'scale shop on saha-textile-production to 3 in production',
		);
		expect(vi.mocked(runs.startWorkflow).mock.calls[0]?.[4]).toEqual({
			environment: 'production',
			part: 'shop',
			copies: '3',
			reason: 'Sale evening',
			request,
		});
		expect(store.audit).toHaveBeenCalledWith(
			'saha-textile',
			'server-scale-started',
			`saha-textile · Production · shop on saha-textile-production scaled to 3 by you · PIN · “Sale evening” · request ${request}`,
		);
		const q = { server: 'saha-textile-production', part: 'shop', copies: '3', request };
		expect(await c.scale('saha-textile', 'saha-textile', 'production', q)).toEqual({ run: null });
		expect(vi.mocked(runs.workflowRun).mock.calls.at(-1)?.[2]).toMatchObject({
			title: `Scale production · shop → 3 · request ${request} · `,
			job: 'Scale on',
		});
		expect(
			await c.reviewScale(req, 'saha-textile', 'saha-textile', 'production', {
				...q,
				copies: 3,
				pin: '135790',
				runId: 5,
				approve: true,
			}),
		).toEqual({ ok: true });
		expect(store.audit).toHaveBeenLastCalledWith(
			'saha-textile',
			'server-scale-approved',
			`saha-textile · Production · shop on saha-textile-production scaled to 3 by you · PIN · run 5 · request ${request}`,
		);
		expect(await c.view('saha-textile', 'saha-textile', 'production')).toMatchObject({ state: 'ok' });
		expect(scaleAsk({ target: 'staging' }, { server: 'web-1', part: 'api', copies: 2, why: '' }).words).toBe(
			'api on web-1 scaled to 2 by you · PIN',
		);
		const activity = vi.spyOn(s, 'activity').mockResolvedValueOnce({ rows: [] });
		expect(await c.activity('saha-textile', 'saha-textile', 'production')).toEqual({ rows: [] });
		expect(activity).toHaveBeenCalledWith('saha-textile', 'saha-textile', 'production');
	});
});
