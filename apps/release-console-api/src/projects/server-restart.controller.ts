import { randomBytes } from 'node:crypto';

import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import {
	SERVER_TARGETS,
	type ServerRestartStarted,
	type ServerRestartView,
	reviewServerRestartSchema,
	serverRestartQuerySchema,
	startServerRestartSchema,
} from '@saha-textile/release-console-contracts';

import { ProjectsService } from './projects.service.js';
import { NotReady, serverEnvironment } from './server-deploy.controller.js';
import { parseBody } from '../common/parse.js';
import { CloudChange } from '../lock/cloud-routes.js';
import { LockService } from '../lock/lock.service.js';
import { sessionOf } from '../lock/session.guard.js';
import { HelperError } from '../runner/runner-client.js';
import { ConsoleStore } from '../store/console-store.js';
import { reviewServerDeploy } from '../vendors/github-deploys.js';
import { restartWaitingOn, serverRestartRun, startServerRestart } from '../vendors/github-restarts.js';
import { VendorError } from '../vendors/http.js';

type Req = Parameters<typeof sessionOf>[0];

/**
 * Restarting a container on a server (Servers Anywhere brief D2.4, D2.7, P4, P8, P10; owner, 7 Dec 2026, decision 1):
 * after the device check the console starts the Deploy workflow's `restart` action for one part on one server, on the
 * environment's own branch, and follows that run. Its job waits for the environment's reviewer like a deploy, so
 * production waits for the owner, who approves it here with the device check again. Every start and approval is in the
 * audit trail. On this computer's environment the Mac helper restarts the container instead (LocalController).
 */
@Controller('api/projects/:p/repos/:r/server-restart/:env')
export class ServerRestartController {
	constructor(
		private readonly projects: ProjectsService,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
	) {}

	/** The restart started at `since`, once GitHub lists it. */
	@Get()
	async view(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Query() query: unknown,
	): Promise<ServerRestartView> {
		const q = parseBody(serverRestartQuerySchema, query);
		const c = await this.ready(p, r, env);
		return { run: await this.vendor(() => serverRestartRun(c.repo.sourceCode.repository, c.target, c.key, q)) };
	}

	/** Starts the restart after the device check; the answer's request id finds its run (review R1 #2). */
	@Post()
	@HttpCode(202)
	// On the console's server it waits 5 s after showing what changes, and is pushed (round 7 Dec, A; msg 62).
	@CloudChange()
	async start(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<ServerRestartStarted> {
		const { pin, server, part } = parseBody(startServerRestartSchema, body);
		const c = await this.ready(p, r, env);
		this.lock.confirm(sessionOf(req), pin, `restart ${part} on ${server} in ${c.env.name}`);
		const request = randomBytes(6).toString('hex');
		const branch = c.env.branch || SERVER_TARGETS[c.target].branch;
		await this.vendor(() =>
			startServerRestart(c.repo.sourceCode.repository, c.target, c.key, branch, server, part, request),
		);
		this.store.audit(
			c.project.id,
			'server-restart-started',
			`${c.repo.name} · ${c.env.label} → GitHub environment ${c.target} · restart ${part} on ${server} · ${request}`,
		);
		return { request };
	}

	/** Approves or rejects a restart that waits on its GitHub environment, after the device check. */
	@Post('review')
	@HttpCode(200)
	// On the console's server it waits 5 s after showing what changes, and is pushed (round 7 Dec, A; msg 62).
	@CloudChange()
	async review(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<{ ok: true }> {
		const { pin, runId, approve, server, part, request } = parseBody(reviewServerRestartSchema, body);
		const c = await this.ready(p, r, env);
		this.lock.confirm(
			sessionOf(req),
			pin,
			`${approve ? 'approve' : 'reject'} the restart of ${part} on ${server} in ${c.env.name}`,
		);
		const repository = c.repo.sourceCode.repository;
		const waiting = await this.vendor(() =>
			restartWaitingOn(repository, c.target, c.key, runId, { server, part, request }),
		);
		await this.vendor(() => reviewServerDeploy(repository, runId, waiting, approve, c.key));
		this.store.audit(
			c.project.id,
			approve ? 'server-restart-approved' : 'server-restart-rejected',
			`${c.repo.name} · ${c.env.label} · ${part} on ${server} · run ${runId} · ${request}`,
		);
		return { ok: true };
	}

	private async ready(p: string, r: string, env: string) {
		try {
			return await serverEnvironment(this.projects, p, r, env);
		} catch (err) {
			if (err instanceof NotReady) throw new HelperError(err.message, 409);
			throw err;
		}
	}

	private async vendor<T>(call: () => Promise<T>): Promise<T> {
		try {
			return await call();
		} catch (err) {
			if (err instanceof VendorError)
				throw new HelperError(err.message, err.status >= 400 && err.status < 600 ? err.status : 502);
			throw err;
		}
	}
}
