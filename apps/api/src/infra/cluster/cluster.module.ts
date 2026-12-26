import { type DynamicModule, Global, Logger, Module } from '@nestjs/common';
import {
	MongoChangeSignalRepository,
	MongoJobLeaseRepository,
	MongoJobRunRepository,
} from '@saha-textile/adapters-db-mongo';

import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ChangeSignals } from './change-signals';
import { type ClusterOptions, clusterHolder, clusterOptionsFrom } from './cluster-config';
import {
	CHANGE_SIGNAL_PORT,
	CLUSTER_HOLDER,
	CLUSTER_OPTIONS,
	JOB_LEASES,
	JOB_RUNS,
	SHARED_COUNTER_STORE,
} from './cluster-tokens';
import { ownCopyName } from './copy-name';
import { Draining } from './draining';
import { ScheduledJobs } from './scheduled-jobs';
import { RedisCounterStore, SharedLimit } from './shared-limit';
import { StartupTasks } from './startup-tasks';

export interface ClusterModuleOptions {
	/**
	 * True only in the long-running API (`main.ts`): timed jobs poll and the change stream opens. Every other context
	 * (scripts, tools, tests) leaves both off, so nothing outlives its work and a one-shot script always exits.
	 */
	readonly background: boolean;
}

const PROVIDERS = [
	{
		provide: CLUSTER_HOLDER,
		useFactory: async () =>
			clusterHolder(undefined, await ownCopyName({ warn: (message) => new Logger('Cluster').warn(message) })),
	},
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
		// The connection opens in the long-running API only (timers on); a script never connects, so it exits.
		useFactory: (store: RedisCounterStore, options: ClusterOptions) =>
			new SharedLimit(store, Date.now, options.timers),
		inject: [SHARED_COUNTER_STORE, CLUSTER_OPTIONS],
	},
	Draining,
	ScheduledJobs,
	StartupTasks,
	ChangeSignals,
];

/**
 * Any number of copies (droplet brief round 3): leases for timed jobs, start-up tasks, change signals, shared limits
 * and the drain. Global, so every module's services can register their jobs and tasks.
 */
@Global()
@Module({})
export class ClusterModule {
	static forRoot(options: ClusterModuleOptions): DynamicModule {
		return {
			module: ClusterModule,
			global: true,
			providers: [
				{
					provide: CLUSTER_OPTIONS,
					useFactory: (config: AppConfig) => {
						const base = clusterOptionsFrom(config);
						return { ...base, timers: base.timers && options.background };
					},
					inject: [APP_CONFIG],
				},
				...PROVIDERS,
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
		};
	}
}
