import { type ServerRestartRun, restartFailureOf } from '@saha-textile/release-console-contracts';

import { type GithubHttp, live, toJob } from './github-deploys.js';
import { VendorError, arr, num, rec, str } from './http.js';

/**
 * A change the console starts as a GitHub workflow of its own and follows by its request id in the run's name: a scale
 * (scale.yml), a copy out of traffic or back (traffic.yml), a server out of Cloudflare's rotation or back
 * (rotation.yml). Each job waits for its environment's reviewer, so production waits for the owner, who approves it in
 * the console with the device check (reviewServerDeploy), as a restart (github-restarts.ts, written the same way).
 */
const API = 'https://api.github.com';
const GH = { 'x-github-api-version': '2022-11-28' };

/** One kind of workflow change: its file, its job's name, a run's title start, and the words its errors use. */
export interface WorkflowAction {
	/** The workflow's file name (`scale.yml`). */
	workflow: string;
	/** The job's name starts with this (`Scale on`). */
	job: string;
	/** The start of the run's name for this very change, with its request id. */
	title: string;
	/** What it does, in an error's words: `scale the shop`. */
	what: string;
}

const refused = (what: string, status: number) =>
	status === 401
		? new VendorError('GitHub refused the key (401). Check it on the Connections screen.', 401)
		: status === 403
			? new VendorError(
					`The GitHub key may not ${what} (403). It needs Actions, Environments and Deployments.`,
					403,
				)
			: new VendorError(`GitHub answered ${status} when asked to ${what}.`, status);

/** Starts the workflow on the environment's branch with its inputs (each a string, as GitHub takes them). */
export async function startWorkflow(
	repository: string,
	key: string,
	branch: string,
	a: Pick<WorkflowAction, 'workflow' | 'what'>,
	inputs: Record<string, string>,
	http: GithubHttp = live,
): Promise<void> {
	const answer = await http.send(
		'POST',
		`${API}/repos/${repository}/actions/workflows/${a.workflow}/dispatches`,
		key,
		{ ref: branch, inputs },
		GH,
	);
	if (answer.status === 204) return;
	if (answer.status === 404)
		throw new VendorError(
			`${a.workflow} is not on ${branch} and the default branch yet; merge it there first.`,
			409,
		);
	if (answer.status === 422)
		throw new VendorError(
			/unexpected inputs/i.test(str(rec(answer.body)['message']))
				? `${a.workflow} on ${branch} does not take this change yet: its new inputs reach ${branch} with their pull request.`
				: `GitHub would not start ${a.workflow} on ${branch}: the environment's rules may not allow that branch.`,
			409,
		);
	throw refused(a.what, answer.status);
}

/**
 * The run of this very change, found by its title (with its request id) among the workflow's newest runs: its state,
 * the environments it waits on, its job, and the server's own words when it failed. Null until GitHub lists it.
 */
export async function workflowRun(
	repository: string,
	key: string,
	a: WorkflowAction,
	http: GithubHttp = live,
): Promise<ServerRestartRun | null> {
	const base = `${API}/repos/${repository}`;
	const list = await http.get(`${base}/actions/workflows/${a.workflow}/runs?per_page=30`, key, GH);
	if (list.status === 404) return null;
	if (list.status >= 400) throw refused(`list the ${a.workflow} runs`, list.status);
	const found = arr(rec(list.body)['workflow_runs'])
		.map(rec)
		.find((r) => str(r['display_title']).startsWith(a.title));
	if (!found) return null;
	const id = num(found['id']);
	const status = str(found['status']);
	const conclusion = typeof found['conclusion'] === 'string' ? found['conclusion'] : null;
	const raw = arr(rec((await http.get(`${base}/actions/runs/${id}/jobs?per_page=30`, key, GH)).body)['jobs'])
		.map(rec)
		.find((j) => str(j['name']).startsWith(a.job));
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
 * The environments the change the device check showed waits on, for its approval: the run must come from this
 * workflow, started by hand or by the console (workflow_dispatch), and carry this change's title with its request id.
 * Refuses any other run, and one that waits for nothing any more.
 */
export async function workflowWaitingOn(
	repository: string,
	key: string,
	runId: number,
	a: WorkflowAction,
	http: GithubHttp = live,
): Promise<number[]> {
	const base = `${API}/repos/${repository}/actions/runs/${runId}`;
	const answer = await http.get(base, key, GH);
	if (answer.status >= 400) throw refused(`read the run to ${a.what}`, answer.status);
	const run = rec(answer.body);
	const ours =
		str(run['path']) === `.github/workflows/${a.workflow}` &&
		str(run['event']) === 'workflow_dispatch' &&
		str(run['display_title']).startsWith(a.title);
	if (!ours) throw new VendorError(`Run ${runId} is not the change to ${a.what} that you were shown.`, 409);
	const pending =
		str(run['status']) === 'waiting' ? arr((await http.get(`${base}/pending_deployments`, key, GH)).body) : [];
	const ids = pending.map((p) => num(rec(rec(p)['environment'])['id']));
	if (!ids.length) throw new VendorError(`That change to ${a.what} is not waiting for an approval any more.`, 409);
	return ids;
}
