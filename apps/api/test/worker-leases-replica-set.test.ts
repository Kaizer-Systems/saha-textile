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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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
	}, 180_000);

	afterAll(async () => {
		await Promise.all([JobLeaseModel.deleteMany({}), JobRunModel.deleteMany({})]);
		await disconnectMongo();
	}, 180_000);

	it(
		'runs a recurring job once when two worker copies fire it at once, and records that one run (N-15)',
		{ timeout: 180_000 },
		async () => {
			let runs = 0;
			let release: () => void = () => {};
			const gate = new Promise<void>((done) => (release = done));
			const gc = async () => {
				runs += 1;
				await gate;
				return { softDeleted: 0 };
			};
			const copy = (holder: string) =>
				leaseScheduledHandlers({ gc } as unknown as MediaJobHandlers, {
					leases: new MongoJobLeaseRepository(),
					runs: new MongoJobRunRepository(),
					holder,
					warn: () => undefined,
					// This case holds the winner until the other two have answered, so they do not wait for its lease.
					waitForLeaseMs: 0,
				});
			const [a, b] = [copy('worker-a'), copy('worker-b')];
			let answered = 0;
			const fired = [a, b, a].map((worker) =>
				worker.gc({ type: 'gc' }).then((answer) => {
					answered += 1;
					return answer;
				}),
			);
			// The two that did not get the lease answer while the winner still runs.
			await vi.waitFor(() => expect(answered).toBe(2), { timeout: 120_000 });
			expect(runs).toBe(1);
			release();
			const answers = await Promise.all(fired);
			expect(
				answers.filter((answer) => JSON.stringify(answer) === '{"skipped":"running-elsewhere"}'),
			).toHaveLength(2);
			expect(await JobRunModel.countDocuments({ job: 'worker-media-gc' })).toBe(1);
			// Given back: the next tick runs again.
			await b.gc({ type: 'gc' });
			expect(runs).toBe(2);
		},
	);

	it('runs one Insights refresh when two copies ask at once (N-14)', { timeout: 180_000 }, async () => {
		let refreshes = 0;
		let release: () => void = () => {};
		const gate = new Promise<void>((done) => (release = done));
		const repo = {
			settings: async () => ({}) as never,
			refresh: async () => {
				refreshes += 1;
				await gate;
				return { orders: 0, rows: 0 };
			},
		};
		const leases = new MongoJobLeaseRepository();
		const now = new Date();
		let answered = 0;
		const asked = ['api-a', 'worker-a'].map((holder) =>
			runInsightsRefresh(repo, 'changed', now, { leases, holder }).then((ran) => {
				answered += 1;
				return ran;
			}),
		);
		await vi.waitFor(() => expect(answered).toBe(1), { timeout: 120_000 });
		release();
		const [api, worker] = await Promise.all(asked);
		expect(refreshes).toBe(1);
		expect([api, worker].filter((ran) => ran === null)).toHaveLength(1);
		expect((await leases.read(INSIGHTS_REFRESH_LEASE))?.token).toBeFalsy();
	});
});
