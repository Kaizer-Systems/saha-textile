import { Body, Controller, Get, Header, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	SandboxOutboxResponse,
	SandboxResetResponse,
	SandboxSignInRequest,
	SandboxSignInResponse,
	SandboxStatusResponse,
} from '@saha-textile/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, Public, RequirePermissions } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { SandboxService } from './sandbox.service';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * The sandbox's own routes (portal brief A5, sandbox brief S2–S4), for the bar above the API
 * reference. This controller is registered only when SANDBOX_MODE is on, so the live and staging
 * APIs have no sign-in-as route at all. Every other route of the sandbox is the live API's, with
 * its checks unchanged.
 */
@ApiTags(API_TAGS.operations)
@NotPlaceBound('resets the demo data of a sandbox; never present in production')
@Controller('sandbox')
export class SandboxController {
	constructor(private readonly sandbox: SandboxService) {}

	@Get('status')
	@Public()
	@Header('Cache-Control', 'no-store')
	@Returns(SandboxStatusResponse)
	@ApiOperation({ operationId: 'sandboxStatus', summary: 'Sandbox: the demo roles and when the demo data resets' })
	status(): Promise<SandboxStatusResponse> {
		return this.sandbox.status();
	}

	@Post('sign-in-as')
	@Public()
	@HttpCode(200)
	@Returns(SandboxSignInResponse)
	@ApiOperation({
		operationId: 'sandboxSignInAs',
		summary: 'Sandbox: sign in as a demo person with that role, with no password, or sign out',
	})
	signInAs(
		@Body(new ZodValidationPipe(SandboxSignInRequest)) body: SandboxSignInRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<SandboxSignInResponse> {
		return this.sandbox.signInAs(body.role, request, reply);
	}

	@Get('outbox')
	@Public()
	@Header('Cache-Control', 'no-store')
	@Returns(SandboxOutboxResponse)
	@ApiOperation({
		operationId: 'sandboxOutbox',
		summary: 'Sandbox: every message, booking or document it would have sent, newest first',
	})
	outbox(): Promise<SandboxOutboxResponse> {
		return this.sandbox.outbox();
	}

	@Post('reset')
	@Audience('admin')
	@RequirePermissions('setting.edit')
	@HttpCode(200)
	@Returns(SandboxResetResponse)
	@ApiOperation({
		operationId: 'sandboxReset',
		summary: 'Sandbox: put the demo data back now (Administrator only, once every five minutes, audited)',
	})
	reset(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<SandboxResetResponse> {
		return this.sandbox.resetNow(principal, request, reply);
	}
}
