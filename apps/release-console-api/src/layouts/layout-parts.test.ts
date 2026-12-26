import { afterEach, describe, expect, it, vi } from 'vitest';

import { SERVICE_PARTS, agentFacts, peak, quietestHour, versionWords } from './layout-facts.js';
import {
	cancelRun,
	fileAt,
	forgetLogs,
	live,
	liveRelease,
	moveRuns,
	partImages,
	savedAt,
	startDeploy,
} from './layout-github.js';
import { readMoveLog } from './move-log.js';

import type { LayoutHttp } from './layout-github.js';
import type { AgentFrame, AgentsView } from '@saha-textile/release-console-contracts';

const NOW = Date.parse('2026-12-07T10:00:00.000Z');
const LOG = [
	'2026-12-07T02:16:01.1234567Z Check: db-2 answers, has room, and runs the same version. redis moves db-1 → db-2.',
	'2026-12-07T02:17:00.0000000Z Back up: db-1',
	'2026-12-07T02:17:30.0000000Z join: db-2',
	'2026-12-07T02:18:00.0000000Z Copy: the new server follows the old one',
	'plain line without a time',
].join('\n');

describe('a move’s log', () => {
	it('reads each step’s words and time, where the part moves, and how it ended', () => {
		const running = readMoveLog(LOG, 'running');
		expect(running.from).toBe('db-1');
		expect(running.to).toBe('db-2');
		expect(running.steps.map((s) => s.state)).toEqual(['done', 'done', 'now', 'todo', 'todo', 'todo', 'todo']);
		expect(running.steps[1]).toEqual({
			key: 'backup',
			state: 'done',
			words: 'Back up: db-1',
			at: '2026-12-07T02:17:00Z',
		});
		const failed = readMoveLog(
			`${LOG}\n2026-12-07T02:30:00Z switch: db-2\n2026-12-07T02:31:00Z Switch: background jobs pause\nPutting redis back on db-1\nFAILED: The switch did not complete, so redis was put back on db-1.`,
			'failed',
		);
		expect(failed.steps[4]).toMatchObject({
			state: 'failed',
			words: 'Switch: background jobs pause',
			at: '2026-12-07T02:30:00Z',
		});
		expect(failed.failure).toMatch(/put back on db-1/);
		expect(failed.putBack).toBe(true);
		// Nothing to read yet: the first step is under way; a run that ended well did every step.
		expect(readMoveLog(null, 'running').steps[0]?.state).toBe('now');
		expect(readMoveLog(null, 'failed').steps[0]?.state).toBe('failed');
		expect(readMoveLog('', 'success').steps.every((s) => s.state === 'done')).toBe(true);
	});
});

const frame = (containers: AgentFrame['containers'], host: Partial<AgentFrame['host']> = {}): AgentFrame => ({
	v: 1,
	server: 'db-1',
	environment: 'production',
	at: new Date(NOW).toISOString(),
	seq: 1,
	host: {
		cores: [10],
		cpu: 12.4,
		memTotal: 8 * 1024 ** 3,
		memUsed: 5 * 1024 ** 3,
		diskTotal: 100 * 1024 ** 3,
		diskUsed: 40 * 1024 ** 3,
		netRx: 1,
		netTx: 1,
		load1: 0.1,
		uptimeS: 1,
		...host,
	},
	containers,
	links: [],
});
const container = (service: string, image: string, state = 'running'): AgentFrame['containers'][number] => ({
	name: `saha-textile-production-${service}-1`,
	service,
	image,
	digest: '',
	state,
	health: 'healthy',
	restarts: 0,
	startedAt: null,
	release: null,
	oomKilled: false,
	cpu: 1,
	mem: 1,
	memLimit: null,
	netRx: 1,
	netTx: 1,
	blkRead: 1,
	blkWrite: 1,
});

describe('what the agents say about a server', () => {
	it('reads its figures, its data parts and their versions', () => {
		const view: AgentsView = {
			everyMs: 2000,
			agents: [
				{
					environment: 'production',
					server: 'db-1',
					enrolledAt: '',
					lastAt: new Date(NOW - 5000).toISOString(),
					silent: false,
					frame: frame([
						container('mongo', 'mongo:9.0.4'),
						container('redis', 'redis:8.8.4-alpine'),
						container('redis', 'redis:8.8.4-alpine'),
						container('meilisearch', 'getmeili/meilisearch:v1.16.0', 'exited'),
						container('edge', 'nginx:1.30.6'),
						container('something', 'x'),
					]),
				},
				{
					environment: 'production',
					server: 'web-1',
					enrolledAt: '',
					lastAt: null,
					silent: false,
					frame: null,
				},
				{
					environment: 'production',
					server: 'app-1',
					enrolledAt: '',
					lastAt: new Date(NOW - 600_000).toISOString(),
					silent: true,
					frame: frame([], { cpu: null, memUsed: null, diskUsed: null }),
				},
			],
		};
		const db = agentFacts(view, 'db-1', NOW);
		expect(db).toMatchObject({ cpu: 12, ram: 63, diskFreeGb: 60, reachable: true });
		expect(db?.running).toEqual([
			{ part: 'mongo', version: 'mongo 9.0.4' },
			{ part: 'redis', version: 'redis 8.8.4' },
		]);
		expect(db?.containers['redis']).toHaveLength(2);
		expect(db?.containers['search']).toHaveLength(1);
		expect(agentFacts(view, 'web-1', NOW)).toBeNull();
		expect(agentFacts(view, 'nowhere', NOW)).toBeNull();
		expect(agentFacts(view, 'app-1', NOW)).toMatchObject({
			cpu: null,
			ram: null,
			diskFreeGb: null,
			reachable: null,
		});
		expect(versionWords('getmeili/meilisearch:v1.16.0@sha256:abc')).toBe('meilisearch v1.16.0');
		expect(versionWords('mongo')).toBe('mongo');
		expect(SERVICE_PARTS['meilisearch']).toBe('search');
	});

	it('finds last week’s peaks and quietest hour', () => {
		expect(
			peak([
				{
					source: 'x',
					name: 'mem',
					points: [
						[1, 5],
						[2, 9],
					],
				},
				{ source: 'y', name: 'mem', points: [] },
			]),
		).toBe(9);
		expect(peak([])).toBeNull();
		expect(quietestHour([], NOW)).toBeNull();
		// Tuesday 08:00 to 09:00 in India is the quietest (03:00 UTC is in it); it next comes on 8 Dec.
		const hour = (day: number, h: number) =>
			Date.parse(`2026-11-${String(30 + day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00Z`);
		const points: [number, number][] = [
			[Date.parse('2026-11-30T03:05:00Z'), 1],
			[Date.parse('2026-11-30T03:10:00Z'), 3],
			[hour(0, 4), 9],
			[Date.parse('2026-12-01T03:00:00Z'), 1],
			[Date.parse('2026-12-02T05:00:00Z'), 2],
		];
		expect(quietestHour(points, NOW)).toEqual({ label: 'Tue 08:00', at: '2026-12-08T02:30:00.000Z' });
		// Within the hour ahead it waits a week.
		expect(quietestHour([[Date.parse('2026-11-30T10:00:00Z'), 1]], NOW)?.at).toBe('2026-12-14T09:30:00.000Z');
		// Half past midnight on Monday in India is still Sunday in UTC.
		expect(quietestHour([[Date.parse('2026-11-29T19:00:00Z'), 1]], NOW)).toEqual({
			label: 'Mon 00:00',
			at: '2026-12-13T18:30:00.000Z',
		});
	});
});

/** GitHub as a table of answers by URL ending. */
function github(answers: Record<string, { status: number; body?: unknown }>, logs: Record<string, string | null> = {}) {
	const calls: string[] = [];
	const http: LayoutHttp = {
		get: vi.fn(async (url: string) => {
			calls.push(url);
			const hit = Object.entries(answers).find(([end]) => url.endsWith(end));
			return { status: hit?.[1].status ?? 404, headers: new Headers(), body: hit?.[1].body ?? null };
		}),
		send: vi.fn(async (_m, url: string, _k, payload: unknown) => {
			calls.push(`${url} ${JSON.stringify(payload)}`);
			const hit = Object.entries(answers).find(([end]) => url.endsWith(end));
			return { status: hit?.[1].status ?? 404, headers: new Headers(), body: hit?.[1].body ?? null };
		}),
		log: vi.fn(async (url: string) => logs[url.split('/jobs/')[1] ?? ''] ?? null),
		post: vi.fn(async (url: string) => (url.includes('/runs/7/') ? 202 : 409)),
	};
	return { http, calls };
}
/** A release tag's ref as git/matching-refs lists it: deploy.yml pushes plain refs on the deployed commit. */
const ref = (name: string, type = 'commit') => ({
	ref: `refs/tags/${name}`,
	object: { sha: '4b1c9e2a0000000000000000000000000000beef', type },
});
const R = 'o/r';

describe('the layout’s GitHub side', () => {
	afterEach(() => {
		forgetLogs();
		vi.unstubAllGlobals();
	});

	it('reads a file at a ref, the live release and the parts’ images', async () => {
		const { http, calls } = github({
			'layouts/production.yaml?ref=main': {
				status: 200,
				body: { content: Buffer.from('version: 1\n').toString('base64') },
			},
			'parts/mongo.yaml?ref=main': {
				status: 200,
				body: { content: Buffer.from('services:\n  mongo:\n    image: mongo:9.0.4\n').toString('base64') },
			},
			'parts/redis.yaml?ref=main': { status: 200, body: { content: Buffer.from('nothing').toString('base64') } },
			// Only production's refs are asked for; an annotated tag (no plain commit ref) or a name that is no release of
			// production is left out.
			'git/matching-refs/tags/production-': {
				status: 200,
				body: [
					ref('production-20261202-091200-4b1c9e2a'),
					ref('production-20261203-091200-4b1c9e2a'),
					ref('production-20261204-091200-4b1c9e2a', 'tag'),
					ref('production-eu-20261205-091200-4b1c9e2a'),
					ref('production-notes'),
				],
			},
			'git/matching-refs/tags/development-': { status: 200, body: [] },
		});
		expect(await fileAt(R, 'k', 'docker/production/layouts/production.yaml', 'main', http)).toBe('version: 1\n');
		expect(await fileAt(R, 'k', 'docker/production/layouts/staging.yaml', 'main', http)).toBeNull();
		expect(calls[0]).toContain('/contents/docker/production/layouts/production.yaml?ref=main');
		expect(await liveRelease(R, 'production', 'k', http)).toEqual({
			release: 'production-20261203-091200-4b1c9e2a',
			at: '2026-12-03T09:12:00Z',
		});
		expect(await liveRelease(R, 'development', 'k', http)).toBeNull();
		expect(await partImages(R, 'k', 'main', http)).toEqual({ mongo: 'mongo:9.0.4' });
		const refused = github({
			'x.yaml?ref=main': { status: 401 },
			'git/matching-refs/tags/production-': { status: 500 },
		}).http;
		await expect(fileAt(R, 'k', 'x.yaml', 'main', refused)).rejects.toThrow(/refused the key/);
		await expect(liveRelease(R, 'production', 'k', refused)).rejects.toThrow(
			/answered 500 when asked to list the release tags/,
		);
	});

	it('finds an environment’s live release however many tags another environment has (review R7 M3)', async () => {
		// GitHub's tags list is one page of 100 by name: a hundred staging releases fill it, and production's are only
		// found by asking for production's own refs.
		const staging = Array.from({ length: 100 }, (_, i) => ({
			name: `staging-202612${String(10 + (i % 20)).padStart(2, '0')}-0${i % 10}0000-4b1c9e2a`,
		}));
		const { http, calls } = github({
			'tags?per_page=100': { status: 200, body: staging },
			'git/matching-refs/tags/production-': {
				status: 200,
				body: [ref('production-20261201-091200-4b1c9e2a'), ref('production-20261130-091200-4b1c9e2a')],
			},
		});
		expect(await liveRelease(R, 'production', 'k', http)).toEqual({
			release: 'production-20261201-091200-4b1c9e2a',
			at: '2026-12-01T09:12:00Z',
		});
		expect(calls).toEqual([`https://api.github.com/repos/${R}/git/matching-refs/tags/production-`]);
	});

	it('follows the move runs with their steps, reading an ended run’s log once', async () => {
		const runs = [
			{
				id: 9,
				display_title: 'Move production · redis · main',
				status: 'in_progress',
				conclusion: null,
				html_url: 'u9',
				created_at: '2026-12-07T02:14:00Z',
			},
			{
				id: 8,
				display_title: 'Move production · search · main',
				status: 'completed',
				conclusion: 'success',
				html_url: 'u8',
				created_at: '2026-12-02T09:12:00Z',
			},
			{
				id: 6,
				display_title: 'Remove an old copy production · mongo · main',
				status: 'waiting',
				conclusion: null,
				html_url: 'u6',
				created_at: '2026-12-01T00:00:00Z',
			},
			{ id: 5, display_title: 'Deploy production · main', status: 'completed', conclusion: 'success' },
			{ id: 4, display_title: 'Move staging · redis · staging', status: 'completed', conclusion: 'success' },
		];
		const { http } = github(
			{
				'deploy.yml/runs?per_page=50': { status: 200, body: { workflow_runs: runs } },
				'/runs/9/jobs?per_page=100': {
					status: 200,
					body: { jobs: [{ id: 91, name: 'Deploy to production', status: 'in_progress' }] },
				},
				'/runs/8/jobs?per_page=100': {
					status: 200,
					body: { jobs: [{ id: 81, name: 'Deploy to production', status: 'completed' }] },
				},
				'/runs/6/jobs?per_page=100': { status: 200, body: { jobs: [] } },
			},
			{ '81/logs': LOG.replaceAll('redis', 'search') },
		);
		const read = await moveRuns(R, 'production', 'k', http);
		expect(read.map((r) => [r.id, r.action, r.part, r.waiting])).toEqual([
			[9, 'move', 'redis', false],
			[8, 'move', 'search', false],
			[6, 'remove-old-copy', 'mongo', true],
		]);
		expect(read[0]?.steps[0]?.state).toBe('now');
		expect(read[1]).toMatchObject({ from: 'db-1', to: 'db-2', conclusion: 'success' });
		expect(read[1]?.steps.every((s) => s.state === 'done')).toBe(true);
		await moveRuns(R, 'production', 'k', http);
		// The ended run's jobs and log were read once; the running one is read again.
		expect(vi.mocked(http.log)).toHaveBeenCalledTimes(1);
		expect(await moveRuns(R, 'production', 'k', github({}).http)).toEqual([]);
		await expect(
			moveRuns(R, 'production', 'k', github({ 'deploy.yml/runs?per_page=50': { status: 403 } }).http),
		).rejects.toThrow(/answered 403 when asked to list deploy runs/);
		// A failed run ends at the step it reached.
		const failed = github(
			{
				'deploy.yml/runs?per_page=50': {
					status: 200,
					body: { workflow_runs: [{ ...runs[0], status: 'completed', conclusion: 'failure' }] },
				},
				'/runs/9/jobs?per_page=100': {
					status: 200,
					body: { jobs: [{ id: 91, name: 'Deploy to production', status: 'completed' }] },
				},
			},
			{ '91/logs': `${LOG}\nFAILED: The copy did not complete.` },
		);
		expect((await moveRuns(R, 'production', 'k', failed.http))[0]).toMatchObject({
			failure: 'The copy did not complete.',
		});
	});

	it('reads a staged move from its job’s steps, stages not listed yet as to come, and the file’s saved date', async () => {
		const { http } = github({
			'deploy.yml/runs?per_page=50': {
				status: 200,
				body: {
					workflow_runs: [
						{
							id: 12,
							display_title: 'Move production · mongo · main',
							status: 'in_progress',
							conclusion: null,
						},
					],
				},
			},
			'/runs/12/jobs?per_page=100': {
				status: 200,
				body: {
					jobs: [
						{
							id: 121,
							name: 'Deploy to production',
							status: 'in_progress',
							steps: [
								{ name: 'Set up job', status: 'completed', conclusion: 'success' },
								{
									name: 'Move · Check',
									status: 'in_progress',
									conclusion: null,
									started_at: '2026-12-07T05:02:00Z',
								},
							],
						},
					],
				},
			},
		});
		const [run] = await moveRuns(R, 'production', 'k', http);
		expect(run?.steps.map((s) => s.state)).toEqual(['now', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo']);
		expect(run?.steps[0]?.at).toBe('2026-12-07T05:02:00Z');
		expect(run?.putBack).toBeNull();
		const saved = github({
			'commits?path=docker%2Fproduction%2Flayouts%2Fproduction.yaml&sha=main&per_page=1': {
				status: 200,
				body: [{ commit: { committer: { date: '2026-12-07T04:00:00Z' } } }],
			},
		});
		expect(await savedAt(R, 'k', 'docker/production/layouts/production.yaml', 'main', saved.http)).toBe(
			'2026-12-07T04:00:00Z',
		);
		// GitHub has nothing, or would not say: no date, and the view goes on.
		expect(await savedAt(R, 'k', 'x.yaml', 'main', github({}).http)).toBeNull();
		const empty = github({ 'per_page=1': { status: 200, body: [] } });
		expect(await savedAt(R, 'k', 'x.yaml', 'main', empty.http)).toBeNull();
	});

	it('starts the Deploy workflow’s actions and stops a run, saying why GitHub would not', async () => {
		const ok = github({ 'deploy.yml/dispatches': { status: 204 } });
		await startDeploy(R, 'production', 'k', 'main', { plan_only: 'true' }, ok.http);
		expect(ok.calls[0]).toContain('{"ref":"main","inputs":{"environment":"production","plan_only":"true"}}');
		await expect(startDeploy(R, 'production', 'k', 'main', {}, github({}).http)).rejects.toThrow(/not on main/);
		await expect(
			startDeploy(
				R,
				'production',
				'k',
				'main',
				{ action: 'move', part: 'redis' },
				github({
					'deploy.yml/dispatches': {
						status: 422,
						body: { message: 'Unexpected inputs provided: ["action"]' },
					},
				}).http,
			),
		).rejects.toThrow(/does not take action and part yet/);
		await expect(
			startDeploy(
				R,
				'production',
				'k',
				'main',
				{},
				github({ 'deploy.yml/dispatches': { status: 422, body: {} } }).http,
			),
		).rejects.toThrow(/rules may not allow that branch/);
		await expect(
			startDeploy(R, 'production', 'k', 'main', {}, github({ 'deploy.yml/dispatches': { status: 500 } }).http),
		).rejects.toThrow(/answered 500/);
		await cancelRun(R, 'k', 7, ok.http);
		await expect(cancelRun(R, 'k', 8, ok.http)).rejects.toThrow(/answered 409 when asked to stop the move/);
	});

	it('reads logs and stops runs over https with the key', async () => {
		const fetch = vi.fn(async (url: string, _init?: RequestInit) => ({
			ok: !url.includes('missing'),
			status: 202,
			text: async () => 'log text',
		}));
		vi.stubGlobal('fetch', fetch);
		expect(await live.log('https://api.github.com/x/logs', 'k')).toBe('log text');
		expect(await live.log('https://api.github.com/missing/logs', 'k')).toBeNull();
		expect(await live.post('https://api.github.com/x/cancel', 'k')).toBe(202);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new Error('offline'))),
		);
		expect(await live.log('https://api.github.com/x/logs', 'k')).toBeNull();
		expect(fetch.mock.calls[0]?.[1]).toMatchObject({ headers: { authorization: 'Bearer k' } });
	});
});
