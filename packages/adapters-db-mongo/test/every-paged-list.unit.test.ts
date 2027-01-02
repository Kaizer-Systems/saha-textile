import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import * as models from '../src/models/index';
import * as repositories from '../src/repositories/index';

import { LISTS, PAGE } from './paged-lists';

/**
 * A list read page by page needs one order to its very end: rows that share a moment, a day or a name stand by their id.
 * Without it MongoDB may answer them in another order for each page, and a row is on two pages while its neighbour is on
 * none. A list that only grows also needs an index that holds that whole order, or every page of it is sorted in memory.
 *
 * Every repository method that skips rows is called here and what it sends is read; no database is needed. A new one is
 * added to `paged-lists.ts`, or the last test says which file it is in.
 */
type Order = Record<string, number>;
type Sent = { model: string; filter: Record<string, unknown>; sort: Order };
type Repository = Record<string, (...asked: readonly unknown[]) => Promise<unknown>>;

/** Sorted by something each row has alone: no id is needed after it. */
const ALONE = new Set([
	'GovCorrection.number',
	'Coupon.code',
	// A row's place in its file, and the file is chosen.
	'FileImportRow.row',
	// One row for a variant at a location, and the location is chosen.
	'LocationStock.variantId',
	'Product.slug',
	'ProductVariant.sku',
	'PettyExpense.number',
	// The papers that print a detail: the paper's own record, after its day and its number.
	'IssuedNumber.record',
]);

/** Reads that money, stock or a choice is worked out from: all of it, never the first so many rows without a word. */
const WHOLE: readonly [repository: string, method: string, asked: unknown[], model: string][] = [
	['MongoOrderPaymentRepository', 'listGatewayReceived', ['2026-04-01', '2027-03-31'], 'Payment'],
	['MongoOrderPaymentRepository', 'listCardReceived', ['2026-12-01', '2026-12-31'], 'Payment'],
	['MongoOrderPaymentRepository', 'listMarkedReceived', ['2026-04-01', '2027-03-31'], 'Payment'],
	['MongoCouponRepository', 'listUsable', ['admin', new Date(0)], 'Coupon'],
	['MongoGeneralLedgerRepository', 'listDrafts', [], 'VoucherDraft'],
	['MongoSettlementRepository', 'feeInvoices', [], 'FeeInvoice'],
	// The products a search finds, whose stock the list then holds.
	['MongoStockReadRepository', 'list', [{ ...PAGE, filter: 'all', q: 'saree' }], 'Product'],
];

const sent: Sent[] = [];
/** Every read, its model and the most rows it asks for. */
const reads: { model: string; limit: number | undefined }[] = [];

/** The order that stands before a `$skip`, wherever in the pipeline it is. */
const ordersIn = (stages: unknown): Order[] => {
	if (!stages || typeof stages !== 'object') return [];
	if (!Array.isArray(stages)) return Object.values(stages).flatMap(ordersIn);
	const at = stages.findIndex((stage) => typeof stage === 'object' && stage !== null && '$skip' in stage);
	const before = stages.slice(0, Math.max(at, 0)).findLast((stage) => '$sort' in stage);
	return [...(at < 0 ? [] : [(before?.$sort ?? {}) as Order]), ...stages.flatMap(ordersIn)];
};

/** Whether a page comes from an index in the list's own order: what is asked for exactly, then the order, to its end. */
const heldByAnIndex = ({ model, filter, sort }: Sent): boolean => {
	const exact = (key: string) => {
		const asked = filter[key];
		if (asked === undefined || asked instanceof RegExp) return false;
		return asked === null || typeof asked !== 'object' || Array.isArray((asked as { $in?: unknown }).$in);
	};
	const order = Object.entries(sort);
	return mongoose
		.model(model)
		.schema.indexes()
		.filter(([, options]) => !options?.partialFilterExpression && !options?.sparse)
		.some(([fields]) => {
			const keys = Object.entries(fields as Order);
			while (keys.length > order.length && exact(keys[0]![0])) keys.shift();
			const turned = keys[0]?.[1] === order[0]?.[1] ? 1 : -1;
			return order.every(([key, way], at) => keys[at]?.[0] === key && keys[at][1] * turned === way);
		});
};

const send = async ([, repository, method, asked]: (typeof LISTS)[number]): Promise<Sent[]> => {
	sent.length = 0;
	const made = new (repositories as unknown as Record<string, new () => Repository>)[repository]!();
	// Only what is sent matters: an empty answer is more than some of them can read.
	await made[method]!(...asked).catch(() => undefined);
	return sent.filter(({ sort }) => sort);
};

describe('every list that is read page by page', () => {
	beforeAll(() => {
		vi.spyOn(mongoose.Query.prototype, 'exec').mockImplementation(async function (
			this: mongoose.Query<unknown, unknown>,
		) {
			const { skip, sort, limit } = this.getOptions();
			reads.push({ model: this.model.modelName, limit });
			if (skip !== undefined)
				sent.push({ model: this.model.modelName, filter: this.getFilter(), sort: (sort ?? {}) as Order });
			return (this as unknown as { op: string }).op === 'find' ? [] : 0;
		});
		vi.spyOn(mongoose.Aggregate.prototype, 'exec').mockImplementation(async function (
			this: mongoose.Aggregate<unknown[]>,
		) {
			for (const sort of ordersIn(this.pipeline()))
				sent.push({ model: this.model().modelName, filter: {}, sort });
			return [];
		});
		// The day book asks the collection itself.
		vi.spyOn(Object.getPrototypeOf(models.TaxInvoiceModel.collection), 'aggregate').mockImplementation(((
			pipeline: unknown[],
		) => {
			for (const sort of ordersIn(pipeline)) sent.push({ model: 'TaxInvoice', filter: {}, sort });
			return { toArray: async () => [] };
		}) as never);
		// The rows of a file that is coming in stand in a collection of its own, which no model has; it is gone once they count.
		vi.spyOn(Object.getPrototypeOf(models.FileImportModel.collection), 'find').mockImplementation(function (
			this: { name: string },
			filter: Record<string, unknown>,
		) {
			const stands = this.name.endsWith('coming_in');
			const asked: Sent = { model: this.name, filter, sort: {} };
			const rows: Record<string, (order: Order) => unknown> = {
				sort: (order) => {
					asked.sort = order;
					return rows;
				},
				skip: () => {
					if (stands) sent.push(asked);
					return rows;
				},
				limit: () => rows,
				toArray: async () => (stands ? [{}] : []),
			};
			return rows;
		} as never);
	});
	afterAll(() => vi.restoreAllMocks());

	it.each(LISTS)('%s: %s.%s has one order to its end', async (...list) => {
		const asked = await send(list);
		expect(asked).toHaveLength(1);
		const [{ model, sort }] = asked as [Sent];
		const last = Object.keys(sort).at(-1);
		expect(last === '_id' || ALONE.has(`${model}.${last}`), `${model} by ${JSON.stringify(sort)}`).toBe(true);
	});

	it.each(LISTS.filter(([, , , , grows]) => grows))('%s: %s.%s is read from an index', async (...list) => {
		const [asked] = (await send(list)) as [Sent];
		expect(heldByAnIndex(asked), `${asked.model} by ${JSON.stringify(asked.sort)}`).toBe(true);
	});

	it.each(WHOLE)('%s.%s reads every row it is asked for', async (repository, method, asked, model) => {
		reads.length = 0;
		const made = new (repositories as unknown as Record<string, new () => Repository>)[repository]!();
		await made[method]!(...asked).catch(() => undefined);
		expect(reads.filter((read) => read.model === model)).toEqual([{ model, limit: undefined }]);
	});

	it('is in the table above', () => {
		const folder = join(__dirname, '../src/repositories');
		const skips = readdirSync(folder)
			.map((file) => [file.replace('.ts', ''), readFileSync(join(folder, file), 'utf8')] as const)
			.map(([file, source]) => [file, source.match(/\.skip\(|\$skip:/g)?.length ?? 0] as const)
			.filter(([, found]) => found);
		const listed = new Map<string, number>();
		// A helper that serves two lists skips in one place.
		for (const [file] of LISTS) if (!file.includes(',')) listed.set(file, (listed.get(file) ?? 0) + 1);
		expect(Object.fromEntries(listed)).toEqual(Object.fromEntries(skips));
	});
});
