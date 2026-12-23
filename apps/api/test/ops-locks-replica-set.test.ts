import { randomUUID } from 'node:crypto';

import {
	AuditLogModel,
	JobLeaseModel,
	MongoAuditLogRepository,
	MongoJobLeaseRepository,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
} from '@saha-textile/adapters-db-mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OpsLocksService } from '../src/ops/ops-locks.service';

/**
 * The environment-wide lock on the real replica set (F-GLOBAL-LOCK): two servers' scripts take it at the same moment,
 * one wins and the other is told who holds it; every take, refusal and release is in the audit trail.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/ops-locks-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_ops_locks';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

describe.skipIf(!hasMongoEnv())('environment-wide locks on the replica set', () => {
	const run = randomUUID().slice(0, 8);
	const service = () => new OpsLocksService(new MongoJobLeaseRepository(), new MongoAuditLogRepository());

	beforeAll(async () => {
		await connectMongo();
		await JobLeaseModel.deleteMany({ _id: { $regex: /^ops-lock:/ } });
	}, 60_000);

	afterAll(async () => {
		await JobLeaseModel.deleteMany({ _id: { $regex: /^ops-lock:/ } });
		await AuditLogModel.deleteMany({ entityType: 'ops_lock' });
		await disconnectMongo();
	}, 60_000);

	it('gives the lock to one of two servers taking it at once, and tells the other who holds it', async () => {
		const results = await raceAtOnce(2, (index) =>
			service().take('environment', `server-${index}:deploy:${run}`, 'deploy', 120),
		);
		const outcomes = results.map((result) => (result.ok ? result.value : null));
		const winners = outcomes.filter((outcome) => outcome?.ok);
		const losers = outcomes.filter((outcome) => outcome && !outcome.ok);
		expect(winners).toHaveLength(1);
		expect(losers).toHaveLength(1);
		const winner = winners[0];
		const loser = losers[0];
		const winnerHolder = `server-${results.findIndex((result) => result.ok && result.value.ok)}:deploy:${run}`;
		expect(loser && !loser.ok && loser.conflict).toMatchObject({ holder: winnerHolder, kind: 'deploy' });
		expect(winner && winner.ok && new Date(winner.value.until).getTime()).toBeGreaterThan(Date.now() + 100_000);

		// Given back, the other server takes it.
		await service().release('environment', winner && winner.ok ? winner.value.token : '');
		await expect(service().take('environment', `server-x:restart:${run}`, 'restart', 60)).resolves.toMatchObject({
			ok: true,
		});
		const trail = await AuditLogModel.find({ entityType: 'ops_lock' }).sort({ createdAt: 1 }).lean().exec();
		expect(trail.map((row) => row.action).sort()).toEqual(
			['ops.lock.release', 'ops.lock.take', 'ops.lock.take', 'ops.lock.take_refused'].sort(),
		);
	}, 60_000);
});
