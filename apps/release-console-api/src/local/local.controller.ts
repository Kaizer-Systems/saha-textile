import { Body, Controller, Get, HttpCode, Inject, Optional, Param, Post, Query, Req } from '@nestjs/common';
import {
	type AlertsView,
	type GithubCheck,
	type GithubTokenLoginResult,
	githubLoginSchema,
	githubTokenLoginSchema,
	type GithubStatus,
	type RequestsView,
	type Environment,
	type SaveSecretsResult,
	type SecretsPlace,
	type SecretsPlaces,
	type SecretsView,
	formatSecretsPlace,
	saveSecretsSchema,
	secretsQuerySchema,
	secretsSourceOf,
	type DockerSnapshot,
	type HelperStatus,
	type Job,
	type Logs,
	type ClientBuildsView,
	clientBuildsQuerySchema,
	type MacSnapshot,
	type NotFoundView,
	notFoundQuerySchema,
	type Series,
	sitemapCheckSchema,
	type ShopHealth,
	confirmPinSchema,
	localActionSchema,
	startLocalSchema,
	type ContainerLinks,
	type ContainerView,
	type Cores,
	type DockerDisk,
	containerViewSchema,
	restartContainerSchema,
	type Alert,
	snoozeAlertSchema,
	stackContainerSchema,
} from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import { LocalAlerts } from './local-alerts.js';
import { RequestLog } from './request-log.js';
import { StatsCollector } from './stats-collector.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { withClockNote } from '../agents/fleet-rules.js';
import { parseBody } from '../common/parse.js';
import { DevicesStore } from '../devices/devices-store.js';
import { LockService } from '../lock/lock.service.js';
import { sessionOf } from '../lock/session.guard.js';
import { ProjectsService } from '../projects/projects.service.js';
import { HelperError, RunnerClient } from '../runner/runner-client.js';
import { ConsoleStore } from '../store/console-store.js';

type Req = Parameters<typeof sessionOf>[0];

const historyQuery = z.object({
	source: z.string().regex(/^(mac|container:saha-textile[a-z0-9_.-]*)$/),
	names: z.string().regex(/^[a-z0-9_]+(,[a-z0-9_]+)*$/),
	minutes: z.coerce.number().int().min(1).max(10080).default(60),
});
const containerQuery = z.object({ name: stackContainerSchema });
/** An alert's number from the address; anything else is no alert. */
function alertId(raw: string): number {
	const n = Number(raw);
	if (!Number.isInteger(n) || n < 1) throw new HelperError('No such alert.', 404);
	return n;
}
const containersHistoryQuery = z.object({
	names: z.string().regex(/^[a-z0-9_]+(,[a-z0-9_]+){0,5}$/),
	minutes: z.coerce.number().int().min(1).max(10080).default(60),
	points: z.coerce.number().int().min(10).max(240).default(60),
});
const logsQuery = z.object({
	container: z.string().regex(/^saha-textile[a-z0-9_.-]*$/),
	tail: z.coerce.number().int().min(1).max(5000).default(300),
	since: z
		.string()
		.regex(/^(\d+[smh])?$/)
		.default(''),
});

/** This Mac as an environment: its figures, Docker's, logs, history, and jobs run by the Mac helper. */
@Controller('api/local')
export class LocalController {
	constructor(
		private readonly runner: RunnerClient,
		private readonly stats: StatsCollector,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
		private readonly alerts: LocalAlerts,
		private readonly requests: RequestLog,
		private readonly projects: ProjectsService,
		// The devices, to name where an alert was acknowledged (optional: the console runs without them in tests).
		@Optional() @Inject(DevicesStore) private readonly devices?: DevicesStore,
		// The servers' agents, to name the ones too old to report their clock (optional, as above).
		@Optional() @Inject(AgentRegistry) private readonly agents?: AgentRegistry,
	) {}

	/**
	 * The place an environment's Secrets tab reads, from that environment's own "reads secrets from"
	 * setting in its repository (never from what the browser sends); anything else is refused.
	 */
	private secretsPlace(
		projectId: string,
		repositoryId: string,
		environment: string,
	): { place: SecretsPlace; env: Environment } {
		const { repo } = this.projects.repository(projectId, repositoryId);
		const env = repo.environments.find((e) => e.name === environment);
		if (!env) throw new HelperError(`${repo.name} has no environment ${environment}.`, 404);
		const source = secretsSourceOf(repo, environment);
		if (source.kind !== 'infisical')
			throw new HelperError(
				`${repo.name} · ${env.label} does not name a place in Infisical Cloud. Set where it reads its secrets in Project settings › Repositories.`,
				409,
			);
		return { place: source.place, env };
	}

	/** Per service and route: requests per minute, p50/p95/p99, error rates and Apdex, from the edge's log. */
	@Get('requests')
	requestsView(@Query() query: Record<string, unknown>): RequestsView {
		const { minutes } = parseBody(
			z.object({ minutes: z.coerce.number().int().min(5).max(10080).default(60) }),
			query,
		);
		return this.requests.view(minutes);
	}

	/** Which client builds of the shop and admin called in the last hours (Client versions). */
	@Get('client-builds')
	clientBuilds(@Query() query: unknown): ClientBuildsView {
		return this.requests.clientBuilds(parseBody(clientBuildsQuerySchema, query).hours);
	}

	/** The shop's "page not found" answers of the last hours, by path and referrer host (Search engines). */
	@Get('not-found')
	notFound(@Query() query: unknown): NotFoundView {
		return this.requests.notFound(parseBody(notFoundQuerySchema, query).hours);
	}

	/**
	 * Starts the Mac helper's sitemap check for one environment's site (Search engines, brief
	 * 26gq3NbcbBESea6abRtsa3, screen 5): this computer's stack, or the environment's first domain on a
	 * server. Read only and one page at a time, so it needs no PIN; one check runs at a time.
	 */
	@Post('seo/sitemap-check')
	@HttpCode(202)
	async sitemapCheck(@Body() body: unknown): Promise<Job> {
		const { projectId, repositoryId, environment } = parseBody(sitemapCheckSchema, body);
		const { repo } = this.projects.repository(projectId, repositoryId);
		const env = repo.environments.find((e) => e.name === environment);
		if (!env) throw new HelperError(`${repo.name} has no environment ${environment}.`, 404);
		const domain = env.domains[0] ?? '';
		if (env.cloudId !== null && !/^[a-z0-9.-]+$/i.test(domain))
			throw new HelperError(`${repo.name} · ${env.label} has no domain to check.`, 409);
		const job = await this.runner.call<Job>(
			'POST',
			'/run/sitemap-check',
			env.cloudId === null ? { local: true } : { origin: `https://${domain}` },
		);
		this.store.audit(projectId, 'sitemap-check-started', `${repo.name} · ${env.label}`);
		return job;
	}

	/**
	 * Names in one environment's Infisical place, per folder, never values, read by the Mac helper with
	 * the owner's login; `fresh` reads again instead of the last minute's answer.
	 */
	@Get('secrets')
	secrets(@Query() query: unknown): Promise<SecretsView> {
		const { projectId, repositoryId, environment, fresh } = parseBody(secretsQuerySchema, query);
		const { place } = this.secretsPlace(projectId, repositoryId, environment);
		const q = new URLSearchParams({ project: place.project, environment: place.environment, folder: place.folder });
		if (fresh) q.set('fresh', '1');
		return this.runner.call<SecretsView>('GET', `/secrets?${q.toString()}`, undefined, 190_000);
	}

	/** The name list's places and the repository it belongs to, for filling in places in one click. */
	@Get('secrets/places')
	secretsPlaces(): Promise<SecretsPlaces> {
		return this.runner.call<SecretsPlaces>('GET', '/secrets/places');
	}

	/** Whether the GitHub CLI on this Mac is installed and signed in, and as whom. */
	@Get('github/status')
	githubStatus(): Promise<GithubStatus> {
		return this.runner.call<GithubStatus>('GET', '/github/status');
	}

	/**
	 * Connect's first step: whether the GitHub CLI where the console runs is signed in, whether that
	 * sign-in still answers, and whether it can open this repository. No terminal opens when it can.
	 */
	@Get('github/check')
	githubCheck(@Query() query: unknown): Promise<GithubCheck> {
		const { repository } = parseBody(
			z.object({ repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'owner/name') }),
			query,
		);
		return this.runner.call<GithubCheck>('GET', `/github/check?repository=${encodeURIComponent(repository)}`);
	}

	/**
	 * Starts the GitHub CLI's browser sign-in where the console runs (Connect, when the check fails).
	 * No PIN: the owner approves the sign-in on github.com itself, and the job is the helper's fixed script.
	 */
	@Post('github/login')
	@HttpCode(202)
	async githubLogin(@Body() body: unknown): Promise<Job> {
		const { repository, mode } = parseBody(githubLoginSchema, body ?? {});
		const job = await this.runner.call<Job>('POST', '/run/github-login', { repository, mode });
		this.store.audit(null, 'github-sign-in-started', job.label);
		return job;
	}

	/**
	 * Connect's second way in: a pasted token, passed through to gh on the console's machine on
	 * standard input. Neither the API nor the helper keeps it; the activity log records the account.
	 */
	@Post('github/login-token')
	@HttpCode(200)
	async githubTokenLogin(@Body() body: unknown): Promise<GithubTokenLoginResult> {
		const { token } = parseBody(githubTokenLoginSchema, body);
		const answer = await this.runner.call<GithubTokenLoginResult>('POST', '/github/login-token', { token }, 45_000);
		this.store.audit(
			null,
			answer.ok ? 'github-token-sign-in' : 'github-token-refused',
			answer.account ?? 'no account',
		);
		return answer;
	}

	/** Answers the Connect terminal's yes/no question (an update), only for a GitHub Connect job. */
	@Post('github/login/:id/answer')
	@HttpCode(200)
	async answerGithubLogin(@Param('id') id: string, @Body() body: unknown): Promise<Job> {
		if (!/^[a-z0-9-]+$/.test(id)) throw new HelperError('No such job.', 404);
		const { answer } = parseBody(z.object({ answer: z.enum(['yes', 'no']) }), body);
		const job = await this.runner.call<Job>('GET', `/jobs/${id}?after=0`);
		if (job.kind !== 'github') throw new HelperError('Only the GitHub Connect job takes answers.', 403);
		return this.runner.call<Job>('POST', `/jobs/${id}/answer`, { answer });
	}

	/** Stops a GitHub sign-in that is still waiting (the popup closed before it finished). */
	@Post('github/login/:id/stop')
	@HttpCode(200)
	async stopGithubLogin(@Param('id') id: string): Promise<Job> {
		if (!/^[a-z0-9-]+$/.test(id)) throw new HelperError('No such job.', 404);
		const job = await this.runner.call<Job>('GET', `/jobs/${id}?after=0`);
		if (job.kind !== 'github') throw new HelperError('Only a GitHub sign-in can be stopped here.', 403);
		return this.runner.call<Job>('POST', `/jobs/${id}/stop`);
	}

	/** Local alert rules, what fires now and what ended in the last 7 days. */
	@Get('alerts')
	alertsView(): AlertsView {
		return withClockNote(this.alerts.view(), this.agents?.frames() ?? []);
	}

	/**
	 * D2.6 Acknowledge: quick, no PIN (it changes only the console's own list), and recorded, with the device it was
	 * acknowledged on and that device's own check (the timeline's "acknowledged on iPhone · Face ID").
	 */
	@Post('alerts/:id/acknowledge')
	@HttpCode(200)
	acknowledge(@Param('id') id: string, @Req() req: Parameters<typeof sessionOf>[0]): Alert {
		const on = this.lock.deviceOf(sessionOf(req));
		const device = on === null ? null : (this.devices?.get(on) ?? null);
		const now = Date.now();
		return this.store.step(() => {
			// No device check runs for Acknowledge (D2.6: quick), so none is named: "acknowledged on iPhone".
			const a = this.alerts.acknowledge(
				alertId(id),
				now,
				device ? { device: { id: device.id, name: device.name }, method: null } : null,
			);
			// Recorded only when this press acknowledged it.
			if (a.acknowledgedAt === new Date(now).toISOString())
				this.store.audit(null, 'alert-acknowledged', `${a.id} · ${a.title}`);
			return a;
		});
	}

	/** D2.6 Snooze 1 h: the alert stays out of Attention and the badges until then; recorded. */
	@Post('alerts/:id/snooze')
	@HttpCode(200)
	snooze(@Param('id') id: string, @Body() body: unknown): Alert {
		const { minutes } = parseBody(snoozeAlertSchema, body ?? {});
		const now = Date.now();
		return this.store.step(() => {
			const a = this.alerts.snooze(alertId(id), minutes, now);
			// Recorded only when it snoozed it (an ended alert cannot be).
			if (a.snoozedUntil === new Date(now + minutes * 60_000).toISOString())
				this.store.audit(null, 'alert-snoozed', `${a.id} · ${a.title} · ${minutes} min`);
			return a;
		});
	}

	@Get('helper')
	async helper(): Promise<HelperStatus> {
		try {
			const h = await this.runner.call<{ root: string }>('GET', '/health', undefined, 5000);
			const devServers = await this.runner.call<Record<string, boolean>>(
				'GET',
				'/dev-servers',
				undefined,
				10_000,
			);
			return { reachable: true, root: h.root, message: 'The Mac helper is answering.', devServers };
		} catch (err) {
			return { reachable: false, root: null, message: (err as Error).message, devServers: null };
		}
	}

	@Get('mac')
	mac(): Promise<MacSnapshot> {
		const l = this.stats.latest;
		return l.mac && Date.now() - l.at < 15_000 ? Promise.resolve(l.mac) : this.runner.call('GET', '/mac');
	}

	@Get('docker')
	docker(): Promise<DockerSnapshot> {
		const l = this.stats.latest;
		return l.docker && Date.now() - l.at < 15_000 ? Promise.resolve(l.docker) : this.runner.call('GET', '/docker');
	}

	@Get('shop-health')
	shopHealth(): Promise<ShopHealth> {
		return this.runner.call('GET', '/shop-health');
	}

	@Get('logs')
	logs(@Query() query: unknown): Promise<Logs> {
		const q = parseBody(logsQuery, query);
		return this.runner.call(
			'GET',
			`/logs?container=${encodeURIComponent(q.container)}&tail=${q.tail}&since=${q.since}`,
		);
	}

	/** Fleet's Container page (brief D2.4): one container's facts, setting names only, and its processes. */
	@Get('container')
	async container(@Query() query: unknown): Promise<ContainerView> {
		const { name } = parseBody(containerQuery, query);
		const [facts, processes] = await Promise.all([
			this.runner.call('GET', `/inspect/facts?container=${name}`),
			// A stopped container has no processes to list.
			this.runner.call('GET', `/inspect/top?container=${name}`).catch(() => []),
		]);
		return containerViewSchema.parse({ facts, processes });
	}

	/** Fleet's Server page (brief D2.3): every container's lines at once, thinned for drawing. */
	@Get('history/containers')
	containersHistory(@Query() query: unknown): Series[] {
		const q = parseBody(containersHistoryQuery, query);
		return this.stats.containers(q.names.split(','), q.minutes, q.points);
	}

	/** Fleet's Server page (brief D2.3): each core's busy share, and what Docker keeps on the disk. */
	@Get('cores')
	cores(): Promise<Cores> {
		return this.runner.call('GET', '/inspect/cores');
	}
	@Get('disk')
	disk(): Promise<DockerDisk> {
		return this.runner.call('GET', '/inspect/disk');
	}

	/** Fleet's Live map (brief D2.2): who calls whom among the running containers now. */
	@Get('links')
	links(): Promise<ContainerLinks> {
		return this.runner.call('GET', '/inspect/links');
	}

	/** Restarts one stack container after the console PIN (the device check until passkeys, brief D4). */
	@Post('container/restart')
	@HttpCode(200)
	async restartContainer(@Req() req: Req, @Body() body: unknown): Promise<{ restarted: string }> {
		const { container, pin } = parseBody(restartContainerSchema, body);
		this.lock.confirm(sessionOf(req), pin, 'restart a container');
		await this.runner.call('POST', '/inspect/restart', { container });
		this.store.audit(null, 'container-restarted', container);
		return { restarted: container };
	}

	@Get('history')
	history(@Query() query: unknown): Series[] {
		const q = parseBody(historyQuery, query);
		return this.stats.history(q.source, q.names.split(','), q.minutes);
	}

	@Get('jobs')
	jobs(): Promise<Job[]> {
		return this.runner.call('GET', '/jobs');
	}

	@Get('jobs/:id')
	job(@Param('id') id: string, @Query('after') after?: string): Promise<Job> {
		if (!/^[a-z0-9-]+$/.test(id)) throw new HelperError('No such job.', 404);
		return this.runner.call('GET', `/jobs/${id}?after=${Number(after ?? 0) || 0}`);
	}

	/**
	 * Saves a batch of Secrets drafts into the environment's own Infisical place after one PIN (and,
	 * for an environment on a server, its name typed). Values pass straight through to the Mac helper,
	 * which writes only a place in the name list; the activity log gets the project, folder and names.
	 */
	@Post('secrets/save')
	@HttpCode(200)
	async saveSecrets(@Req() req: Req, @Body() body: unknown): Promise<SaveSecretsResult> {
		const { projectId, repositoryId, environment, pin, confirmName, changes } = parseBody(saveSecretsSchema, body);
		const { place, env } = this.secretsPlace(projectId, repositoryId, environment);
		if (env.cloudId !== null && confirmName.trim().toLowerCase() !== env.name.toLowerCase())
			throw new HelperError(`Type ${env.name} to confirm saving into ${formatSecretsPlace(place)}.`, 400);
		this.lock.confirm(sessionOf(req), pin, `save secrets in ${env.name}`);
		const answer = await this.runner.call<SaveSecretsResult>('POST', '/secrets/save', { place, changes }, 190_000);
		this.store.step(() => {
			for (const r of answer.results)
				this.store.audit(
					projectId,
					r.saved ? 'secrets-saved' : 'secrets-not-saved',
					`${answer.project} · ${answer.environment} · /${r.folder}: ${r.names.join(', ')}`,
				);
		});
		return answer;
	}

	@Post('run/:action')
	@HttpCode(202)
	async run(@Req() req: Req, @Param('action') action: string, @Body() body: unknown): Promise<Job> {
		const a = parseBody(localActionSchema, action);
		const { pin, from, only, branch, path } = parseBody(startLocalSchema, body);
		// Coverage's Run on This Mac names the test file; the helper checks it is one in this copy.
		if (a === 'test-file' && !path) throw new HelperError('Name the test file to run.', 400);
		this.lock.confirm(sessionOf(req), pin, a);
		const job = await this.runner.call<Job>(
			'POST',
			`/run/${a}`,
			a === 'pipeline' ? { from, only, branch } : a === 'test-file' ? { path } : {},
		);
		this.store.audit(null, 'local-job-started', job.label);
		return job;
	}

	@Post('jobs/:id/stop')
	@HttpCode(200)
	async stop(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): Promise<Job> {
		this.lock.confirm(sessionOf(req), parseBody(confirmPinSchema, body).pin, 'stop a job');
		if (!/^[a-z0-9-]+$/.test(id)) throw new HelperError('No such job.', 404);
		const job = await this.runner.call<Job>('POST', `/jobs/${id}/stop`);
		this.store.audit(null, 'local-job-stopped', job.label);
		return job;
	}
}
