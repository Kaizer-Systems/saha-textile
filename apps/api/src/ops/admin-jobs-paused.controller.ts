import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { JobsPausedNotice } from '@saha-textile/contracts';

import { JobsPausedService } from './jobs-paused.service';
import { AllowWhileLocked, Audience } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * The admin's read of the "background jobs paused" notice (round-7 brief part F, Q4 A), polled by the banner on every
 * admin page. Any admin session may read it, locked too: it says only until when the jobs wait.
 */
@ApiTags(API_TAGS.staff)
@Audience('admin')
@AllowWhileLocked()
@NotPlaceBound('whether background jobs are paused is one fact about the whole system')
@Controller('admin/jobs-paused')
export class AdminJobsPausedController {
	constructor(private readonly notice: JobsPausedService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@Returns(JobsPausedNotice)
	@ApiOperation({
		operationId: 'adminJobsPaused',
		summary: 'Whether background jobs are paused, for the banner on every admin page',
	})
	read(): Promise<JobsPausedNotice> {
		return this.notice.read();
	}
}
