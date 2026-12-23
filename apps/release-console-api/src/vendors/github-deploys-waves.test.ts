import { describe, expect, it, vi } from 'vitest';

import { type GithubHttp, serverDeployView } from './github-deploys.js';

const REPO = 'example/shop';
const LOG = [
	'2026-12-07T10:00:00.0000000Z Waves: 1 · data servers: db-1 | 3 · apps: app-1',
	'2026-12-07T10:00:01.0000000Z Wave 1 · data servers · db-1: starting',
	'2026-12-07T10:00:09.0000000Z Wave 1 · data servers · db-1: done',
	'2026-12-07T10:00:10.0000000Z Wave 3 · apps · app-1: starting',
	'2026-12-07T10:00:40.0000000Z Wave 3 · apps · app-1: done',
].join('\n');

/** GitHub with one run of deploy.yml whose deploy job is in `job`, and the job's log from `log`. */
function github(id: number, job: Record<string, unknown> | null, log: () => Promise<string | null>, attempt?: number) {
	const get = vi.fn(async (url: string) => {
		const body = url.includes('/workflows/deploy.yml/runs')
			? {
					workflow_runs: [
						{
							id,
							display_title: 'Deploy staging · staging',
							...(attempt ? { run_attempt: attempt } : {}),
							status: 'completed',
							conclusion: 'success',
							head_branch: 'staging',
							head_sha: 'abcdef1234',
							created_at: '2026-12-07T10:00:00Z',
						},
					],
				}
			: url.endsWith('/jobs?per_page=100')
				? { jobs: job ? [{ id: 77, steps: [], ...job }] : [] }
				: {};
		return { status: 200, headers: new Headers(), body };
	});
	const send = vi.fn();
	return { get, send, log: vi.fn(log) } as unknown as GithubHttp & {
		get: ReturnType<typeof vi.fn>;
		log: ReturnType<typeof vi.fn>;
	};
}

describe('Live deploy reads a layout deploy’s waves (brief A7, P9)', () => {
	it('from the deploy job’s log once that job has ended, once per run', async () => {
		const http = github(
			501,
			{ name: 'Deploy to staging', status: 'completed', conclusion: 'success' },
			async () => LOG,
		);
		const view = await serverDeployView(REPO, 'staging', 'staging', 'k', http);
		expect(view.waves.map((w) => [w.number, w.words, w.state])).toEqual([
			[1, 'data servers', 'done'],
			[3, 'apps', 'done'],
		]);
		expect(http.log).toHaveBeenCalledWith('https://api.github.com/repos/example/shop/actions/jobs/77/logs', 'k');
		await serverDeployView(REPO, 'staging', 'staging', 'k', http);
		expect(http.log).toHaveBeenCalledTimes(1);
	});

	it('has none while the job runs, when GitHub gives no log, or for another job', async () => {
		const running = github(
			502,
			{ name: 'Deploy to staging', status: 'in_progress', conclusion: null },
			async () => LOG,
		);
		expect((await serverDeployView(REPO, 'staging', 'staging', 'k', running)).waves).toEqual([]);
		expect(running.log).not.toHaveBeenCalled();
		const unread = github(
			503,
			{ name: 'Deploy to staging', status: 'completed', conclusion: 'success' },
			async () => null,
		);
		expect((await serverDeployView(REPO, 'staging', 'staging', 'k', unread)).waves).toEqual([]);
		// Not kept: the next read asks GitHub again.
		await serverDeployView(REPO, 'staging', 'staging', 'k', unread);
		expect(unread.log).toHaveBeenCalledTimes(2);
		const other = github(504, null, async () => LOG);
		expect((await serverDeployView(REPO, 'staging', 'staging', 'k', other)).waves).toEqual([]);
		expect(other.log).not.toHaveBeenCalled();
		// The job gone between GitHub's two answers: nothing to read.
		const gone = github(
			505,
			{ name: 'Deploy to staging', status: 'completed', conclusion: 'success' },
			async () => LOG,
		);
		const first = gone.get.getMockImplementation();
		let jobsAsked = 0;
		gone.get.mockImplementation(async (url: string, ...rest: unknown[]) => {
			if (url.endsWith('/jobs?per_page=100') && (jobsAsked += 1) > 1)
				return { status: 200, headers: new Headers(), body: { jobs: [] } };
			return (first as (u: string, ...r: unknown[]) => Promise<unknown>)(url, ...rest);
		});
		expect((await serverDeployView(REPO, 'staging', 'staging', 'k', gone)).waves).toEqual([]);
		expect(gone.log).not.toHaveBeenCalled();
	});

	it('follows the waves live from the running job’s steps, one per wave, with no log read', async () => {
		const step = (name: string, status: string, conclusion: string | null) => ({ name, status, conclusion });
		const steps = [
			step('Ship the release and deploy it on the server', 'completed', 'success'),
			step('Wave 1 · data servers', 'completed', 'success'),
			step('Wave 2 · release steps', 'completed', 'skipped'),
			step('Wave 3 · apps', 'in_progress', null),
			step('Wave 4 · edges', 'queued', null),
		];
		const going = github(
			701,
			{ name: 'Deploy to staging', status: 'in_progress', conclusion: null, steps },
			async () => LOG,
		);
		const view = await serverDeployView(REPO, 'staging', 'staging', 'k', going);
		expect(view.waves.map((w) => [w.number, w.state, w.servers.length])).toEqual([
			[1, 'done', 0],
			[3, 'now', 0],
			[4, 'todo', 0],
		]);
		expect(going.log).not.toHaveBeenCalled();
		// Ended, but GitHub gives no log yet: still the steps, with nothing under way and nothing it never reached.
		const ended = github(
			702,
			{ name: 'Deploy to staging', status: 'completed', conclusion: 'failure', steps },
			async () => null,
		);
		expect((await serverDeployView(REPO, 'staging', 'staging', 'k', ended)).waves.map((w) => w.state)).toEqual([
			'done',
			'failed',
		]);
	});

	it('reads each attempt of a re-run on its own, and nothing stays under way once the job ended (review #7)', async () => {
		const ok = { name: 'Deploy to staging', status: 'completed', conclusion: 'failure' };
		const first = github(801, ok, async () => `${LOG.split('\n').slice(0, 4).join('\n')}`);
		const one = await serverDeployView(REPO, 'staging', 'staging', 'k', first);
		expect(one.run?.attempt).toBe(1);
		// Cancelled while app-1 was starting: that server and its wave stopped there, never "under way".
		expect(one.waves.map((w) => [w.number, w.state])).toEqual([
			[1, 'done'],
			[3, 'failed'],
		]);
		expect(one.waves[1]?.servers).toEqual([{ name: 'app-1', state: 'failed' }]);
		// "Re-run failed jobs": the same run id, attempt 2, read from its own log, not the first attempt's.
		const second = github(801, { ...ok, conclusion: 'success' }, async () => LOG, 2);
		const two = await serverDeployView(REPO, 'staging', 'staging', 'k', second);
		expect(two.run?.attempt).toBe(2);
		expect(second.log).toHaveBeenCalledTimes(1);
		expect(two.waves.map((w) => w.state)).toEqual(['done', 'done']);
	});

	it('keeps the last twenty runs’ waves', async () => {
		const ok = { name: 'Deploy to staging', status: 'completed', conclusion: 'success' };
		for (let id = 600; id < 622; id += 1)
			await serverDeployView(
				REPO,
				'staging',
				'staging',
				'k',
				github(id, ok, async () => LOG),
			);
		// The oldest was dropped, so its log is read again.
		const again = github(600, ok, async () => LOG);
		await serverDeployView(REPO, 'staging', 'staging', 'k', again);
		expect(again.log).toHaveBeenCalledTimes(1);
		const kept = github(621, ok, async () => LOG);
		await serverDeployView(REPO, 'staging', 'staging', 'k', kept);
		expect(kept.log).not.toHaveBeenCalled();
	});
});
