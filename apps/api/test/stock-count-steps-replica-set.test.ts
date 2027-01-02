import { randomUUID } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import {
	AuditLogModel,
	MongoAuditLogRepository,
	MongoStockCountRepository,
	MongoStockReadRepository,
	MongoTransactionManager,
	StockCountModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { AuditLog, type StockCount } from '@saha-textile/contracts';
import { StaleVersionError, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('count_problem_', 'pur_problem_');

/**
 * "None found for the rest", Counting done and Count again (SB-04), on the real replica set, with each "copy" of the API
 * its own service: pressed twice at the same moment each is done and logged once; stopped between the save and its log
 * line it leaves nothing behind; and a figure somebody else saves at that moment is never lost.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_it_count_steps_test pnpm --filter @saha-textile/api exec vitest run test/stock-count-steps-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_count_steps_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const reasonOf = (error: unknown) =>
	JSON.stringify((error as { response?: unknown } | null)?.response ?? String(error));
const MITA = { userId: 'adm_1', permissions: ['stock_count.post'] } as never;
const WHY = { reason: 'Top shelf sealed' };

describe.skipIf(!hasMongoEnv())('the steps of a stock count, on the replica set', () => {
	/** One API copy; `stops`: it goes down after the count is saved and before its log line is. */
	const copy = (stops = false) => {
		const tx = new MongoTransactionManager();
		const log = new MongoAuditLogRepository();
		const support = {
			nameOf: async () => 'Mita',
			record: async (
				entry: { actor: string | null; action: string; entityId: string; text: string },
				context: TransactionContext,
			) => {
				if (stops) throw new Error('the server stopped');
				await log.append(
					AuditLog.parse({
						id: `audit_${randomUUID()}`,
						actorUserId: entry.actor,
						audience: 'admin',
						action: entry.action,
						entityType: 'stock_count',
						entityId: entry.entityId,
						severity: 'info',
						retentionTier: 'financial_security',
						diffs: [],
						metadata: { text: entry.text },
						targetUserId: null,
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: new Date().toISOString(),
					}),
					context,
				);
			},
			inTransaction: <T>(work: (context: TransactionContext) => Promise<T>) => tx.withTransaction(work),
			guardStale: async <T>(work: () => Promise<T>) => {
				try {
					return await work();
				} catch (error) {
					if (error instanceof StaleVersionError) throw new ConflictException('stale_version');
					throw error;
				}
			},
			staleConflict: async () => new ConflictException('stale_version'),
		};
		return new StockCountsService(
			new MongoStockCountRepository(),
			new MongoStockReadRepository(),
			{} as never,
			{} as never,
			{ layersAt: async (layers: unknown) => layers } as never,
			support as never,
		);
	};
	const saved = async () => (await new MongoStockCountRepository().findById('sc_1')) as StockCount;
	const logged = async () => (await AuditLogModel.find({}).lean().exec()).map((row) => row.action);
	const figures = async () => (await saved()).lines.map((line) => line.counted);

	/** Three items: one in stock and counted, two the books have nothing of and nobody counted. */
	const line = (variantId: string, atStart: number, counted: number | null) => ({
		variantId,
		productId: variantId.replace('v_', 'p_'),
		sku: variantId,
		title: variantId,
		optionsLabel: '',
		imageUrl: null,
		soldBy: 'piece',
		atStart,
		counted,
		note: null,
		countedBy: counted === null ? null : 'adm_2',
		countedAt: counted === null ? null : new Date().toISOString(),
		recount: false,
	});
	const count = (over: object = {}) =>
		StockCountModel.collection.insertOne({
			_id: 'sc_1',
			number: 'SC/26-27/000001',
			label: 'Rack 3',
			scope: { kind: 'skus', categoryIds: [], variantIds: ['v_a', 'v_b', 'v_c'] },
			locationId: null,
			blind: false,
			counterIds: [],
			counterNames: ['Asha'],
			status: 'counting',
			startedAt: new Date(Date.now() - 60_000).toISOString(),
			startedBy: 'adm_2',
			lines: [line('v_a', 10, 10), line('v_b', 0, null), line('v_c', 0, null)],
			totals: {},
			version: 1,
			...over,
		} as never);

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		await StockCountModel.syncIndexes();
		// A transaction cannot make a collection while another one does: both exist before the races.
		await AuditLogModel.createCollection();
	});
	beforeEach(async () => {
		await StockCountModel.deleteMany({});
		await AuditLogModel.deleteMany({});
	});
	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	const steps = [
		{
			name: 'None found for the rest',
			action: 'stock.count.none_found',
			before: {},
			run: (api: StockCountsService) => api.confirmZeroLines('sc_1', MITA),
			again: /no_empty_lines|stale_version/,
			done: (now: StockCount) => {
				expect(now.lines.map((row) => row.counted)).toEqual([10, 0, 0]);
				expect(now.zeroLinesConfirmed).toMatchObject({ lines: 2, byName: 'Mita' });
			},
		},
		{
			name: 'Counting done',
			action: 'stock.count.review',
			before: {},
			run: (api: StockCountsService) => api.finish('sc_1', 'adm_1', MITA, WHY),
			again: /count_not_open|stale_version/,
			done: (now: StockCount) => {
				expect(now).toMatchObject({ status: 'review', uncountedReason: WHY.reason });
				expect(now.uncountedGiven).toMatchObject({ byName: 'Mita', lines: 2 });
			},
		},
		{
			name: 'Count again',
			action: 'stock.count.recount',
			before: { status: 'review' },
			run: (api: StockCountsService) => api.recount('sc_1', ['v_a'], 'adm_1', MITA),
			again: /count_send_back_review_only|stale_version/,
			done: (now: StockCount) => {
				expect(now.status).toBe('counting');
				expect(now.lines[0]).toMatchObject({ counted: null, recount: true });
			},
		},
	];

	it.each(steps)('$name pressed three times at the same moment is done and logged once', async (step) => {
		await count(step.before);
		const runs = await raceAtOnce(3, () => step.run(copy()));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		for (const run of runs) if (!run.ok) expect(reasonOf(run.error)).toMatch(step.again);
		const now = await saved();
		step.done(now);
		expect([now.version, await logged()]).toEqual([2, [step.action]]);
	});

	it.each(steps)(
		'$name stopped before its log line leaves the count as it was, and can be pressed again',
		async (step) => {
			await count(step.before);
			const before = await saved();
			await expect(step.run(copy(true))).rejects.toThrow('the server stopped');
			expect([await saved(), await logged()]).toEqual([before, []]);
			await step.run(copy());
			step.done(await saved());
			expect(await logged()).toEqual([step.action]);
		},
	);

	it('never loses a figure somebody else saves at the same moment', async () => {
		const entry = { lines: [{ variantId: 'v_b', counted: 3, note: 'behind the rack' }] };
		for (const step of steps.slice(0, 2)) {
			for (let round = 0; round < 5; round += 1) {
				await StockCountModel.deleteMany({});
				await count();
				const [pressed, entered] = await raceAtOnce(2, (index) =>
					index === 0 ? step.run(copy()) : copy().enter('sc_1', entry, MITA),
				);
				// Whichever went first: a saved figure stands, and one that came too late is refused, not dropped in silence.
				if (entered?.ok) expect((await figures())[1]).toBe(3);
				else expect(reasonOf(entered?.ok ? null : entered?.error)).toMatch(/count_not_open|stale_version/);
				if (!pressed?.ok) expect(reasonOf(pressed?.ok ? null : pressed?.error)).toMatch(step.again);
			}
		}
	});
});
