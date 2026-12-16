import { Test } from '@nestjs/testing';
import {
	MongoChangeSignalRepository,
	MongoJobLeaseRepository,
	MongoJobRunRepository,
} from '@saha-textile/adapters-db-mongo';
import { describe, expect, it } from 'vitest';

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
			imports: [ConfigModule.forRoot(config), ClusterModule],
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
});
