import {
	DEPLOY_WORKFLOW,
	LAYOUT_MOVE_ACTIONS,
	LAYOUT_MOVE_STEPS,
	type LayoutDataPart,
	type LayoutMoveRun,
	type LayoutMoveStep,
	RELEASE_TAG,
	releaseTagTime,
} from '@saha-textile/release-console-contracts';

import { KeptAnswers } from '../kept-answers.js';
import { readMoveLog } from './move-log.js';
import { VendorError, arr, getJson, num, rec, sendJson, str } from '../vendors/http.js';

/**
 * Run › Layout's GitHub side (layouts brief, approved 7 Dec 2026): the layout file and the data parts' versions as
 * an environment's branch holds them, its live release (the newest `<environment>-…` tag deploy.yml pushes), and the
 * Deploy workflow's `plan_only` and move actions (brief A6, A7), started and followed with the repository's key.
 */
const API = 'https://api.github.com';
const GH = { 'x-github-api-version': '2022-11-28' };

/** The HTTP calls this file makes, so tests can stand in for GitHub. */
export interface LayoutHttp {
	get: typeof getJson;
	send: typeof sendJson;
	/** A job's log as text, or null while GitHub has none to give (a job that has not ended). */
	log: (url: string, key: string) => Promise<string | null>;
	/** POST with no answer body (cancel a run). */
	post: (url: string, key: string) => Promise<number>;
}
async function jobLog(url: string, key: string): Promise<string | null> {
	const res = await fetch(url, {
		headers: { authorization: `Bearer ${key}`, 'user-agent': 'release-console', ...GH },
		redirect: 'follow',
		signal: AbortSignal.timeout(20_000),
	}).catch(() => null);
	return res?.ok ? res.text() : null;
}
async function post(url: string, key: string): Promise<number> {
	const res = await fetch(url, {
		method: 'POST',
		headers: { authorization: `Bearer ${key}`, 'user-agent': 'release-console', ...GH },
		signal: AbortSignal.timeout(15_000),
	});
	return res.status;
}
export const live: LayoutHttp = { get: getJson, send: sendJson, log: jobLog, post };

const refused = (what: string, status: number) =>
	status === 401
		? new VendorError('GitHub refused the key (401). Check it on the Connections screen.', 401)
		: new VendorError(`GitHub answered ${status} when asked to ${what}.`, status);

/** A file's text at a branch, tag or commit; null when it is not there. */
export async function fileAt(
	repository: string,
	key: string,
	path: string,
	ref: string,
	http: LayoutHttp = live,
): Promise<string | null> {
	const a = await http.get(`${API}/repos/${repository}/contents/${path}?ref=${encodeURIComponent(ref)}`, key, GH);
	if (a.status === 404) return null;
	if (a.status >= 400) throw refused(`read ${path}`, a.status);
	return Buffer.from(str(rec(a.body)['content']), 'base64').toString('utf8');
}

/** When a file was last saved on a branch (its newest commit's time, ISO); null when GitHub gives none. */
export async function savedAt(
	repository: string,
	key: string,
	path: string,
	ref: string,
	http: LayoutHttp = live,
): Promise<string | null> {
	const a = await http.get(
		`${API}/repos/${repository}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(ref)}&per_page=1`,
		key,
		GH,
	);
	if (a.status >= 400) return null;
	return nul(rec(rec(rec(arr(a.body)[0])['commit'])['committer'])['date']);
}

/**
 * The newest live release of an environment: deploy.yml tags each healthy deploy `<environment>-<time>-<sha8>`, a plain
 * ref on the deployed commit. Only that environment's refs are asked for (`git/matching-refs/tags/<target>-`), so
 * another environment's many tags never push them off a page (review R7 M3: GitHub's tags list is one page of 100).
 */
export async function liveRelease(
	repository: string,
	target: string,
	key: string,
	http: LayoutHttp = live,
): Promise<{ release: string; at: string } | null> {
	const a = await http.get(`${API}/repos/${repository}/git/matching-refs/tags/${target}-`, key, GH);
	if (a.status >= 400) throw refused('list the release tags', a.status);
	const tags = arr(a.body)
		.map(rec)
		.filter((r) => str(rec(r['object'])['type']) === 'commit')
		.map((r) => str(r['ref']).replace(/^refs\/tags\//, ''))
		.filter((name) => RELEASE_TAG.exec(name)?.[1] === target)
		.sort()
		.reverse();
	const newest = tags[0];
	return newest ? { release: newest, at: releaseTagTime(newest) as string } : null;
}

/** The data parts' versions on a branch, from their parts files' `image:` (move-part.sh checks the same line). */
export async function partImages(
	repository: string,
	key: string,
	ref: string,
	http: LayoutHttp = live,
): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	await Promise.all(
		(['mongo', 'redis', 'search'] as const).map(async (part) => {
			const text = await fileAt(repository, key, `docker/production/parts/${part}.yaml`, ref, http);
			const image = /^ {4}image: (\S+)$/m.exec(text ?? '')?.[1];
			if (image) out[part] = image;
		}),
	);
	return out;
}

/** The run names deploy.yml gives its move actions (its `run-name`). */
const TITLES: Record<(typeof LAYOUT_MOVE_ACTIONS)[number], string> = {
	move: 'Move',
	'undo-move': 'Undo a move',
	'remove-old-copy': 'Remove an old copy',
};

/**
 * Logs and steps of runs that have ended never change: read once. The ten that each of five environments shows are kept,
 * beyond that the oldest are let go and read again when they are asked for.
 */
const LOGS = new KeptAnswers<{ log: string | null; job: Record<string, unknown> | null }>(50);

/** deploy.yml's step for each stage of a move (round-7 brief part C): "Move · Check" … "Move · Keep", then its put back. */
const STAGE_OF = new Map<string, LayoutMoveStep['key']>(LAYOUT_MOVE_STEPS.map((s) => [`Move · ${s.word}`, s.key]));
const PUT_BACK = 'Move · Put back';
const nul = (v: unknown): string | null => (typeof v === 'string' ? v : null);
/** A workflow step's state as a move's step: finished well, under way, failed or stopped, or not begun. */
function stateOf(step: Record<string, unknown>): LayoutMoveStep['state'] {
	const status = str(step['status']);
	if (status === 'in_progress') return 'now';
	if (status !== 'completed') return 'todo';
	const conclusion = str(step['conclusion']);
	return conclusion === 'success' ? 'done' : conclusion === 'skipped' ? 'todo' : 'failed';
}

/**
 * A move's steps live from its job's own steps (deploy.yml runs one step per stage), with the log's words once the
 * run has ended; a run from before the stages were steps is read from its log alone. The put back, once it ran.
 */
function stepsOf(
	job: Record<string, unknown> | null,
	read: ReturnType<typeof readMoveLog>,
): Pick<LayoutMoveRun, 'steps' | 'putBack'> {
	const live = arr(job?.['steps']).map(rec);
	const staged = new Map(
		live.flatMap((s) => (STAGE_OF.has(str(s['name'])) ? [[STAGE_OF.get(str(s['name'])), s]] : [])),
	);
	const back = live.find((s) => str(s['name']) === PUT_BACK);
	const backState = back ? stateOf(back) : 'todo';
	return {
		steps: staged.size
			? read.steps.map((s) => {
					const step = staged.get(s.key);
					return step
						? { ...s, state: stateOf(step), at: nul(step['started_at']) ?? s.at }
						: { ...s, state: 'todo' as const };
				})
			: read.steps,
		putBack: back && backState !== 'todo' ? { state: backState, at: nul(back['started_at']) } : null,
	};
}

/**
 * The Deploy workflow's move runs for one environment, newest first (at most ten), each with its seven steps read
 * from its log once GitHub gives it.
 */
export async function moveRuns(
	repository: string,
	target: string,
	key: string,
	http: LayoutHttp = live,
): Promise<LayoutMoveRun[]> {
	const base = `${API}/repos/${repository}`;
	const a = await http.get(`${base}/actions/workflows/${DEPLOY_WORKFLOW}/runs?per_page=50`, key, GH);
	if (a.status === 404) return [];
	if (a.status >= 400) throw refused('list deploy runs', a.status);
	const found: {
		run: Record<string, unknown>;
		action: (typeof LAYOUT_MOVE_ACTIONS)[number];
		part: LayoutDataPart;
	}[] = [];
	for (const run of arr(rec(a.body)['workflow_runs']).map(rec)) {
		const title = str(run['display_title']);
		for (const action of LAYOUT_MOVE_ACTIONS) {
			const m = new RegExp(`^${TITLES[action]} ${target} · (mongo|redis|search) · `).exec(title);
			if (m) found.push({ run, action, part: m[1] as LayoutDataPart });
		}
	}
	return Promise.all(
		found.slice(0, 10).map(async ({ run, action, part }) => {
			const id = num(run['id']);
			const status = str(run['status']);
			const conclusion = typeof run['conclusion'] === 'string' ? run['conclusion'] : null;
			const ended = status === 'completed';
			let kept = LOGS.get(String(id));
			if (!kept) {
				const jobs = arr(
					rec((await http.get(`${base}/actions/runs/${id}/jobs?per_page=100`, key, GH)).body)['jobs'],
				)
					.map(rec)
					.filter((j) => str(j['name']).startsWith('Deploy to '));
				const job = jobs[0] ?? null;
				kept = {
					log:
						job && str(job['status']) === 'completed'
							? await http.log(`${base}/actions/jobs/${num(job['id'])}/logs`, key)
							: null,
					job,
				};
				if (ended) LOGS.set(String(id), kept);
			}
			const read = readMoveLog(kept.log, !ended ? 'running' : conclusion === 'success' ? 'success' : 'failed');
			const { steps, putBack } = stepsOf(kept.job, read);
			return {
				id,
				url: str(run['html_url']),
				action,
				part,
				status,
				conclusion,
				createdAt: str(run['created_at']),
				waiting: status === 'waiting',
				from: read.from,
				to: read.to,
				steps,
				failure: read.failure,
				putBack,
			};
		}),
	);
}

/** Forgets the kept logs (tests). */
export function forgetLogs(): void {
	LOGS.forget();
}

/** Starts deploy.yml for one environment on a branch with these inputs (plan only, or a move action). */
export async function startDeploy(
	repository: string,
	target: string,
	key: string,
	branch: string,
	inputs: Record<string, string>,
	http: LayoutHttp = live,
): Promise<void> {
	const a = await http.send(
		'POST',
		`${API}/repos/${repository}/actions/workflows/${DEPLOY_WORKFLOW}/dispatches`,
		key,
		{ ref: branch, inputs: { environment: target, ...inputs } },
		GH,
	);
	if (a.status === 204) return;
	if (a.status === 404)
		throw new VendorError(`deploy.yml is not on ${branch} and the default branch yet; merge it there first.`, 409);
	if (a.status === 422) {
		const said = str(rec(a.body)['message']);
		throw new VendorError(
			/unexpected inputs/i.test(said)
				? `deploy.yml on ${branch} does not take ${Object.keys(inputs).join(' and ')} yet: the layouts' deploy side reaches ${branch} with its pull request.`
				: `GitHub would not start deploy.yml on ${branch}: the ${target} environment's rules may not allow that branch.`,
			409,
		);
	}
	throw refused('start the deploy', a.status);
}

/** Stops a run (Stop and put back, before the switch). */
export async function cancelRun(
	repository: string,
	key: string,
	runId: number,
	http: LayoutHttp = live,
): Promise<void> {
	const status = await http.post(`${API}/repos/${repository}/actions/runs/${runId}/cancel`, key);
	if (status !== 202) throw refused('stop the move', status);
}

/**
 * The layout file of deploy runs already read: a finished run's commit never changes. The fifty that each of five
 * environments lists are kept, beyond that the oldest are let go.
 */
const DEPLOYED = new KeptAnswers<{ file: string | null }>(250);

/**
 * The first deploy of a saved layout that finished on every server (layouts brief D3, the lead's follow-up g): a
 * Deploy run of this environment, started after the save, that succeeded at a commit whose layout file is the saved
 * text. Plan-only runs and moves have other names, so they never count. Null while there is none.
 */
export async function deployedWith(
	repository: string,
	target: string,
	key: string,
	since: string,
	text: string,
	http: LayoutHttp = live,
): Promise<{ id: number; url: string } | null> {
	const base = `${API}/repos/${repository}`;
	const a = await http.get(`${base}/actions/workflows/${DEPLOY_WORKFLOW}/runs?per_page=50`, key, GH);
	if (a.status >= 400) throw refused('list deploy runs', a.status);
	const runs = arr(rec(a.body)['workflow_runs'])
		.map(rec)
		.filter(
			(run) =>
				str(run['display_title']).startsWith(`Deploy ${target} · `) &&
				str(run['status']) === 'completed' &&
				run['conclusion'] === 'success' &&
				str(run['created_at']) >= since,
		)
		.reverse();
	for (const run of runs) {
		const id = num(run['id']);
		let read = DEPLOYED.get(String(id));
		if (!read) {
			const path = `docker/production/layouts/${target}.yaml`;
			read = { file: await fileAt(repository, key, path, str(run['head_sha']), http) };
			DEPLOYED.set(String(id), read);
		}
		if (read.file === text) return { id, url: str(run['html_url']) };
	}
	return null;
}

/** Forgets the deploy runs read (tests). */
export function forgetDeployed(): void {
	DEPLOYED.forget();
}
