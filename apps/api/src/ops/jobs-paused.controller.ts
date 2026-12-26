import { Body, Controller, Delete, Get, Header, Put, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { JobsPausedNotice, JobsPausedRequest } from '@saha-textile/contracts';

import { JobsPausedService } from './jobs-paused.service';
import { OpsCaller, OpsTokenGuard } from './ops-token.guard';
import { Public } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';

/**
 * The one thing the Release Console sets on the operations address (round-7 brief part F): the admin's "Background
 * jobs paused" notice while a Redis move holds the worker's queues. Same key and limits as the console's reads; it
 * carries a length of time, an hour at most, and nothing else, and ends by itself. Off unless the console's key
 * (`OPS_CONSOLE_TOKEN`) or the servers' key is set.
 */
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(OpsTokenGuard)
@OpsCaller('console')
@Controller('ops/jobs-paused')
export class OpsJobsPausedController {
	constructor(private readonly notice: JobsPausedService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@Returns(JobsPausedNotice)
	@ApiOperation({ operationId: 'opsJobsPaused', summary: 'The background-jobs-paused notice the admin shows' })
	read(): Promise<JobsPausedNotice> {
		return this.notice.read();
	}

	@Put()
	@Returns(JobsPausedNotice)
	@ApiOperation({
		operationId: 'opsPauseJobs',
		summary: 'Show the admin the background-jobs-paused notice for up to an hour',
	})
	pause(@Body(new ZodValidationPipe(JobsPausedRequest)) body: JobsPausedRequest): Promise<JobsPausedNotice> {
		return this.notice.pause(body.seconds);
	}

	@Delete()
	@Returns(JobsPausedNotice)
	@ApiOperation({ operationId: 'opsResumeJobs', summary: 'Take the background-jobs-paused notice down' })
	resume(): Promise<JobsPausedNotice> {
		return this.notice.resume();
	}
}
