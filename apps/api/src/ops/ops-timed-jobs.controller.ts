import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OpsTimedJobRuns, OpsTimedJobs } from '@saha-textile/contracts';

import { OpsCaller, OpsTokenGuard } from './ops-token.guard';
import { TimedJobsService } from './timed-jobs.service';
import { Public } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';

/** The timed jobs for the Release Console's Run › Data › Schedules: read only, with the console's key. */
// Run records for the operator's console, read like the queue counts: no session, no side effects.
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(OpsTokenGuard)
@OpsCaller('console')
@Controller('ops/timed-jobs')
export class OpsTimedJobsController {
	constructor(private readonly jobs: TimedJobsService) {}

	@Get()
	@Returns(OpsTimedJobs)
	@ApiOperation({ operationId: 'opsTimedJobs', summary: 'Every timed job: its last run, its copy and its next run' })
	list(): Promise<OpsTimedJobs> {
		return this.jobs.list();
	}

	@Get(':job')
	@Returns(OpsTimedJobRuns)
	@ApiOperation({ operationId: 'opsTimedJobRuns', summary: 'One timed job and its runs of the last 14 days' })
	one(@Param('job') job: string): Promise<OpsTimedJobRuns> {
		return this.jobs.one(job);
	}
}
