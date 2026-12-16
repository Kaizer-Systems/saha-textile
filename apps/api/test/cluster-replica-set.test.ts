import { randomUUID } from 'node:crypto';

import {
	ChangeSignalModel,
	JobLeaseModel,
	JobRunModel,
	MongoChangeSignalRepository,
	MongoJobLeaseRepository,
	MongoJobRunRepository,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
} from '@saha-textile/adapters-db-mongo';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ChangeSignals } from '../src/infra/cluster/change-signals';
import type { ClusterOptions } from '../src/infra/cluster/cluster-config';
import { Draining } from '../src/infra/cluster/draining';
import { withReleaseLease } from '../src/infra/cluster/release-lease';
import { ScheduledJobs, defineJob } from '../src/infra/cluster/scheduled-jobs';
import { StartupTasks } from '../src/infra/cluster/startup-tasks';

/**
 * The cluster helpers on the real replica set: two copies (two sets of helpers, one database) polling the same job run
 * it once per tick and never overlap; a lease start-up task runs once per release; a second release-steps runner is
 * refused; a change raised by one copy reaches the other's cache through the change stream.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/cluster-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_cluster';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const options = (over: Partial<ClusterOptions> = {}): ClusterOptions => ({
	timers: false,
	startupTasks: true,
	pollMs: 5_000,
	speed: 1,
	rereadMs: 30_000,
	drainDelayMs: 0,
	drainJobWaitMs: 5_000,
	...over,
});

describe.skipIf(!hasMongoEnv())('cluster helpers on the replica set', () => {
	const suffix = randomUUID().slice(0, 8);
	const name = (what: string) => `it-${what}-${suffix}`;
	const leases = new MongoJobLeaseRepository();
	const runs = new MongoJobRunRepository();
	const signals = new MongoChangeSignalRepository();
	const copy = (holder: string) => {
		const draining = new Draining({ drainDelayMs: 0 });
		return {
			draining,
			jobs: new ScheduledJobs(leases, runs, holder, options(), draining),
			tasks: new StartupTasks(leases, signals, holder, options(), draining),
			signals: new ChangeSignals(signals, options(), draining),
		};
	};

	beforeAll(async () => {
		vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		await connectMongo();
		await JobRunModel.createIndexes();
	}, 120_000);

	afterAll(async () => {
		await JobLeaseModel.deleteMany({ _id: { $regex: suffix } });
		await JobRunModel.deleteMany({ job: { $regex: suffix } });
		await ChangeSignalModel.deleteMany({ _id: { $in: ['release', name('topic')] } });
		await disconnectMongo();
	}, 60_000);

	it('runs a job polled by two copies at once exactly once per tick', async () => {
		const job = name('once-per-tick');
		let runsSeen = 0;
		const define = () =>
			defineJob({
				name: job,
				every: 60_000,
				leaseMs: 30_000,
				run: async () => {
					runsSeen += 1;
					await new Promise((done) => setTimeout(done, 20));
					return 'did the round';
				},
			});
		const a = copy('copy-a');
		const b = copy('copy-b');
		a.jobs.register(define());
		b.jobs.register(define());
		const results = await Promise.all(Array.from({ length: 20 }, (_, index) => (index % 2 ? a : b).jobs.poll(job)));
		expect(runsSeen).toBe(1);
		expect(results.filter((result) => result === 'ran')).toHaveLength(1);
		const rows = await runs.recent(job, 10);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ outcome: 'done', detail: 'did the round' });
		const stored = await leases.read(job);
		expect(stored?.nextRunAt?.getTime()).toBe((rows[0]?.startedAt.getTime() ?? 0) + 60_000);
	}, 120_000);

	it('never overlaps two runs of one job across copies polling every 100 ms', async () => {
		const job = name('no-overlap');
		const define = () =>
			defineJob({
				name: job,
				every: 1_000,
				leaseMs: 5_000,
				run: async () => {
					await new Promise((done) => setTimeout(done, 300));
				},
			});
		const a = copy('copy-a');
		const b = copy('copy-b');
		a.jobs.register(define());
		b.jobs.register(define());
		// Both copies poll every 100 ms until three runs are recorded (under a loaded machine this takes longer, never less).
		let done = false;
		const poller = async (jobs: ScheduledJobs) => {
			while (!done) {
				await jobs.poll(job);
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		};
		const polling = Promise.all([poller(a.jobs), poller(b.jobs)]);
		await vi.waitFor(async () => expect((await runs.recent(job, 50)).length).toBeGreaterThanOrEqual(3), {
			timeout: 90_000,
			interval: 200,
		});
		done = true;
		await polling;
		const rows = (await runs.recent(job, 50)).sort((x, y) => x.startedAt.getTime() - y.startedAt.getTime());
		expect(rows.length).toBeGreaterThanOrEqual(3);
		for (let index = 1; index < rows.length; index += 1) {
			const before = rows[index - 1] as (typeof rows)[number];
			const after = rows[index] as (typeof rows)[number];
			expect(after.startedAt.getTime()).toBeGreaterThanOrEqual(before.finishedAt.getTime());
			expect(after.startedAt.getTime() - before.startedAt.getTime()).toBeGreaterThanOrEqual(1_000);
		}
		await Promise.all([a.draining.start('test'), b.draining.start('test')]);
	}, 120_000);

	it('runs a lease start-up task in one copy once per release', async () => {
		const task = name('catch-up');
		let ran = 0;
		const define = () => ({
			name: task,
			safeTwice: 'lease' as const,
			leaseMs: 10_000,
			run: async () => {
				ran += 1;
				await new Promise((done) => setTimeout(done, 50));
			},
		});
		const a = copy('copy-a');
		const b = copy('copy-b');
		a.tasks.register(define());
		b.tasks.register(define());
		await Promise.all([a.tasks.runAll(), b.tasks.runAll()]);
		expect(ran).toBe(1);
		await a.tasks.runAll();
		expect(ran).toBe(1);
		await signals.bump('release');
		await Promise.all([a.tasks.runAll(), b.tasks.runAll()]);
		expect(ran).toBe(2);
	}, 120_000);

	it('refuses a second release-steps runner while the first holds the lease', async () => {
		const order: string[] = [];
		await withReleaseLease(leases, 'runner-1', async () => {
			order.push('first');
			await expect(withReleaseLease(leases, 'runner-2', async () => order.push('second'))).rejects.toThrow(
				'Another release-steps run holds the release lock (runner-1',
			);
		});
		await withReleaseLease(leases, 'runner-2', async () => order.push('after'));
		expect(order).toEqual(['first', 'after']);
	}, 120_000);

	it('drops the other copy’s cache through the change stream', async () => {
		const topic = name('topic');
		const a = copy('copy-a');
		const b = copy('copy-b');
		b.signals.start();
		let value = 1;
		const cache = b.signals.cache(topic, async () => value, { maxAgeMs: 600_000 });
		await expect(cache.get()).resolves.toBe(1);
		value = 2;
		await vi.waitFor(
			async () => {
				await a.signals.bump(topic);
				await expect(cache.get()).resolves.toBe(2);
			},
			{ timeout: 60_000, interval: 300 },
		);
		await b.signals.stop();
	}, 120_000);
});
