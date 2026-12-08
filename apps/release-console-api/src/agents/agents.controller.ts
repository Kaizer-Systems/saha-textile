import { generateKeyPairSync } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import {
	BadRequestException,
	Body,
	Controller,
	Get,
	HttpCode,
	HttpException,
	Inject,
	Optional,
	Post,
	Query,
	Req,
	Res,
} from '@nestjs/common';
import {
	type AgentPace,
	type AgentsView,
	type EnrolledAgent,
	type RequestsView,
	type Series,
	agentEnvelopeSchema,
	agentContainersQuerySchema,
	agentHistoryQuerySchema,
	agentNameSchema,
	agentRequestsQuerySchema,
	agentsViewSchema,
	enrolAgentSchema,
	requestsViewSchema,
	revokeAgentSchema,
	secretsSourceOf,
	seriesListSchema,
} from '@saha-textile/release-console-contracts';

import { AgentRegistry } from './agent-registry.js';
import { parseBody } from '../common/parse.js';
import { LockService } from '../lock/lock.service.js';
import { Open, ReaderMay, sessionOf } from '../lock/session.guard.js';
import { ProjectsService } from '../projects/projects.service.js';
import { RunnerClient } from '../runner/runner-client.js';
import { LayoutPlanner } from '../layouts/layout-planner.js';
import { FleetRemote } from '../server-mode/fleet-remote.js';
import { InfisicalIdentity } from '../server-mode/infisical-identity.js';
import { ServerSettings } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

interface HeaderRequest {
	headers: Record<string, string | string[] | undefined>;
}
/** The reply a stream writes itself: Fastify's, told to step aside. */
interface StreamReply {
	hijack(): void;
	raw: Pick<ServerResponse, 'writeHead' | 'write' | 'on'>;
}
/** A checked query, passed on as it came (its values are plain words and numbers once checked). */
const asQuery = (query: unknown) =>
	Object.fromEntries(Object.entries(query as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
/** The one page allowed to call the API from another origin (main.ts's CORS rule). */
const allowedOrigin = () => process.env['CONSOLE_ORIGIN'] ?? 'http://localhost:4400';

/**
 * Server agents (Servers Anywhere brief D1). Agents only send: their one route takes a signed frame and
 * answers how often to send. Enrolling and revoking an agent ask for the console PIN and are recorded.
 */
@Controller('api')
export class AgentsController {
	constructor(
		private readonly agents: AgentRegistry,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
		private readonly runner: RunnerClient,
		private readonly projects: ProjectsService,
		private readonly remote: FleetRemote,
		// On its server: where the console runs, and its Infisical identity with the name list's places.
		@Optional() @Inject(ServerSettings) private readonly settings?: ServerSettings,
		@Optional() @Inject(InfisicalIdentity) private readonly identity?: InfisicalIdentity,
		@Optional() @Inject(LayoutPlanner) private readonly planner?: LayoutPlanner,
	) {}

	/** An agent's frame. Open (agents hold no console session); the pinned key is the check. */
	@Open()
	@Post('agent/frames')
	@HttpCode(200)
	frames(@Body() body: unknown): AgentPace {
		return { everyMs: this.agents.accept(parseBody(agentEnvelopeSchema, body)).everyMs };
	}

	/**
	 * Links a server's agent (agent linking brief). By default the Mac helper makes the key pair and saves the private
	 * half straight into that environment's Infisical at /servers/<server>/AGENT_KEY; only the public half comes back,
	 * and is pinned (E1 A). `show` makes the pair here and hands the private half back once instead. A Mac that reads
	 * Fleet from the console on its server links agents there, not here.
	 */
	@Post('agents')
	async enrol(@Req() req: HeaderRequest, @Body() body: unknown): Promise<EnrolledAgent> {
		const { environment, server, pin, keyTo, projectId, repositoryId } = parseBody(enrolAgentSchema, body);
		if (this.remote.enabled()) throw new HttpException('Agents are linked in the console on its own server.', 409);
		this.lock.confirm(sessionOf(req), pin, 'link a server agent');
		if (keyTo === 'show') {
			const keys = this.agents.enrol(environment, server);
			this.store.audit(null, 'agent-enrolled', `${environment}/${server} · key shown once`);
			return { environment, server, ...keys, savedIn: null };
		}
		if (!projectId || !repositoryId)
			throw new BadRequestException('Name the project and repository whose environment this is.');
		const place = this.placeOf(projectId, repositoryId, environment);
		const made =
			this.settings?.mode === 'server'
				? await this.keyOnServer(place, environment, server)
				: await this.runner.call<{ publicKey: string; folder: string }>(
						'POST',
						'/agent-key',
						{ place, server },
						190_000,
					);
		this.agents.pin(environment, server, made.publicKey);
		const savedIn = `${made.folder}/AGENT_KEY`;
		this.store.audit(projectId, 'agent-enrolled', `${environment}/${server} · key saved in Infisical ${savedIn}`);
		return { environment, server, publicKey: made.publicKey, privateKey: null, savedIn };
	}

	/**
	 * The console on its server makes the pair itself and saves the private half with its own identity, in the
	 * environment's own project, only when that identity may write /servers (`CONSOLE_INFISICAL_WRITES=servers`). On
	 * Infisical's Free plan it may not (owner, 7 Dec 2026): saving is on the Mac only, and the key can be shown once here.
	 */
	private async keyOnServer(
		place: { project: string; environment: string },
		environment: string,
		server: string,
	): Promise<{ publicKey: string; folder: string }> {
		const { identity, planner } = this;
		if (!identity?.writesServers() || !planner)
			throw new HttpException(
				'On the Mac only: the console on its server may only read Infisical. Save the key from the console on the Mac, or show it once here.',
				409,
			);
		const named = await planner.infisicalPlace(environment);
		if (named?.project !== place.project || named.environment !== place.environment)
			throw new HttpException(
				`The name list (docker/infisical/variable-names.json) has no project ${place.project} · ${place.environment} for ${environment}.`,
				409,
			);
		const pair = generateKeyPairSync('ed25519');
		const { folder } = await identity.writeServerSecret(
			{ projectId: named.projectId, environment: named.environment },
			server,
			'AGENT_KEY',
			pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
		);
		return { publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), folder };
	}

	/** The Infisical place the environment reads its secrets from (its repository's setting, never the browser's). */
	private placeOf(projectId: string, repositoryId: string, environment: string) {
		const { repo } = this.projects.repository(projectId, repositoryId);
		const source = secretsSourceOf(repo, environment);
		if (source.kind !== 'infisical')
			throw new HttpException(
				`${repo.name} · ${environment} does not read its secrets from Infisical, so its key can only be shown once.`,
				409,
			);
		return source.place;
	}

	@Post('agents/revoke')
	@HttpCode(200)
	revoke(@Req() req: HeaderRequest, @Body() body: unknown): { revoked: true } {
		const { environment, server, pin } = parseBody(revokeAgentSchema, body);
		if (this.remote.enabled()) throw new HttpException('Agents are revoked in the console on its own server.', 409);
		this.lock.confirm(sessionOf(req), pin, 'revoke a server agent');
		this.agents.revoke(environment, server);
		this.store.audit(null, 'agent-revoked', `${environment}/${server}`);
		return { revoked: true };
	}

	/**
	 * The enrolled agents (of one environment) with their latest frames. A Mac set to read Fleet from the console on
	 * its server asks it (read only, through Access); the server lets its named reader in without a session.
	 */
	@ReaderMay()
	@Get('agents')
	async view(@Query('environment') environment?: string): Promise<AgentsView> {
		const env = environment === undefined ? undefined : parseBody(agentNameSchema, environment);
		if (this.remote.enabled())
			return agentsViewSchema.parse(
				await this.remote.get('/api/agents', env === undefined ? {} : { environment: env }),
			);
		return this.agents.view(env);
	}

	/**
	 * The live stream (brief D1 "live to the browser"): the environment's agents now, then again each time
	 * one of its servers sends a frame, as server-sent events. While it is open the agents send every 2 s;
	 * a comment every 25 s keeps Cloudflare from closing it as idle (it closes after 100 s of silence).
	 */
	@Get('agents/stream')
	stream(
		@Req() req: HeaderRequest,
		@Query('environment') environment: string | undefined,
		@Res() reply: StreamReply,
	): void {
		const env = environment === undefined ? undefined : parseBody(agentNameSchema, environment);
		reply.hijack();
		const raw = reply.raw;
		const origin = req.headers['origin'];
		raw.writeHead(200, {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-cache, no-transform',
			connection: 'keep-alive',
			// The console's own page on another port in development; the same origin on a server.
			...(origin === allowedOrigin() ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}),
		});
		const write = (view: AgentsView) => raw.write(`event: agents\ndata: ${JSON.stringify(view)}\n\n`);
		const beat = setInterval(() => raw.write(': beat\n\n'), 25_000);
		if (this.remote.enabled()) {
			// Fleet read from the console on its server: its answer every 2 s (that read keeps its agents fast).
			const read = () => this.view(env).then(write, () => raw.write(': the server console did not answer\n\n'));
			void read();
			const every = setInterval(() => void read(), 2_000);
			raw.on('close', () => {
				clearInterval(beat);
				clearInterval(every);
			});
			return;
		}
		write(this.agents.view(env));
		const unwatch = this.agents.watch();
		const off = this.agents.onFrame((e) => {
			if (env === undefined || e === env) write(this.agents.view(env));
		});
		raw.on('close', () => {
			clearInterval(beat);
			off();
			unwatch();
		});
	}

	@ReaderMay()
	@Get('agents/history')
	async history(@Query() query: unknown): Promise<Series[]> {
		const q = parseBody(agentHistoryQuerySchema, query);
		if (this.remote.enabled())
			return seriesListSchema.parse(await this.remote.get('/api/agents/history', asQuery(query)));
		return this.agents.history(q.environment, q.server, q.container, q.names, q.minutes);
	}

	/**
	 * An environment's requests from its servers' edges (owner, 7 Dec 2026, msg 53 decision 7), as this Mac's request
	 * log answers: Fleet's Requests/s, p95 and Errors, and the Live map's edge labels on a server environment.
	 */
	@ReaderMay()
	@Get('agents/requests')
	async requests(@Query() query: unknown): Promise<RequestsView> {
		const q = parseBody(agentRequestsQuerySchema, query);
		if (this.remote.enabled())
			return requestsViewSchema.parse(await this.remote.get('/api/agents/requests', asQuery(query)));
		return this.agents.requests(q.environment, q.server, q.minutes);
	}

	/** Every container of one server at once, each line thinned for drawing (Fleet's Server page). */
	@ReaderMay()
	@Get('agents/history/containers')
	async containersHistory(@Query() query: unknown): Promise<Series[]> {
		const q = parseBody(agentContainersQuerySchema, query);
		if (this.remote.enabled())
			return seriesListSchema.parse(await this.remote.get('/api/agents/history/containers', asQuery(query)));
		return this.agents.containers(q.environment, q.server, q.names, q.minutes, q.points);
	}
}
