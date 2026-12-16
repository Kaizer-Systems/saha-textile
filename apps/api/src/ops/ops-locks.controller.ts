import { Body, Controller, HttpCode, HttpStatus, Param, Post, Res, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
	OpsLockConflict,
	OpsLockGranted,
	OpsLockName,
	OpsLockRelease,
	OpsLockRenew,
	OpsLockRenewed,
	OpsLockTake,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { OpsLocksService } from './ops-locks.service';
import { OpsTokenGuard } from './ops-token.guard';
import { Public } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';

/**
 * Environment-wide locks for the server scripts (F-GLOBAL-LOCK, F-BACKUP-ONCE): `environment` (one deploy, restart,
 * scale, traffic change or move at a time across every server) and `backup` (one backup per database). Same key and
 * limits as the rest of the operations address; off unless `OPS_TOKEN` is set. A refusal answers 409 with who holds the
 * lock, what for and until when.
 */
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(OpsTokenGuard)
@Controller('ops/locks')
export class OpsLocksController {
	constructor(private readonly locks: OpsLocksService) {}

	@Post(':name/take')
	@HttpCode(HttpStatus.OK)
	@Returns(OpsLockGranted)
	@ApiResponse({ status: 409, description: 'Held by another run: who, what for and until when' })
	@ApiOperation({ operationId: 'opsLockTake', summary: 'Take an environment-wide lock for a while' })
	async take(
		@Param('name', new ZodValidationPipe(OpsLockName)) name: OpsLockName,
		@Body(new ZodValidationPipe(OpsLockTake)) body: OpsLockTake,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<OpsLockGranted | OpsLockConflict> {
		const outcome = await this.locks.take(name, body.holder, body.kind, body.ttlSeconds);
		if (outcome.ok) return outcome.value;
		void reply.status(HttpStatus.CONFLICT);
		return outcome.conflict;
	}

	@Post(':name/renew')
	@HttpCode(HttpStatus.OK)
	@Returns(OpsLockRenewed)
	@ApiResponse({ status: 409, description: 'The token no longer holds the lock' })
	@ApiOperation({ operationId: 'opsLockRenew', summary: 'Keep an environment-wide lock for longer' })
	async renew(
		@Param('name', new ZodValidationPipe(OpsLockName)) name: OpsLockName,
		@Body(new ZodValidationPipe(OpsLockRenew)) body: OpsLockRenew,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<OpsLockRenewed | OpsLockConflict> {
		const outcome = await this.locks.renew(name, body.token, body.ttlSeconds);
		if (outcome.ok) return outcome.value;
		void reply.status(HttpStatus.CONFLICT);
		return outcome.conflict;
	}

	@Post(':name/release')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'opsLockRelease', summary: 'Give an environment-wide lock back' })
	async release(
		@Param('name', new ZodValidationPipe(OpsLockName)) name: OpsLockName,
		@Body(new ZodValidationPipe(OpsLockRelease)) body: OpsLockRelease,
	): Promise<void> {
		await this.locks.release(name, body.token);
	}
}
