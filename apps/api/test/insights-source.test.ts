import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { InsightsSourceService } from '../src/insights/insights-source.service';

import { context, fakeRepo, principal } from './insights-fixtures';

/** The chart builder's returns, stock, purchases and running costs. */

const OWNER = principal(['insights.index', 'stock.cost', 'accounts.index']);
const NO_COST = principal(['insights.index']);
const q = (over: Record<string, unknown>) => ({ preset: 'last_30_days', compare: 'none', top: 12, ...over }) as never;
const service = (repo = fakeRepo()) => new InsightsSourceService(context(repo));
const fact = (over: Record<string, unknown> = {}) => ({
	day: '2026-11-10',
	path: ['k1', 'c1'],
	dims: { product: 'p1', supplier: 's1', location: 'l1' },
	attrs: { supplier: 'Das Textiles', location: 'Shop' },
	values: { stockPieces: 2, stockValue: 400, purchasePieces: 3, purchaseSpend: 900, runningCost: 5000 },
	...over,
});

describe('returns', () => {
	const cube = [
		{ key: 'damaged_on_arrival', split: null, amount: 3000, pieces: 2 },
		{ key: 'wrong_item', split: null, amount: 1000, pieces: 1 },
		{ key: null, split: null, amount: 500, pieces: 1 },
	];

	it('counts value or pieces returned by reason, biggest first, after bringing the summaries up to date', async () => {
		const repo = fakeRepo({ returnsCube: vi.fn(async () => cube) });
		const out = await service(repo).breakdown(
			OWNER,
			q({ source: 'returns', measure: 'returnedValue', dim: 'reason' }),
		);
		expect(out.rows.map((row) => [row.key, row.value])).toEqual([
			['damaged_on_arrival', 3000],
			['wrong_item', 1000],
			['null', 500],
		]);
		expect(out.total).toBe(4500);
		expect(out.measure).toBe('returnedValue');
		expect(repo.refreshState).toHaveBeenCalled();
		const pieces = await service(repo).breakdown(
			OWNER,
			q({ source: 'returns', measure: 'returnedPieces', dim: 'reason' }),
		);
		expect(pieces.rows.map((row) => row.value)).toEqual([2, 1, 1]);
	});

	it('splits, labels both ends and passes conditions to the slice', async () => {
		const repo = fakeRepo({
			returnsCube: vi.fn(async () => [
				{ key: 'p1', split: 'WB', amount: 10, pieces: 1 },
				{ key: 'p1', split: 'KA', amount: 20, pieces: 1 },
			]),
		});
		const conditions = { match: 'all', filters: [{ field: 'state', op: 'isNot', values: ['MH'] }] };
		const out = await service(repo).breakdown(
			OWNER,
			q({ source: 'returns', measure: 'returnedValue', dim: 'product', split: 'state', conditions }),
		);
		expect(out.rows.map((row) => [row.key, row.label, row.splitKey, row.splitLabel])).toEqual([
			['p1', { en: 'L:p1' }, 'KA', { en: 'L:KA' }],
			['p1', { en: 'L:p1' }, 'WB', { en: 'L:WB' }],
		]);
		expect(repo.returnsCube).toHaveBeenCalledWith(expect.objectContaining({ conditions }), 'product', 'state');
	});

	it('names a split with no name of its own by its key', async () => {
		const repo = fakeRepo({
			returnsCube: vi.fn(async () => [{ key: 'p1', split: 'unlabelled', amount: 1, pieces: 1 }]),
		});
		const out = await service(repo).breakdown(
			OWNER,
			q({ source: 'returns', measure: 'returnedValue', dim: 'product', split: 'state' }),
		);
		expect(out.rows[0]?.splitLabel).toBe('unlabelled');
	});

	it('keeps months in time order and gives a colour its swatch', async () => {
		const repo = fakeRepo({
			returnsCube: vi.fn(async () => [
				{ key: '2026-11', split: null, amount: 1, pieces: 1 },
				{ key: '2026-10', split: null, amount: 9, pieces: 1 },
			]),
		});
		const months = await service(repo).breakdown(
			OWNER,
			q({ source: 'returns', measure: 'returnedValue', dim: 'month' }),
		);
		expect(months.rows.map((row) => row.key)).toEqual(['2026-10', '2026-11']);
		const colours = await service(
			fakeRepo({
				returnsCube: vi.fn(async () => [
					{ key: 'red', split: null, amount: 2, pieces: 1 },
					{ key: 'black-green', split: null, amount: 1, pieces: 1 },
				]),
			}),
		).breakdown(OWNER, q({ source: 'returns', measure: 'returnedValue', dim: 'colour' }));
		expect(colours.rows.map((row) => [row.swatch, row.moreSwatches])).toEqual([
			['#b22222', undefined],
			['#000000', ['#2e7d32']],
		]);
	});
});

describe('stock', () => {
	it('adds pieces and value at cost by kind, ranked, with an age band and the top cut', async () => {
		const repo = fakeRepo({
			stockFacts: vi.fn(async () => [
				fact(),
				fact({ path: ['k2'], values: { stockPieces: 9, stockValue: 100 } }),
				fact({ path: [], day: null, values: { stockPieces: 1, stockValue: 1 } }),
			]),
		});
		const kinds = await service(repo).breakdown(
			OWNER,
			q({ source: 'stock', measure: 'stockPieces', dim: 'kind', top: 2 }),
		);
		expect(kinds.rows.map((row) => [row.key, row.value])).toEqual([
			['k2', 9],
			['k1', 2],
		]);
		expect(kinds.total).toBe(12);
		const ages = await service(repo).breakdown(
			OWNER,
			q({ source: 'stock', measure: 'stockValue', dim: 'ageBand' }),
		);
		expect(ages.rows.map((row) => row.key)).toEqual(['0_30', 'null']);
	});

	it('refuses value at cost without stock.cost, and conditions on a field it lacks', async () => {
		await expect(
			service().breakdown(NO_COST, q({ source: 'stock', measure: 'stockValue', dim: 'kind' })),
		).rejects.toBeInstanceOf(ForbiddenException);
		const bad = { match: 'all', filters: [{ field: 'state', op: 'is', values: ['WB'] }] };
		await expect(
			service().breakdown(OWNER, q({ source: 'stock', measure: 'stockPieces', dim: 'kind', conditions: bad })),
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('is narrowed by the filter bar fields stock is described by, and leaves out the rest', async () => {
		const repo = fakeRepo({
			stockFacts: vi.fn(async () => [
				fact({ dims: { product: 'p1', supplier: 's1', colour: 'red' } }),
				fact({ path: ['k2'], dims: { product: 'p2', supplier: 's1', colour: 'blue' } }),
				fact({ dims: { product: 'p3', supplier: 's2', colour: 'red' } }),
			]),
		});
		const out = await service(repo).breakdown(
			OWNER,
			q({
				source: 'stock',
				measure: 'stockPieces',
				dim: 'product',
				kind: 'k1',
				state: 'WB',
				exclude: ['supplier:s2', 'state:KA'],
			}),
		);
		expect(out.rows.map((row) => row.key)).toEqual(['p1']);
		expect(repo.stockFacts).toHaveBeenCalledWith({ fabric: 'fabric', colour: 'colour', occasion: null });
		const red = await service(repo).breakdown(
			OWNER,
			q({ source: 'stock', measure: 'stockPieces', dim: 'product', colour: 'red' }),
		);
		expect(red.rows.map((row) => row.key)).toEqual(['p1', 'p3']);
	});

	it('applies conditions on age', async () => {
		const repo = fakeRepo({ stockFacts: vi.fn(async () => [fact(), fact({ day: '2025-01-01' })]) });
		const conditions = { match: 'all', filters: [{ field: 'ageDays', op: 'gt', values: ['365'] }] };
		const out = await service(repo).breakdown(
			OWNER,
			q({ source: 'stock', measure: 'stockPieces', dim: 'supplier', conditions }),
		);
		expect(out.total).toBe(2);
		expect(out.rows[0]?.label).toEqual({ en: 'L:s1' });
	});
});

describe('purchases', () => {
	it('adds spend by month in time order and by supplier, read for the dates asked', async () => {
		const repo = fakeRepo({
			purchaseFacts: vi.fn(async () => [
				fact(),
				fact({ day: '2026-10-05', values: { purchaseSpend: 100, purchasePieces: 1 } }),
			]),
		});
		const out = await service(repo).breakdown(
			OWNER,
			q({ source: 'purchases', measure: 'purchaseSpend', dim: 'month' }),
		);
		expect(out.rows.map((row) => [row.key, row.value])).toEqual([
			['2026-10', 100],
			['2026-11', 900],
		]);
		expect(repo.purchaseFacts).toHaveBeenCalledWith(
			{ from: '2026-10-31', to: '2026-11-29' },
			{ fabric: 'fabric', colour: 'colour', occasion: null },
		);
		const pieces = await service(repo).breakdown(
			OWNER,
			q({ source: 'purchases', measure: 'purchasePieces', dim: 'supplier', split: 'kind' }),
		);
		expect(pieces.rows[0]).toMatchObject({ key: 's1', splitKey: 'k1' });
		await expect(
			service(repo).breakdown(NO_COST, q({ source: 'purchases', measure: 'purchaseSpend', dim: 'month' })),
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(
			(
				await service(repo).breakdown(
					NO_COST,
					q({ source: 'purchases', measure: 'purchasePieces', dim: 'month' }),
				)
			).total,
		).toBe(4);
	});
});

describe('running costs', () => {
	const costs = [
		fact({
			day: '2026-11-01',
			dims: { ledger: 'l1', ledgerGroup: 'g1' },
			attrs: { systemKey: null },
			values: { runningCost: 5000 },
		}),
		fact({
			day: '2026-11-01',
			dims: { ledger: 'l2', ledgerGroup: 'g1' },
			attrs: { systemKey: 'rent' },
			values: { runningCost: 700 },
		}),
		fact({
			day: '2026-11-01',
			dims: { ledger: 'l3', ledgerGroup: 'g2' },
			attrs: { systemKey: 'courier_charges' },
			values: { runningCost: 900 },
		}),
	];

	it('leaves out what the Money tab names on its own and needs the books', async () => {
		const repo = fakeRepo({ costFacts: vi.fn(async () => costs) });
		const out = await service(repo).breakdown(
			OWNER,
			q({ source: 'costs', measure: 'runningCost', dim: 'ledgerGroup' }),
		);
		expect(out.rows.map((row) => [row.key, row.value])).toEqual([['g1', 5700]]);
		// The books know nothing of kinds or States, so the filter bar leaves them as they are.
		const filtered = await service(repo).breakdown(
			OWNER,
			q({ source: 'costs', measure: 'runningCost', dim: 'ledgerGroup', kind: 'k1', exclude: ['kind:k2'] }),
		);
		expect(filtered.total).toBe(5700);
		await expect(
			service(repo).breakdown(
				principal(['insights.index', 'stock.cost']),
				q({ source: 'costs', measure: 'runningCost', dim: 'month' }),
			),
		).rejects.toBeInstanceOf(ForbiddenException);
	});
});
