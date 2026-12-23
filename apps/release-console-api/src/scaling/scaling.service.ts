import { Inject, Injectable } from '@nestjs/common';
import {
	SCALE_JOB,
	SCALE_WORKFLOW,
	SCALING_ACTIVITY_DAYS,
	type ScaleQuery,
	type ScaledPart,
	type ScalingActivityRow,
	type ScalingActivityView,
	type ScalingView,
	type ServerRestartView,
	type StartScale,
	type VendorAnswer,
	scaleRunTitle,
} from '@saha-textile/release-console-contracts';

import { ScalingActivity } from './scaling-activity.js';
import { type ChangeAsk, type ServerEnvironment, WorkflowChanges } from '../balancing/workflow-change.js';
import { LayoutsService, NotReady } from '../layouts/layouts.service.js';
import { LockService } from '../lock/lock.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { HelperError } from '../runner/runner-client.js';
import { ConsoleStore } from '../store/console-store.js';
import { type GithubHttp, live } from '../vendors/github-deploys.js';
import { VendorError, arr, num, rec, str } from '../vendors/http.js';

const API = 'https://api.github.com';
const GH = { 'x-github-api-version': '2022-11-28' };
const DAY_MS = 86_400_000;
/** `Scale production · shop → 3 · request 0123456789ab · main`, or without the request when started on GitHub. */
const RUN_TITLE = /^Scale (\S+) · ([a-z]+) → (\d)(?: · request ([0-9a-f]{12}))? · /;

/**
 * Scaling by hand and Run › Servers › Scaling (droplet brief pictures 2–5): a scale starts the GitHub Scale workflow
 * after the device check, followed and approved like a restart; Settings reads the layout file it saves through Save
 * layout's pull request; Activity joins the scalers' own lines with the Scale workflow's runs.
 */
@Injectable()
export class ScalingService {
	readonly changes: WorkflowChanges;
	http: GithubHttp = live;
	now: () => number = Date.now;

	constructor(
		projects: ProjectsService,
		@Inject(LayoutsService) private readonly layouts: Pick<LayoutsService, 'reading'>,
		lock: LockService,
		store: ConsoleStore,
		@Inject(ScalingActivity) private readonly activityLines: Pick<ScalingActivity, 'rows'>,
	) {
		this.changes = new WorkflowChanges(projects, lock, store);
	}

	/** Settings: the environment's layout file (or its one server) and where it is kept. */
	async view(p: string, r: string, env: string): Promise<VendorAnswer<ScalingView>> {
		try {
			const reading = await this.layouts.reading(p, r, env);
			const c = reading.context;
			return {
				state: 'ok',
				readAt: new Date(this.now()).toISOString(),
				data: {
					environment: c.envName,
					source: reading.source,
					branch: c.branch,
					file: `docker/production/layouts/${c.target}.yaml`,
					layout: reading.layout,
					problems: reading.problems,
				},
			};
		} catch (err) {
			if (err instanceof NotReady) return { state: 'not-connected', message: err.message };
			if (err instanceof VendorError || err instanceof HelperError)
				return { state: 'error', message: err.message };
			throw err;
		}
	}

	async startScale(session: string | undefined, p: string, r: string, env: string, body: StartScale) {
		const c = await this.changes.ready(p, r, env);
		return this.changes.start(session, c, body.pin, scaleAsk(c, body));
	}

	async scale(p: string, r: string, env: string, q: ScaleQuery): Promise<ServerRestartView> {
		const c = await this.changes.ready(p, r, env);
		return this.changes.follow(c, scaleAsk(c, { ...q, why: '' }), q.request);
	}

	async reviewScale(
		session: string | undefined,
		p: string,
		r: string,
		env: string,
		q: ScaleQuery & { pin: string; runId: number; approve: boolean },
	) {
		const c = await this.changes.ready(p, r, env);
		return this.changes.review(session, c, q.pin, scaleAsk(c, { ...q, why: '' }), q);
	}

	/**
	 * Activity, newest first, 90 days: the scalers' decisions and alerts (kept as the agents send them) and the Scale
	 * workflow's runs for this environment, whoever started them. GitHub not answering leaves the scalers' lines.
	 */
	async activity(p: string, r: string, env: string): Promise<ScalingActivityView> {
		const c = await this.changes.ready(p, r, env);
		const since = this.now() - SCALING_ACTIVITY_DAYS * DAY_MS;
		const runs = await this.runs(c).catch(() => []);
		const rows = [...this.activityLines.rows(env), ...runs]
			.filter((row) => Date.parse(row.at) >= since)
			.sort((a, b) => b.at.localeCompare(a.at));
		return { rows: rows.slice(0, 2000) };
	}

	/** The Scale workflow's newest runs for this environment, as Activity lines. */
	private async runs(c: ServerEnvironment): Promise<ScalingActivityRow[]> {
		const list = await this.http.get(
			`${API}/repos/${c.repo.sourceCode.repository}/actions/workflows/${SCALE_WORKFLOW}/runs?per_page=50`,
			c.key,
			GH,
		);
		if (list.status >= 400) return [];
		return arr(rec(list.body)['workflow_runs']).flatMap((raw) => {
			const run = rec(raw);
			const m = RUN_TITLE.exec(str(run['display_title']));
			if (!m || m[1] !== c.target) return [];
			const status = str(run['status']);
			const conclusion = str(run['conclusion']);
			const result: ScalingActivityRow['result'] =
				status === 'waiting'
					? { text: 'waiting for your approval', tone: 'c' }
					: status !== 'completed'
						? { text: 'running', tone: 'c' }
						: conclusion === 'success'
							? { text: 'done', tone: 'g' }
							: { text: conclusion === 'cancelled' ? 'cancelled' : 'refused or failed', tone: 'r' };
			const actor = str(rec(run['actor'])['login']) || 'someone';
			return [
				{
					at: str(run['created_at']),
					kind: 'change',
					part: m[2] as string,
					change: `→ ${m[3]}`,
					why: 'see the run on GitHub',
					by: m[4]
						? `${actor} · console · request ${m[4]}`
						: `${actor} · GitHub › Scale #${num(run['run_number'])}`,
					result,
					url: str(run['html_url']) || null,
				},
			];
		});
	}
}

/** A scale: scale.yml with the part, the copies and why (the server is the one the layout puts the part on). */
export function scaleAsk(
	c: Pick<ServerEnvironment, 'target'>,
	q: { server: string; part: ScaledPart; copies: number; why: string },
): ChangeAsk {
	return {
		audit: 'server-scale',
		what: `scale ${q.part} on ${q.server} to ${q.copies}`,
		words: `${q.part} on ${q.server} scaled to ${q.copies} by you · PIN${q.why ? ` · “${q.why}”` : ''}`,
		workflow: SCALE_WORKFLOW,
		job: SCALE_JOB,
		title: (request) => scaleRunTitle(c.target, q.part, q.copies, request),
		inputs: { environment: c.target, part: q.part, copies: String(q.copies), reason: q.why },
	};
}
