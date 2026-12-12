import { Module } from '@nestjs/common';

import { AdminJobsPausedController } from './admin-jobs-paused.controller';
import { OpsJobsPausedController } from './jobs-paused.controller';
import { OpsSwitchesController } from './ops-switches.controller';
import { JobsPausedService } from './jobs-paused.service';
import { OpsTokenGuard } from './ops-token.guard';
import { OpsController } from './ops.controller';
import { OpsService } from './ops.service';

/**
 * The operations address (`/ops`) for the Release Console: its reads, and the "background jobs paused" notice it sets
 * during a Redis move, which the admin reads at `/admin/jobs-paused` (round-7 brief part F).
 */
@Module({
	controllers: [OpsController, OpsJobsPausedController, AdminJobsPausedController, OpsSwitchesController],
	providers: [OpsService, OpsTokenGuard, JobsPausedService],
})
export class OpsModule {}
