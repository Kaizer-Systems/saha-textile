import {
	DEPLOY_WORKFLOW,
	RESTART_JOB,
	type ServerRestartRun,
	type ServerTarget,
	restartFailureOf,
	restartRunTitle,
} from '@saha-textile/release-console-contracts';

import { type GithubHttp, live, toJob } from './github-deploys.js';
import { VendorError, arr, num, rec, str } from './http.js';

/**
 * Restarting a container on a server (Servers Anywhere brief D2.4, P10; owner, 7 Dec 2026): the Deploy workflow's
 * `restart` action, started on the environment's own branch and followed by its run name, as Live deploy follows a
 * deploy. Its job waits for the environment's reviewer like a deploy; the console approves it with reviewServerDeploy.
 */
const API = 'https://api.github.com';
const GH = { 'x-github-api-version': '2022-11-28' };
/** The workflow file a restart run must come from (its run's `path`). */
const WORKFLOW_PATH = `.github/workflows/${DEPLOY_WORKFLOW}`;

const refused = (what: string, status: number) =>
	status === 401
		? new VendorError('GitHub refused the key (401). Check it on the Connections screen.', 401)
		: status === 403
			? new VendorError(
					`The GitHub key may not ${what} (403). It needs Actions, Environments and Deployments.`,
					403,
				)
			: new VendorError(`GitHub answered ${status} when asked to ${what}.`, status);

/** Starts deploy.yml's restart of one part on one server, on the environment's branch, with its own request id. */
export async function startServerRestart(
	repository: string,
	target: ServerTarget,
	key: string,
	branch: string,
	server: string,
	part: string,
	request: string,
	http: GithubHttp = live,
): Promise<void> {
	const a = await http.send(
		'POST',
		`${API}/repos/${repository}/actions/workflows/${DEPLOY_WORKFLOW}/dispatches`,
		key,
		{ ref: branch, inputs: { environment: target, action: 'restart', server, container: part, request } },
		GH,
	);
	if (a.status === 204) return;
	if (a.status === 404)
		throw new VendorError(`deploy.yml is not on ${branch} and the default branch yet; merge it there first.`, 409);
	if (a.status === 422)
		throw new VendorError(
			/unexpected inputs|restart/i.test(str(rec(a.body)['message']))
				? `deploy.yml on ${branch} does not restart a container yet: its restart action reaches ${branch} with its pull request.`
				: `GitHub would not start deploy.yml on ${branch}: the ${target} environment's rules may not allow that branch.`,
			409,
		);
	throw refused('start the restart', a.status);
}

/**
 * The restart the console started, found by its request id in the run name (never an earlier restart of the same
 * container, review R1 #2): its state,
 * the environments it waits on, its restart job, and the server's own words when it failed. Null until GitHub lists it.
 */
export async function serverRestartRun(
	repository: string,
	target: ServerTarget,
	key: string,
	q: { server: string; part: string; request: string },
	http: GithubHttp = live,
): Promise<ServerRestartRun | null> {
	const base = `${API}/repos/${repository}`;
	const a = await http.get(`${base}/actions/workflows/${DEPLOY_WORKFLOW}/runs?per_page=30`, key, GH);
	if (a.status === 404) return null;
	if (a.status >= 400) throw refused('list deploy runs', a.status);
	const title = restartRunTitle(target, q.part, q.server, q.request);
	const found = arr(rec(a.body)['workflow_runs'])
		.map(rec)
		.find((r) => str(r['display_title']).startsWith(title));
	if (!found) return null;
	const id = num(found['id']);
	const status = str(found['status']);
	const conclusion = typeof found['conclusion'] === 'string' ? found['conclusion'] : null;
	const raw = arr(rec((await http.get(`${base}/actions/runs/${id}/jobs?per_page=30`, key, GH)).body)['jobs'])
		.map(rec)
		.find((j) => str(j['name']).startsWith(RESTART_JOB));
	let waiting: number[] = [];
	if (status === 'waiting') {
		const pending = await http.get(`${base}/actions/runs/${id}/pending_deployments`, key, GH);
		waiting = arr(pending.body).map((p) => num(rec(rec(p)['environment'])['id']));
	}
	let failure: string | null = null;
	if (status === 'completed' && conclusion !== 'success' && raw) {
		const log = await http.log(`${base}/actions/jobs/${num(raw['id'])}/logs`, key);
		failure = log ? restartFailureOf(log) : null;
	}
	return {
		id,
		url: str(found['html_url']),
		status,
		conclusion,
		createdAt: str(found['created_at']),
		waiting,
		job: raw ? toJob(raw) : null,
		failure,
	};
}

/**
 * The environments the restart the device check showed waits on, for its approval (review R1 #9): the run must be
 * deploy.yml's, started by hand or by the console (workflow_dispatch), and carry this server, part and request id in
 * its name. Refuses any other run, and one that waits for nothing any more.
 */
export async function restartWaitingOn(
	repository: string,
	target: ServerTarget,
	key: string,
	runId: number,
	want: { server: string; part: string; request: string },
	http: GithubHttp = live,
): Promise<number[]> {
	const base = `${API}/repos/${repository}/actions/runs/${runId}`;
	const a = await http.get(base, key, GH);
	if (a.status >= 400) throw refused('read the restart', a.status);
	const run = rec(a.body);
	const ours =
		str(run['path']) === WORKFLOW_PATH &&
		str(run['event']) === 'workflow_dispatch' &&
		str(run['display_title']).startsWith(restartRunTitle(target, want.part, want.server, want.request));
	if (!ours)
		throw new VendorError(
			`Run ${runId} is not the restart of ${want.part} on ${want.server} in ${target} that you were shown.`,
			409,
		);
	const pending =
		str(run['status']) === 'waiting' ? arr((await http.get(`${base}/pending_deployments`, key, GH)).body) : [];
	const ids = pending.map((p) => num(rec(rec(p)['environment'])['id']));
	if (!ids.length) throw new VendorError('That restart is not waiting for an approval any more.', 409);
	return ids;
}
