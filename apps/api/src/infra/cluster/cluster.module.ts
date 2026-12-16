import { Global, Module } from '@nestjs/common';
import {
	MongoChangeSignalRepository,
	MongoJobLeaseRepository,
	MongoJobRunRepository,
} from '@saha-textile/adapters-db-mongo';

import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ChangeSignals } from './change-signals';
import { clusterHolder, clusterOptionsFrom } from './cluster-config';
import {
	CHANGE_SIGNAL_PORT,
	CLUSTER_HOLDER,
	CLUSTER_OPTIONS,
	JOB_LEASES,
	JOB_RUNS,
	SHARED_COUNTER_STORE,
} from './cluster-tokens';
import { Draining } from './draining';
import { ScheduledJobs } from './scheduled-jobs';
import { RedisCounterStore, SharedLimit } from './shared-limit';
import { StartupTasks } from './startup-tasks';

/**
 * Any number of copies (droplet brief round 3): leases for timed jobs, start-up tasks, change signals, shared limits
 * and the drain. Global, so every module's services can register their jobs and tasks.
 */
@Global()
@Module({
	providers: [
		{
			provide: CLUSTER_OPTIONS,
			useFactory: (config: AppConfig) => clusterOptionsFrom(config),
			inject: [APP_CONFIG],
		},
		{ provide: CLUSTER_HOLDER, useFactory: () => clusterHolder() },
		{ provide: JOB_LEASES, useFactory: () => new MongoJobLeaseRepository() },
		{ provide: JOB_RUNS, useFactory: () => new MongoJobRunRepository() },
		{ provide: CHANGE_SIGNAL_PORT, useFactory: () => new MongoChangeSignalRepository() },
		{
			provide: SHARED_COUNTER_STORE,
			useFactory: (config: AppConfig) => RedisCounterStore.connect(config.redis),
			inject: [APP_CONFIG],
		},
		{
			provide: SharedLimit,
			useFactory: (store: RedisCounterStore) => new SharedLimit(store),
			inject: [SHARED_COUNTER_STORE],
		},
		Draining,
		ScheduledJobs,
		StartupTasks,
		ChangeSignals,
	],
	exports: [
		CLUSTER_OPTIONS,
		CLUSTER_HOLDER,
		JOB_LEASES,
		JOB_RUNS,
		CHANGE_SIGNAL_PORT,
		SHARED_COUNTER_STORE,
		SharedLimit,
		Draining,
		ScheduledJobs,
		StartupTasks,
		ChangeSignals,
	],
})
export class ClusterModule {}
