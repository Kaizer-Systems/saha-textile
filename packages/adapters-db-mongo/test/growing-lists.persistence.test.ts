import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import '../src/models/index';
import * as repositories from '../src/repositories/index';

import { hasMongoEnv } from './mongo-test-env';
import { LISTS } from './paged-lists';

/**
 * A page of a list that only grows is read in the list's own order from an index, never sorted in memory. Each list is
 * asked for by its repository, as a screen asks, among rows it holds and rows it doesn't; then MongoDB is asked how it
 * answers that very question on the indexes the models name.
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_growing_lists`;

type Row = Record<string, unknown>;
type Asked = { model: string; filter: Row; sort: Record<string, 1 | -1>; skip: number; limit: number };
type Repository = Record<string, (...asked: readonly unknown[]) => Promise<unknown>>;
type Plan = { stage?: string; [part: string]: unknown };

const stagesOf = (plan: unknown): string[] => {
	if (Array.isArray(plan)) return plan.flatMap(stagesOf);
	if (!plan || typeof plan !== 'object') return [];
	const { stage, ...parts } = plan as Plan;
	return [...(stage ? [stage] : []), ...Object.values(parts).flatMap(stagesOf)];
};

const put = (row: Row, path: string, value: unknown): void => {
	const keys = path.split('.');
	const last = keys.pop() as string;
	let at = row;
	for (const key of keys) at = (at[key] ??= {}) as Row;
	at[last] = value;
};

/** A value a condition lets through; undefined where any will do. */
const passing = (condition: unknown): unknown => {
	if (!condition || typeof condition !== 'object' || condition instanceof Date) return condition;
	const asked = condition as { $in?: unknown[]; $gte?: unknown; $lte?: unknown; $lt?: unknown; $ne?: unknown };
	return asked.$in?.[0] ?? asked.$gte ?? asked.$lte ?? asked.$lt ?? (asked.$ne === null ? 'given' : undefined);
};

/**
 * Two rows in three are the list's own; days and moments rise, five rows to each, so the id decides between them. A value
 * no two rows may share (a product's web address) rises with every row.
 */
const rowsFor = ({ model, filter, sort }: Asked): Row[] => {
	const { schema } = mongoose.model(model);
	const unique = schema.indexes().flatMap(([fields, options]) => (options?.unique ? Object.keys(fields) : []));
	return Array.from({ length: 900 }, (_, at) => {
		const row: Row = { _id: `row_${String((at * 7_919) % 900).padStart(4, '0')}` };
		for (const path of unique) put(row, path, `${path}_${at}`);
		for (const path of Object.keys(sort).filter((key) => key !== '_id')) {
			const step = unique.includes(path) ? at : Math.floor(at / 5);
			const moment = new Date(Date.UTC(2026, 3, 1 + step, 6));
			const type = schema.path(path)?.instance;
			put(row, path, type === 'Date' ? moment : type === 'Number' ? step : moment.toISOString().slice(0, 10));
		}
		if (at % 3)
			for (const [path, condition] of Object.entries(filter)) {
				const value = path.startsWith('$') || path in sort ? undefined : passing(condition);
				if (value !== undefined) put(row, path, value);
			}
		return row;
	});
};

describe.skipIf(!hasMongoEnv() || !ownDatabase)('the lists that only grow (integration, rs0)', () => {
	const asked: Asked[] = [];

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		const sends = mongoose.Query.prototype.exec;
		vi.spyOn(mongoose.Query.prototype, 'exec').mockImplementation(async function (
			this: mongoose.Query<unknown, unknown>,
		) {
			const { skip, sort, limit } = this.getOptions();
			const answer = await sends.call(this);
			// Read after it was sent: its values are then what MongoDB was given.
			if (skip !== undefined)
				asked.push({
					model: this.model.modelName,
					filter: this.getFilter(),
					sort: sort as Asked['sort'],
					skip,
					limit: limit as number,
				});
			return answer;
		});
	}, 60_000);
	afterAll(async () => {
		vi.restoreAllMocks();
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it.each(LISTS.filter(([, , , , grows]) => grows))(
		'%s: %s.%s comes from an index',
		async (_file, repository, method, given) => {
			const made = new (repositories as unknown as Record<string, new () => Repository>)[repository]!();
			asked.length = 0;
			await made[method]!(...given);
			expect(asked).toHaveLength(1);
			const [list] = asked as [Asked];
			const { collection } = mongoose.model(list.model);
			await mongoose.model(list.model).createIndexes();
			await collection.insertMany(rowsFor(list) as never);

			const found = collection
				.find(list.filter as never)
				.sort(list.sort)
				.skip(list.skip)
				.limit(list.limit);
			expect(await found.clone().toArray()).toHaveLength(list.limit);
			const { queryPlanner, executionStats } = await found.explain('executionStats');
			const steps = stagesOf(queryPlanner.winningPlan);
			expect(steps).toContain('IXSCAN');
			expect(steps).not.toContain('SORT');
			// It stops at the page's end: it never walks the whole list for one page.
			expect(executionStats.totalDocsExamined).toBeLessThan(200);
			await collection.deleteMany({});
		},
	);
});
