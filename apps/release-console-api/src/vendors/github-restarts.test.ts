import { describe, expect, it, vi } from 'vitest';

import { type GithubHttp, live } from './github-deploys.js';
import { restartWaitingOn, serverRestartRun, startServerRestart } from './github-restarts.js';

const REPO = 'Kaizer-Systems/saha-textile';
const REQUEST = '0123456789ab';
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

const title = (request = REQUEST, part = 'worker-1', server = 'app-1') =>
	`Restart production · ${part} on ${server} · ${request} · main`;
const run = (id: number, status: string, display: string, over: Record<string, unknown> = {}) => ({
	id,
	html_url: `https://github.com/${REPO}/actions/runs/${id}`,
	status,
	conclusion: status === 'completed' ? 'success' : null,
	created_at: '2026-12-07T10:00:05Z',
	display_title: display,
	path: '.github/workflows/deploy.yml',
	event: 'workflow_dispatch',
	...over,
});
const job = (id: number, name = 'Restart on production', status = 'completed', conclusion = 'failure') => ({
	id,
	name,
	status,
	conclusion,
	started_at: '2026-12-07T10:00:10Z',
	completed_at: '2026-12-07T10:00:40Z',
	steps: [{ name: 'Restart the container on the server', status, conclusion }],
});
const runs = (list: unknown[]) => ({
	'/actions/workflows/deploy.yml/runs': { status: 200, body: { workflow_runs: list } },
});
const Q = { server: 'app-1', part: 'worker-1', request: REQUEST };

describe('restarting a container on a server through deploy.yml', () => {
	it('starts the restart action with the server, the part and its own request id, on the environment’s branch', async () => {
		const { http, send } = github({});
		await startServerRestart(REPO, 'production', 'k', 'main', 'app-1', 'worker-1', REQUEST, http);
		expect(send).toHaveBeenCalledWith(
			'POST',
			`https://api.github.com/repos/${REPO}/actions/workflows/deploy.yml/dispatches`,
			'k',
			{
				ref: 'main',
				inputs: {
					environment: 'production',
					action: 'restart',
					server: 'app-1',
					container: 'worker-1',
					request: REQUEST,
				},
			},
			{ 'x-github-api-version': '2022-11-28' },
		);
	});

	it('says why GitHub would not start it', async () => {
		const refusing = (status: number, body: unknown = {}) => {
			const g = github({});
			g.send.mockResolvedValueOnce(answer(status, body));
			return startServerRestart(REPO, 'staging', 'k', 'staging', 'web-1', 'storefront-1', REQUEST, g.http);
		};
		await expect(refusing(404)).rejects.toThrow(/deploy\.yml is not on staging and the default branch yet/);
		await expect(refusing(422, { message: 'Unexpected inputs provided: ["server"]' })).rejects.toThrow(
			/does not restart a container yet: its restart action reaches staging with its pull request/,
		);
		await expect(refusing(422, { message: "Value 'restart' is not valid" })).rejects.toThrow(
			/does not restart a container yet/,
		);
		await expect(refusing(422, { message: 'No ref found' })).rejects.toThrow(/rules may not allow that branch/);
		await expect(refusing(422, null)).rejects.toThrow(/rules may not allow that branch/);
		await expect(refusing(401)).rejects.toThrow(/refused the key \(401\)/);
		await expect(refusing(403)).rejects.toThrow(/may not start the restart \(403\)/);
		await expect(refusing(500)).rejects.toThrow(/answered 500 when asked to start the restart/);
	});

	it('R1 #2: follows only the run that carries its request id, never an earlier restart of the same container', async () => {
		// The earlier restart of the same container finished a moment ago; GitHub has not listed the new one yet.
		const earlier = github(runs([run(1, 'completed', title('ffffffffffff'))]));
		expect(await serverRestartRun(REPO, 'production', 'k', Q, earlier.http)).toBeNull();
		// Another part, or a deploy: not this one either.
		const others = github(
			runs([run(2, 'completed', title(REQUEST, 'api-1')), run(3, 'completed', 'Deploy production · main')]),
		);
		expect(await serverRestartRun(REPO, 'production', 'k', Q, others.http)).toBeNull();
		const listed = github({
			...runs([run(1, 'completed', title('ffffffffffff')), run(7, 'waiting', title())]),
			'/actions/runs/7/jobs': { status: 200, body: { jobs: [job(70, 'Restart on production', 'waiting', 'x')] } },
			'/actions/runs/7/pending_deployments': { status: 200, body: [{ environment: { id: 41 } }] },
		});
		expect(await serverRestartRun(REPO, 'production', 'k', Q, listed.http)).toMatchObject({
			id: 7,
			status: 'waiting',
			waiting: [41],
			job: { name: 'Restart on production', steps: [{ name: 'Restart the container on the server' }] },
			failure: null,
		});
	});

	it('reads a failed run’s own words, and none when it has no job or log', async () => {
		const failed = github(
			{
				...runs([run(8, 'completed', title(), { conclusion: 'failure' })]),
				'/actions/runs/8/jobs': { status: 200, body: { jobs: [job(80, 'Other job'), job(81)] } },
			},
			{ '81': '2026-12-07T10:00:30Z FAILED: worker-1 did not come back ready. Read its log over SSH.\n' },
		);
		expect(await serverRestartRun(REPO, 'production', 'k', Q, failed.http)).toMatchObject({
			id: 8,
			conclusion: 'failure',
			failure: 'worker-1 did not come back ready. Read its log over SSH.',
		});
		const early = github({
			...runs([run(9, 'completed', title(), { conclusion: 'cancelled' })]),
			'/actions/runs/9/jobs': { status: 200, body: {} },
		});
		expect(await serverRestartRun(REPO, 'production', 'k', Q, early.http)).toMatchObject({
			job: null,
			failure: null,
		});
		const unread = github({
			...runs([run(10, 'completed', title(), { conclusion: 'failure' })]),
			'/actions/runs/10/jobs': { status: 200, body: { jobs: [job(100)] } },
		});
		expect(await serverRestartRun(REPO, 'production', 'k', Q, unread.http)).toMatchObject({ failure: null });
		const done = github({
			...runs([run(11, 'completed', title())]),
			'/actions/runs/11/jobs': {
				status: 200,
				body: { jobs: [job(110, 'Restart on production', 'completed', 'success')] },
			},
		});
		expect(await serverRestartRun(REPO, 'production', 'k', Q, done.http)).toMatchObject({
			conclusion: 'success',
			failure: null,
		});
		expect(done.log).not.toHaveBeenCalled();
		expect(await serverRestartRun(REPO, 'production', 'k', Q, github({}).http)).toBeNull();
		await expect(
			serverRestartRun(
				REPO,
				'production',
				'k',
				Q,
				github({ '/actions/workflows/deploy.yml/runs': { status: 403 } }).http,
			),
		).rejects.toThrow(/may not list deploy runs \(403\)/);
	});

	it('R1 #9: approves only deploy.yml’s dispatched restart of the server, part and request the check showed', async () => {
		const at = (body: unknown, pending: unknown = [{ environment: { id: 41 } }]) =>
			github({
				'/actions/runs/7': { status: 200, body },
				'/actions/runs/7/pending_deployments': { status: 200, body: pending },
			}).http;
		const waiting = run(7, 'waiting', title());
		expect(await restartWaitingOn(REPO, 'production', 'k', 7, Q, at(waiting))).toEqual([41]);
		const refusedAs = /Run 7 is not the restart of worker-1 on app-1 in production that you were shown/;
		// Another workflow, a push or pull request's run with a made-up title, another restart: refused.
		await expect(
			restartWaitingOn(REPO, 'production', 'k', 7, Q, at({ ...waiting, path: '.github/workflows/ci.yml' })),
		).rejects.toThrow(refusedAs);
		await expect(
			restartWaitingOn(REPO, 'production', 'k', 7, Q, at({ ...waiting, event: 'push' })),
		).rejects.toThrow(refusedAs);
		await expect(
			restartWaitingOn(REPO, 'production', 'k', 7, Q, at({ ...waiting, display_title: title('ffffffffffff') })),
		).rejects.toThrow(refusedAs);
		await expect(
			restartWaitingOn(
				REPO,
				'production',
				'k',
				7,
				Q,
				at({ ...waiting, display_title: 'Deploy production · main' }),
			),
		).rejects.toThrow(refusedAs);
		await expect(
			restartWaitingOn(REPO, 'production', 'k', 7, Q, at({ ...waiting, status: 'completed' })),
		).rejects.toThrow(/not waiting for an approval any more/);
		await expect(restartWaitingOn(REPO, 'production', 'k', 7, Q, at(waiting, {}))).rejects.toThrow(
			/not waiting for an approval any more/,
		);
		await expect(restartWaitingOn(REPO, 'production', 'k', 7, Q, github({}).http)).rejects.toThrow(
			/answered 404 when asked to read the restart/,
		);
	});

	it('uses GitHub itself when given no stand-in', async () => {
		const fetch = vi.fn(async () => ({
			ok: false,
			status: 418,
			headers: new Headers(),
			json: async () => ({}),
			text: async () => '',
		}));
		vi.stubGlobal('fetch', fetch);
		await expect(startServerRestart(REPO, 'staging', 'k', 'staging', 'web-1', 'edge', REQUEST)).rejects.toThrow(
			/answered 418/,
		);
		await expect(serverRestartRun(REPO, 'staging', 'k', { ...Q, server: 'web-1', part: 'edge' })).rejects.toThrow(
			/answered 418/,
		);
		await expect(restartWaitingOn(REPO, 'staging', 'k', 1, Q)).rejects.toThrow(/answered 418/);
		vi.unstubAllGlobals();
		expect(live.log).toBeTypeOf('function');
	});
});
