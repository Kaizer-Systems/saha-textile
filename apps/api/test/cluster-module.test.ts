import type { DynamicModule } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
	MongoChangeSignalRepository,
	MongoJobLeaseRepository,
	MongoJobRunRepository,
} from '@saha-textile/adapters-db-mongo';
import { describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { loadConfig } from '../src/config/app-config';
import { ConfigModule } from '../src/config/config.module';
import {
	CHANGE_SIGNAL_PORT,
	CLUSTER_HOLDER,
	CLUSTER_OPTIONS,
	ChangeSignals,
	ClusterModule,
	Draining,
	JOB_LEASES,
	JOB_RUNS,
	RedisCounterStore,
	SHARED_COUNTER_STORE,
	ScheduledJobs,
	SharedLimit,
	StartupTasks,
} from '../src/infra/cluster/index';

describe('ClusterModule', () => {
	it('binds the Mongo stores, the shared counter and every helper, and closes cleanly', async () => {
		const config = loadConfig({
			JWT_ACCESS_SECRET: 'a'.repeat(32),
			JWT_REFRESH_SECRET: 'b'.repeat(32),
			JOB_SPEED: '3',
		});
		const module = await Test.createTestingModule({
			imports: [ConfigModule.forRoot(config), ClusterModule.forRoot({ background: false })],
		}).compile();
		await module.init();
		expect(module.get(JOB_LEASES)).toBeInstanceOf(MongoJobLeaseRepository);
		expect(module.get(JOB_RUNS)).toBeInstanceOf(MongoJobRunRepository);
		expect(module.get(CHANGE_SIGNAL_PORT)).toBeInstanceOf(MongoChangeSignalRepository);
		expect(module.get(SHARED_COUNTER_STORE)).toBeInstanceOf(RedisCounterStore);
		expect(module.get(CLUSTER_OPTIONS)).toMatchObject({ speed: 3, timers: false, startupTasks: true });
		expect(module.get(CLUSTER_HOLDER)).toMatch(new RegExp(`:${process.pid}:`));
		for (const helper of [SharedLimit, Draining, ScheduledJobs, StartupTasks, ChangeSignals])
			expect(module.get(helper)).toBeInstanceOf(helper);
		await module.close();
		expect(module.get(Draining).isDraining()).toBe(true);
	});

	it('polls and follows changes only when composed for the long-running API, never in a script', async () => {
		vi.stubEnv('VITEST', '');
		try {
			const config = loadConfig({ JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) });
			const options = async (background: boolean) => {
				const module = await Test.createTestingModule({
					imports: [ConfigModule.forRoot(config), ClusterModule.forRoot({ background })],
				}).compile();
				const read = module.get<{ timers: boolean }>(CLUSTER_OPTIONS);
				await module.close();
				return read.timers;
			};
			expect(await options(true)).toBe(true);
			expect(await options(false)).toBe(false);
			// The application passes the switch through: on for `main.ts`, off for every other caller.
			const timersOf = (module: DynamicModule) => {
				const cluster = module.imports?.find(
					(entry): entry is DynamicModule => (entry as DynamicModule).module === ClusterModule,
				);
				const provider = cluster?.providers?.find(
					(entry) => (entry as { provide?: unknown }).provide === CLUSTER_OPTIONS,
				) as { useFactory: (config: unknown) => { timers: boolean } };
				return provider.useFactory(config).timers;
			};
			expect(timersOf(AppModule.forRoot(config, { background: true }))).toBe(true);
			expect(timersOf(AppModule.forRoot(config))).toBe(false);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
