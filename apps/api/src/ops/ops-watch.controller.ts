import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Res, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
	OpsWatchClaim,
	OpsWatchClaimed,
	OpsWatchConflict,
	OpsWatchReport,
	OpsWatchRotated,
	OpsWatchServer,
	OpsWatchState,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { OpsCaller, OpsTokenGuard } from './ops-token.guard';
import { OpsWatchService } from './ops-watch.service';
import { Public } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';

/**
 * The servers' health watchers (droplet brief R3-E d): every server's scaler reports what it sees of every server here
 * every 10 seconds and reads every report back; one claims a server's rotation change before it asks its host helper
 * to make it, and records the change made. The servers' own key (`OPS_TOKEN`) only, on the private network only (the
 * edge answers 404 for it); off unless that key is set.
 */
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(OpsTokenGuard)
@OpsCaller('servers')
@Controller('ops/watch')
export class OpsWatchController {
	constructor(private readonly watch: OpsWatchService) {}

	@Get()
	@Returns(OpsWatchState)
	@ApiOperation({ operationId: 'opsWatchState', summary: 'Every watcher’s last report, and the rotation' })
	state(): Promise<OpsWatchState> {
		return this.watch.state();
	}

	@Put(':watcher')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'opsWatchReport', summary: 'A watcher’s report of every server' })
	async report(
		@Param('watcher', new ZodValidationPipe(OpsWatchServer)) watcher: OpsWatchServer,
		@Body(new ZodValidationPipe(OpsWatchReport)) body: OpsWatchReport,
	): Promise<void> {
		await this.watch.report(watcher, body);
	}

	@Post(':server/claim')
	@HttpCode(HttpStatus.OK)
	@Returns(OpsWatchClaimed)
	@ApiResponse({ status: 409, description: 'Another watcher holds this server’s change: who, and until when' })
	@ApiOperation({ operationId: 'opsWatchClaim', summary: 'Take a server’s rotation change, for two minutes' })
	async claim(
		@Param('server', new ZodValidationPipe(OpsWatchServer)) server: OpsWatchServer,
		@Body(new ZodValidationPipe(OpsWatchClaim)) body: OpsWatchClaim,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<OpsWatchClaimed | OpsWatchConflict> {
		const outcome = await this.watch.claim(server, body.watcher, body.direction);
		if (outcome.ok) return outcome.value;
		void reply.status(HttpStatus.CONFLICT);
		return outcome.conflict;
	}

	@Post(':server/rotated')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiResponse({ status: 409, description: 'The token does not hold this server’s change' })
	@ApiOperation({
		operationId: 'opsWatchRotated',
		summary: 'Record a server’s rotation change, and give the claim back',
	})
	async rotated(
		@Param('server', new ZodValidationPipe(OpsWatchServer)) server: OpsWatchServer,
		@Body(new ZodValidationPipe(OpsWatchRotated)) body: OpsWatchRotated,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<OpsWatchConflict | undefined> {
		const outcome = await this.watch.rotated(server, body.watcher, body.token, body.state);
		if (outcome.ok) return undefined;
		void reply.status(HttpStatus.CONFLICT);
		return outcome.conflict;
	}
}
