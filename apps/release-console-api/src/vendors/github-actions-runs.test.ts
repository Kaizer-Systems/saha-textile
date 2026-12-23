import { afterEach, describe, expect, it, vi } from 'vitest';

import { startWorkflow, workflowRun, workflowWaitingOn, type WorkflowAction } from './github-actions-runs.js';
import type { GithubHttp } from './github-deploys.js';

const REPO = 'Kaizer-Systems/saha-textile';
const answer = (status: number, body: unknown = null) => ({ status, headers: new Headers(), body });

/** A stand-in for GitHub: each URL answered from `routes` by its longest matching part; logs by job id. */
function github(routes: Record<string, { status: number; body?: unknown }>, logs: Record<string, string> = {}) {
	const get = vi.fn(async (url: string) => {
		const hit = Object.keys(routes)
			.filter((k) => url.endsWith(k) || url.includes(`${k}?`))
			.sort((a, b) => b.length - a.length)[0];
		return hit ? answer(routes[hit]!.status, routes[hit]!.body) : answer(404);
	});
	const send = vi.fn(async (..._args: unknown[]) => answer(204));
	const log = vi.fn(async (url: string) => logs[url.split('/').at(-2) as string] ?? null);
	return { http: { get, send, log } as unknown as GithubHttp, get, send, log };
}

const A: WorkflowAction = {
	workflow: 'traffic.yml',
	job: 'Traffic on',
	title: 'Traffic production · saha-textile-api-2 out on app-1 · request 0123456789ab · ',
	what: 'take api-2 on app-1 out of traffic',
};
const run = (id: number, status: string, display: string, over: Record<string, unknown> = {}) => ({
	id,
	html_url: `https://github.com/${REPO}/actions/runs/${id}`,
	status,
	conclusion: status === 'completed' ? 'success' : null,
	created_at: '2026-12-16T10:00:05Z',
	display_title: display,
	path: '.github/workflows/traffic.yml',
	event: 'workflow_dispatch',
	...over,
});
const job = (id: number, name = 'Traffic on production', status = 'completed', conclusion = 'failure') => ({
	id,
	name,
	status,
	conclusion,
	started_at: '2026-12-16T10:00:10Z',
	completed_at: '2026-12-16T10:00:40Z',
	steps: [{ name: 'Change the traffic on the server', status, conclusion }],
});
const runs = (list: unknown[]) => ({
	'/actions/workflows/traffic.yml/runs': { status: 200, body: { workflow_runs: list } },
});
const mine = `${A.title}main`;

afterEach(() => vi.unstubAllGlobals());

describe('a change the console runs as its own GitHub workflow', () => {
	it('starts the workflow on the branch with its inputs', async () => {
		const { http, send } = github({});
		await startWorkflow(REPO, 'k', 'main', A, { environment: 'production', request: '0123456789ab' }, http);
		expect(send).toHaveBeenCalledWith(
			'POST',
			`https://api.github.com/repos/${REPO}/actions/workflows/traffic.yml/dispatches`,
			'k',
			{ ref: 'main', inputs: { environment: 'production', request: '0123456789ab' } },
			{ 'x-github-api-version': '2022-11-28' },
		);
	});

	it('says why GitHub would not start it', async () => {
		const refusing = (status: number, body: unknown = {}) => {
			const g = github({});
			g.send.mockResolvedValueOnce(answer(status, body));
			return startWorkflow(REPO, 'k', 'staging', A, {}, g.http);
		};
		await expect(refusing(404)).rejects.toThrow(/traffic\.yml is not on staging and the default branch yet/);
		await expect(refusing(422, { message: 'Unexpected inputs provided: ["copy"]' })).rejects.toThrow(
			/does not take this change yet: its new inputs reach staging/,
		);
		await expect(refusing(422, null)).rejects.toThrow(/rules may not allow that branch/);
		await expect(refusing(401)).rejects.toThrow(/refused the key \(401\)/);
		await expect(refusing(403)).rejects.toThrow(/may not take api-2 on app-1 out of traffic \(403\)/);
		await expect(refusing(500)).rejects.toThrow(/answered 500 when asked to take api-2/);
	});

	it('follows only the run with its own title, with its wait, its job and a failure’s own words', async () => {
		expect(
			await workflowRun(REPO, 'k', A, github(runs([run(1, 'completed', 'Traffic production · other')])).http),
		).toBeNull();
		const waiting = github({
			...runs([run(7, 'waiting', mine)]),
			'/actions/runs/7/jobs': { status: 200, body: { jobs: [job(70, 'Traffic on production', 'waiting', 'x')] } },
			'/actions/runs/7/pending_deployments': { status: 200, body: [{ environment: { id: 41 } }] },
		});
		expect(await workflowRun(REPO, 'k', A, waiting.http)).toMatchObject({ id: 7, waiting: [41], failure: null });
		const failed = github(
			{
				...runs([run(8, 'completed', mine, { conclusion: 'failure' })]),
				'/actions/runs/8/jobs': { status: 200, body: { jobs: [job(80, 'Other'), job(81)] } },
			},
			{
				'81': '2026-12-16T10:00:30Z FAILED: saha-textile-api-2 is the last api copy taking traffic: it stays in.\n',
			},
		);
		expect(await workflowRun(REPO, 'k', A, failed.http)).toMatchObject({
			failure: 'saha-textile-api-2 is the last api copy taking traffic: it stays in.',
		});
		const noJob = github({
			...runs([run(9, 'completed', mine, { conclusion: 'cancelled' })]),
			'/actions/runs/9/jobs': { status: 200, body: {} },
		});
		expect(await workflowRun(REPO, 'k', A, noJob.http)).toMatchObject({ job: null, failure: null });
		const unread = github({
			...runs([run(10, 'completed', mine, { conclusion: 'failure' })]),
			'/actions/runs/10/jobs': { status: 200, body: { jobs: [job(100)] } },
		});
		expect(await workflowRun(REPO, 'k', A, unread.http)).toMatchObject({ failure: null });
		const done = github({
			...runs([run(11, 'running', mine, { conclusion: 7 })]),
			'/actions/runs/11/jobs': {
				status: 200,
				body: { jobs: [job(110, 'Traffic on production', 'in_progress', 'x')] },
			},
		});
		expect(await workflowRun(REPO, 'k', A, done.http)).toMatchObject({ conclusion: null, waiting: [] });
		expect(await workflowRun(REPO, 'k', A, github({}).http)).toBeNull();
		await expect(
			workflowRun(REPO, 'k', A, github({ '/actions/workflows/traffic.yml/runs': { status: 403 } }).http),
		).rejects.toThrow(/may not list the traffic\.yml runs \(403\)/);
	});

	it('approves only this workflow’s dispatched run with the title the check showed', async () => {
		const at = (body: unknown, pending: unknown = [{ environment: { id: 41 } }]) =>
			github({
				'/actions/runs/7': { status: 200, body },
				'/actions/runs/7/pending_deployments': { status: 200, body: pending },
			}).http;
		const waiting = run(7, 'waiting', mine);
		expect(await workflowWaitingOn(REPO, 'k', 7, A, at(waiting))).toEqual([41]);
		const refusedAs = /Run 7 is not the change to take api-2 on app-1 out of traffic that you were shown/;
		await expect(
			workflowWaitingOn(REPO, 'k', 7, A, at({ ...waiting, path: '.github/workflows/ci.yml' })),
		).rejects.toThrow(refusedAs);
		await expect(workflowWaitingOn(REPO, 'k', 7, A, at({ ...waiting, event: 'push' }))).rejects.toThrow(refusedAs);
		await expect(
			workflowWaitingOn(REPO, 'k', 7, A, at({ ...waiting, display_title: 'Traffic other' })),
		).rejects.toThrow(refusedAs);
		await expect(workflowWaitingOn(REPO, 'k', 7, A, at({ ...waiting, status: 'completed' }))).rejects.toThrow(
			/not waiting for an approval any more/,
		);
		await expect(workflowWaitingOn(REPO, 'k', 7, A, at(waiting, {}))).rejects.toThrow(
			/not waiting for an approval any more/,
		);
		await expect(workflowWaitingOn(REPO, 'k', 7, A, github({}).http)).rejects.toThrow(
			/answered 404 when asked to read the run to take api-2/,
		);
	});

	it('uses GitHub itself when given no stand-in', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({
				ok: false,
				status: 418,
				headers: new Headers(),
				json: async () => ({}),
				text: async () => '',
			})),
		);
		await expect(startWorkflow(REPO, 'k', 'main', A, {})).rejects.toThrow(/answered 418/);
		await expect(workflowRun(REPO, 'k', A)).rejects.toThrow(/answered 418/);
		await expect(workflowWaitingOn(REPO, 'k', 1, A)).rejects.toThrow(/answered 418/);
	});
});
