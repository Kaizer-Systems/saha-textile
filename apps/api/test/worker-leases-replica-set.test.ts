import {
	JobLeaseModel,
	JobRunModel,
	MongoJobLeaseRepository,
	MongoJobRunRepository,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
} from '@saha-textile/adapters-db-mongo';
import type { MediaJobHandlers } from '@saha-textile/adapters-queue-bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { leaseScheduledHandlers } from '../src/worker/leased-schedules';
import { runInsightsRefresh, INSIGHTS_REFRESH_LEASE } from '../src/insights/insights-refresh';

/**
 * N-15 and N-14 on the real replica set: two worker copies (two sets of leased handlers, one database) fire the same
 * recurring job at once and it runs once; an Insights refresh asked by two copies at once runs once.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/worker-leases-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_worker_leases';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

describe.skipIf(!hasMongoEnv())('worker leases on the replica set', () => {
	beforeAll(async () => {
		await connectMongo();
		await Promise.all([JobLeaseModel.deleteMany({}), JobRunModel.deleteMany({})]);
	});

	afterAll(async () => {
		await Promise.all([JobLeaseModel.deleteMany({}), JobRunModel.deleteMany({})]);
		await disconnectMongo();
	});

	it('runs a recurring job once when two worker copies fire it at once, and records that one run (N-15)', async () => {
		let running = 0;
		let most = 0;
		let runs = 0;
		const gc = async () => {
			running += 1;
			runs += 1;
			most = Math.max(most, running);
			await new Promise((done) => setTimeout(done, 200));
			running -= 1;
			return { softDeleted: 0 };
		};
		const copy = (holder: string) =>
			leaseScheduledHandlers({ gc } as unknown as MediaJobHandlers, {
				leases: new MongoJobLeaseRepository(),
				runs: new MongoJobRunRepository(),
				holder,
				warn: () => undefined,
			});
		const [a, b] = [copy('worker-a'), copy('worker-b')];
		const answers = await Promise.all([a.gc({ type: 'gc' }), b.gc({ type: 'gc' }), a.gc({ type: 'gc' })]);
		expect(runs).toBe(1);
		expect(most).toBe(1);
		expect(answers.filter((answer) => JSON.stringify(answer) === '{"skipped":"running-elsewhere"}')).toHaveLength(
			2,
		);
		expect(await JobRunModel.countDocuments({ job: 'worker-media-gc' })).toBe(1);
		// Given back: the next tick runs again.
		await b.gc({ type: 'gc' });
		expect(runs).toBe(2);
	});

	it('runs one Insights refresh when two copies ask at once (N-14)', async () => {
		let refreshes = 0;
		const repo = {
			settings: async () => ({}) as never,
			refresh: async () => {
				refreshes += 1;
				await new Promise((done) => setTimeout(done, 200));
				return { orders: 0, rows: 0 };
			},
		};
		const leases = new MongoJobLeaseRepository();
		const now = new Date();
		const [api, worker] = await Promise.all([
			runInsightsRefresh(repo, 'changed', now, { leases, holder: 'api-a' }),
			runInsightsRefresh(repo, 'changed', now, { leases, holder: 'worker-a' }),
		]);
		expect(refreshes).toBe(1);
		expect([api, worker].filter((ran) => ran === null)).toHaveLength(1);
		expect((await leases.read(INSIGHTS_REFRESH_LEASE))?.token).toBeFalsy();
	});
});
