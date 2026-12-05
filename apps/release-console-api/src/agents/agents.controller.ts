import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import {
	type AgentPace,
	type AgentsView,
	type EnrolledAgent,
	type Series,
	agentEnvelopeSchema,
	agentContainersQuerySchema,
	agentHistoryQuerySchema,
	agentNameSchema,
	enrolAgentSchema,
	revokeAgentSchema,
} from '@saha-textile/release-console-contracts';

import { AgentRegistry } from './agent-registry.js';
import { parseBody } from '../common/parse.js';
import { LockService } from '../lock/lock.service.js';
import { Open, sessionOf } from '../lock/session.guard.js';
import { ConsoleStore } from '../store/console-store.js';

interface HeaderRequest {
	headers: Record<string, string | string[] | undefined>;
}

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
	) {}

	/** An agent's frame. Open (agents hold no console session); the pinned key is the check. */
	@Open()
	@Post('agent/frames')
	@HttpCode(200)
	frames(@Body() body: unknown): AgentPace {
		return this.agents.accept(parseBody(agentEnvelopeSchema, body));
	}

	/** Enrols a server's agent: the private key is in this answer only, for Infisical /servers/<name>/AGENT_KEY. */
	@Post('agents')
	enrol(@Req() req: HeaderRequest, @Body() body: unknown): EnrolledAgent {
		const { environment, server, pin } = parseBody(enrolAgentSchema, body);
		this.lock.confirm(sessionOf(req), pin, 'enrol a server agent');
		const keys = this.agents.enrol(environment, server);
		this.store.audit(null, 'agent-enrolled', `${environment}/${server}`);
		return { environment, server, ...keys };
	}

	@Post('agents/revoke')
	@HttpCode(200)
	revoke(@Req() req: HeaderRequest, @Body() body: unknown): { revoked: true } {
		const { environment, server, pin } = parseBody(revokeAgentSchema, body);
		this.lock.confirm(sessionOf(req), pin, 'revoke a server agent');
		this.agents.revoke(environment, server);
		this.store.audit(null, 'agent-revoked', `${environment}/${server}`);
		return { revoked: true };
	}

	/** The enrolled agents (of one environment) with their latest frames; Fleet asks every few seconds. */
	@Get('agents')
	view(@Query('environment') environment?: string): AgentsView {
		return this.agents.view(environment === undefined ? undefined : parseBody(agentNameSchema, environment));
	}

	@Get('agents/history')
	history(@Query() query: unknown): Series[] {
		const q = parseBody(agentHistoryQuerySchema, query);
		return this.agents.history(q.environment, q.server, q.container, q.names, q.minutes);
	}

	/** Every container of one server at once, each line thinned for drawing (Fleet's Server page). */
	@Get('agents/history/containers')
	containersHistory(@Query() query: unknown): Series[] {
		const q = parseBody(agentContainersQuerySchema, query);
		return this.agents.containers(q.environment, q.server, q.names, q.minutes, q.points);
	}
}
