import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { ServerWatchModel } from '../src/models/index';
import { MongoServerWatchRepository } from '../src/repositories/server-watch.repository';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * The servers' health watchers' record against a real replica set: reports and rotations stamped with the database's
 * clock, a stale report left out, and the database's time answered even with nothing stored.
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/server-watch.persistence.test.ts
 */
const P = runPrefix('watch').replace(/_/g, '-').toLowerCase();
const self = { privateAddress: '10.10.0.2', publicAddress: '203.0.113.2', parts: ['shop' as const, 'api' as const] };

describe.runIf(hasMongoEnv())('MongoServerWatchRepository (integration, rs0)', () => {
	const repo = new MongoServerWatchRepository();

	beforeAll(async () => {
		await connectMongo();
		await ServerWatchModel.init();
	});

	afterAll(async () => {
		await ServerWatchModel.deleteMany({ _id: { $regex: `^(report|rotation):${P}` } });
		await disconnectMongo();
	});

	it('answers the database’s time even before anything is stored', async () => {
		await ServerWatchModel.deleteMany({ _id: { $regex: `^(report|rotation):${P}` } });
		const read = await repo.read(60_000);
		expect(read.at).toBeInstanceOf(Date);
		expect(Math.abs(read.at.getTime() - Date.now())).toBeLessThan(60_000);
	});

	it('keeps each watcher’s latest report, stamped with the database’s time', async () => {
		await repo.report(`${P}a`, self, [
			{ server: `${P}b`, ok: false, since: '2026-12-19T10:00:00.000Z', detail: 'no connection' },
		]);
		await repo.report(`${P}a`, self, [
			{ server: `${P}b`, ok: true, since: '2026-12-19T10:01:00.000Z', detail: '200' },
		]);
		await repo.report(`${P}b`, { privateAddress: null, publicAddress: null, parts: [] }, []);
		const read = await repo.read(60_000);
		const mine = read.reports.filter((report) => report.watcher.startsWith(P));
		expect(mine.map((report) => report.watcher)).toEqual([`${P}a`, `${P}b`]);
		expect(mine[0]).toMatchObject({ self, views: [{ server: `${P}b`, ok: true, detail: '200' }] });
		expect(Math.abs((mine[0]?.at.getTime() ?? 0) - read.at.getTime())).toBeLessThan(10_000);
	});

	it('leaves out reports older than asked, and keeps every rotation', async () => {
		await ServerWatchModel.collection.updateOne(
			{ _id: `report:${P}b` as never },
			{ $set: { at: new Date(Date.now() - 10 * 60_000) } },
		);
		await repo.setRotation(`${P}c`, 'out', `${P}a`);
		await repo.setRotation(`${P}c`, 'in', `${P}b`);
		const read = await repo.read(60_000);
		expect(read.reports.filter((report) => report.watcher.startsWith(P)).map((report) => report.watcher)).toEqual([
			`${P}a`,
		]);
		expect(read.rotations.filter((rotation) => rotation.server.startsWith(P))).toEqual([
			{ server: `${P}c`, state: 'in', by: `${P}b`, at: expect.any(Date) },
		]);
	});
});
