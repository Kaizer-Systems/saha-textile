import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { reconcileIndexes } from '../src/migrations/reconcile-indexes';
import { AuditLogModel } from '../src/models/index';
import { MongoAuditLogRepository } from '../src/repositories/governance.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * A page of the audit trail is read in its own order from an index, never sorted in memory: the trail only grows. Each
 * list is sent by the repository here and MongoDB is asked how it answers it, on the indexes the release step builds.
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_audit_order`;

type Plan = { stage?: string; [part: string]: unknown };
const stagesOf = (plan: unknown): string[] => {
	if (Array.isArray(plan)) return plan.flatMap(stagesOf);
	if (!plan || typeof plan !== 'object') return [];
	const { stage, ...parts } = plan as Plan;
	return [...(stage ? [stage] : []), ...Object.values(parts).flatMap(stagesOf)];
};

const ROWS = 4_000;
const LISTS = {
	'the whole trail': {},
	'one person’s': { actorUserId: 'adm_3' },
	'one record’s': { entityType: 'order', entityId: 'e_5' },
	'one action’s': { action: 'order.edit' },
	'one person’s in a month': {
		actorUserId: 'adm_3',
		from: '2026-12-01T00:00:00.000Z',
		to: '2026-12-02T00:00:00.000Z',
	},
	'a month’s': { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' },
	'a module’s': { module: 'order' },
	'one kind of record’s': { entityType: 'order' },
} as const;

describe.skipIf(!hasMongoEnv() || !ownDatabase)('the order of the audit trail (integration, rs0)', () => {
	const trail = new MongoAuditLogRepository();
	/** What the repository sends for a list, and the steps MongoDB takes for it. */
	const stepsOf = async (query: object) => {
		let options: Record<string, never> = {};
		let filter: object = {};
		mongoose.set('debug', (_name: string, method: string, asked: object, sent: Record<string, never>) => {
			if (method === 'find') [filter, options] = [asked, sent];
		});
		const { items } = await trail.list({ page: 3, pageSize: 25, ...query } as never);
		mongoose.set('debug', false);
		expect(items.length).toBeGreaterThan(0);
		const { queryPlanner } = await AuditLogModel.collection
			.find(filter as never)
			.sort(options.sort as never)
			.skip(options.skip as never)
			.limit(options.limit as never)
			.explain('queryPlanner');
		return stagesOf(queryPlanner.winningPlan);
	};

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		// A database made before: its indexes end at the time.
		await AuditLogModel.collection.createIndexes([
			{ key: { actorUserId: 1, createdAt: -1 } },
			{ key: { entityType: 1, entityId: 1, createdAt: -1 } },
			{ key: { action: 1, createdAt: -1 } },
		]);
		await AuditLogModel.collection.insertMany(
			Array.from({ length: ROWS }, (_, at) => ({
				_id: `aud_${String((at * 7_919) % ROWS).padStart(5, '0')}`,
				actorUserId: `adm_${at % 7}`,
				action: ['order.edit', 'order.view', 'stock.edit'][at % 3],
				entityType: at % 2 ? 'order' : 'stock',
				entityId: `e_${at % 11}`,
				severity: 'info',
				audience: 'admin',
				retentionTier: 'catalog_admin',
				// Ten entries in each moment.
				createdAt: new Date(Date.UTC(2026, 11, 1, 0, Math.floor(at / 10))),
			})) as never,
		);
	}, 60_000);
	afterAll(async () => {
		mongoose.set('debug', false);
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('was sorted in memory on the indexes that ended at the time', async () => {
		expect(await stepsOf(LISTS['one person’s'])).toContain('SORT');
		expect(await stepsOf(LISTS['the whole trail'])).toContain('SORT');
	});

	it('comes from an index for every list, once the release step has rebuilt them', async () => {
		const { entries } = await reconcileIndexes([AuditLogModel as never]);
		expect(entries[0]?.dropped).toHaveLength(3);
		for (const [name, query] of Object.entries(LISTS)) {
			const steps = await stepsOf(query);
			expect(steps, name).toContain('IXSCAN');
			expect(steps, name).not.toContain('SORT');
			expect(steps, name).not.toContain('COLLSCAN');
		}
		// Aligned: the next release changes nothing.
		expect((await reconcileIndexes([AuditLogModel as never], { dryRun: true })).entries[0]?.alreadyAligned).toBe(
			true,
		);
	});
});
