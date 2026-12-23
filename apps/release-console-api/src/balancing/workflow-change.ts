import { randomBytes } from 'node:crypto';

import { SERVER_TARGETS, type ServerRestartView } from '@saha-textile/release-console-contracts';

import { NotReady, serverEnvironment } from '../projects/server-deploy.controller.js';
import { HelperError } from '../runner/runner-client.js';
import { reviewServerDeploy } from '../vendors/github-deploys.js';
import { type GithubHttp, live } from '../vendors/github-deploys.js';
import { type WorkflowAction, startWorkflow, workflowRun, workflowWaitingOn } from '../vendors/github-actions-runs.js';
import { VendorError } from '../vendors/http.js';

import type { LockService } from '../lock/lock.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { ConsoleStore } from '../store/console-store.js';

/** An environment on a server, its repository and its GitHub key (serverEnvironment). */
export type ServerEnvironment = Awaited<ReturnType<typeof serverEnvironment>>;

/** One change started as a workflow: its kind for the audit trail, its words, its inputs, its run's title. */
export interface ChangeAsk {
	/** The audit trail's action prefix (`traffic-out`, `rotation-in`, `server-scale`). */
	audit: string;
	/** What it does, for the device check's and GitHub's errors: `take saha-textile-api-2 out of traffic`. */
	what: string;
	/** The audit line after `<repository> · <environment> · `, without the request id. */
	words: string;
	workflow: string;
	job: string;
	/** The run's title start for a request id. */
	title: (request: string) => string;
	/** The workflow's inputs, without `request`. */
	inputs: Record<string, string>;
}

/**
 * Starting, following and approving a change that runs as a GitHub workflow (droplet brief Part 6: like Restart): after
 * the device check it starts the workflow with its own request id on the environment's branch, then finds that very
 * run; an approval names the run the device check showed. Every start and approval is in the audit trail, which
 * Run › Load balancing's Changes and Scaling › Activity read back.
 */
export class WorkflowChanges {
	http: GithubHttp = live;

	constructor(
		private readonly projects: ProjectsService,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
	) {}

	/** The environment on a server, or a 409 saying why it has none. */
	async ready(p: string, r: string, env: string): Promise<ServerEnvironment> {
		try {
			return await serverEnvironment(this.projects, p, r, env);
		} catch (err) {
			if (err instanceof NotReady) throw new HelperError(err.message, 409);
			throw err;
		}
	}

	/** GitHub's refusals as the console's own answers. */
	async vendor<T>(call: () => Promise<T>): Promise<T> {
		try {
			return await call();
		} catch (err) {
			if (err instanceof VendorError)
				throw new HelperError(err.message, err.status >= 400 && err.status < 600 ? err.status : 502);
			throw err;
		}
	}

	async start(
		session: string | undefined,
		c: ServerEnvironment,
		pin: string,
		ask: ChangeAsk,
	): Promise<{ request: string }> {
		this.lock.confirm(session, pin, `${ask.what} in ${c.env.name}`);
		const request = randomBytes(6).toString('hex');
		const branch = c.env.branch || SERVER_TARGETS[c.target].branch;
		await this.vendor(() =>
			startWorkflow(
				c.repo.sourceCode.repository,
				c.key,
				branch,
				{ workflow: ask.workflow, what: ask.what },
				{ ...ask.inputs, request },
				this.http,
			),
		);
		this.store.audit(
			c.project.id,
			`${ask.audit}-started`,
			`${c.repo.name} · ${c.env.label} · ${ask.words} · request ${request}`,
		);
		return { request };
	}

	async follow(c: ServerEnvironment, ask: ChangeAsk, request: string): Promise<ServerRestartView> {
		return {
			run: await this.vendor(() =>
				workflowRun(c.repo.sourceCode.repository, c.key, this.action(ask, request), this.http),
			),
		};
	}

	async review(
		session: string | undefined,
		c: ServerEnvironment,
		pin: string,
		ask: ChangeAsk,
		q: { runId: number; approve: boolean; request: string },
	): Promise<{ ok: true }> {
		this.lock.confirm(
			session,
			pin,
			`${q.approve ? 'approve' : 'reject'} the change to ${ask.what} in ${c.env.name}`,
		);
		const repository = c.repo.sourceCode.repository;
		const waiting = await this.vendor(() =>
			workflowWaitingOn(repository, c.key, q.runId, this.action(ask, q.request), this.http),
		);
		await this.vendor(() => reviewServerDeploy(repository, q.runId, waiting, q.approve, c.key, this.http));
		this.store.audit(
			c.project.id,
			`${ask.audit}-${q.approve ? 'approved' : 'rejected'}`,
			`${c.repo.name} · ${c.env.label} · ${ask.words} · run ${q.runId} · request ${q.request}`,
		);
		return { ok: true };
	}

	private action(ask: ChangeAsk, request: string): WorkflowAction {
		return { workflow: ask.workflow, job: ask.job, title: ask.title(request), what: ask.what };
	}
}
