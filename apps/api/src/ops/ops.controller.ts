import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OpsMessagesQuery, OpsSaleEvents, type OpsJobs, type OpsMessages } from '@saha-textile/contracts';
import type { z } from 'zod';

import { OpsCaller, OpsTokenGuard } from './ops-token.guard';
import { OpsService } from './ops.service';
import { Public } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';

/**
 * The operations address's counts: read only, a key instead of a session, and nothing personal. The Release Console
 * reads the queues and the messages with its own key (`OPS_CONSOLE_TOKEN`); the sale events are for the server's
 * scaler, with the servers' key (`OPS_TOKEN`). A route answers 404 while no key that opens it is set.
 */
// Counts for the operator's console, read like the health probes: no session, no side effects.
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(OpsTokenGuard)
@Controller('ops')
export class OpsController {
	constructor(private readonly ops: OpsService) {}

	@Get('jobs')
	@OpsCaller('console')
	@ApiOperation({ operationId: 'opsJobs', summary: 'Queue counts per background job' })
	jobs(): Promise<OpsJobs> {
		return this.ops.jobs();
	}

	@Get('sale-events')
	@OpsCaller('servers')
	@Returns(OpsSaleEvents)
	@ApiOperation({ operationId: 'opsSaleEvents', summary: 'Sale events coming up and running, for the scaler' })
	saleEvents(): Promise<OpsSaleEvents> {
		return this.ops.saleEvents();
	}

	@Get('messages')
	@OpsCaller('console')
	@ApiOperation({ operationId: 'opsMessages', summary: 'Message counts per channel over recent hours' })
	messages(
		@Query(new ZodValidationPipe(OpsMessagesQuery)) query: z.infer<typeof OpsMessagesQuery>,
	): Promise<OpsMessages> {
		return this.ops.messages(query.hours);
	}
}
