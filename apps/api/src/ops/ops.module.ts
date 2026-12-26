import { Module } from '@nestjs/common';

import { APP_CONFIG } from '../config/app-config';
import { MongoServerWatchRepository, MongoTimedJobHistoryRepository } from '@saha-textile/adapters-db-mongo';

import { AdminJobsPausedController } from './admin-jobs-paused.controller';
import { OpsJobsPausedController } from './jobs-paused.controller';
import { OpsSwitchesController } from './ops-switches.controller';
import { JobsPausedService } from './jobs-paused.service';
import {
	OPS_CERTIFICATE_STORE,
	OpsCertificatesController,
	opsCertificateStoreFor,
} from './ops-certificates.controller';
import { OpsLocksController } from './ops-locks.controller';
import { OpsLocksService } from './ops-locks.service';
import { OpsTimedJobsController } from './ops-timed-jobs.controller';
import { OpsWatchController } from './ops-watch.controller';
import { OpsWatchService, SERVER_WATCH } from './ops-watch.service';
import { OpsTokenGuard } from './ops-token.guard';
import { OpsController } from './ops.controller';
import { OpsService } from './ops.service';
import { TIMED_JOB_HISTORY, TimedJobsService } from './timed-jobs.service';

/**
 * The operations address (`/ops`), behind `OpsTokenGuard`'s two keys. For the Release Console, with its own key
 * (`@OpsCaller('console')`): its reads, and the "background jobs paused" notice it sets during a Redis move, which the
 * admin reads at `/admin/jobs-paused` (round-7 brief part F). For the servers themselves, with their key and on the
 * private network only (`@OpsCaller('servers')`): the environment-wide locks the server scripts take (F-GLOBAL-LOCK,
 * F-BACKUP-ONCE), the servers' health watchers (R3-E d), the scaler's sale events, and the environment's public
 * certificate the edges hand between them (F-CERT-ONCE).
 */
@Module({
	controllers: [
		OpsController,
		OpsJobsPausedController,
		AdminJobsPausedController,
		OpsSwitchesController,
		OpsLocksController,
		OpsWatchController,
		OpsCertificatesController,
		OpsTimedJobsController,
	],
	providers: [
		OpsService,
		OpsTokenGuard,
		JobsPausedService,
		OpsLocksService,
		OpsWatchService,
		{ provide: SERVER_WATCH, useClass: MongoServerWatchRepository },
		TimedJobsService,
		{ provide: TIMED_JOB_HISTORY, useClass: MongoTimedJobHistoryRepository },
		{ provide: OPS_CERTIFICATE_STORE, inject: [APP_CONFIG], useFactory: opsCertificateStoreFor },
	],
})
export class OpsModule {}
