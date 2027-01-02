import { describe, expect, it, vi } from 'vitest';

import { drainStockMoved, type BundleStockSyncDeps } from '../src/catalog/bundle-stock-sync';
import { SEARCH_OUTBOX_BATCH } from '../src/catalog/search-sync';

/** Sets worked out again after a piece's stock moved. `sets` says which sets hold each product. */
function setUp(waiting: string[], sets: Record<string, string[]>) {
	const queue = [...waiting];
	const deps = {
		queue: {
			stockMoved: vi.fn(async (limit: number, after?: string) =>
				queue
					.slice(after === undefined ? 0 : waiting.indexOf(after) + 1)
					.slice(0, limit)
					.map((productId) => ({ productId, leftCategoryIds: [`left_by_${productId}`] })),
			),
			endStockMoved: vi.fn(async (_entry: { productId: string }) => undefined),
		},
		prepare: vi.fn(async () => undefined),
		setsOf: vi.fn(async (productId: string, _leftCategoryIds: readonly string[]) => sets[productId] ?? []),
		refreshSet: vi.fn(async (_setId: string) => undefined),
		queueSearch: vi.fn(async (_setIds: readonly string[]) => undefined),
	};
	return { deps, drain: (batch?: number) => drainStockMoved(deps as unknown as BundleStockSyncDeps, batch) };
}
const ended = (deps: ReturnType<typeof setUp>['deps']) =>
	deps.queue.endStockMoved.mock.calls.map(([entry]) => entry.productId);

describe('sets whose pieces’ stock moved', () => {
	it('does nothing, and prepares nothing, with no move waiting', async () => {
		const { deps, drain } = setUp([], {});
		await expect(drain()).resolves.toEqual({ pieces: 0, sets: 0, failed: [] });
		expect(deps.queue.stockMoved).toHaveBeenCalledWith(SEARCH_OUTBOX_BATCH, undefined);
		expect(deps.prepare).not.toHaveBeenCalled();
	});

	it('works out each set once a batch, queues its search entry and then ends the move', async () => {
		const { deps, drain } = setUp(['p1', 'p2', 'p3'], { p1: ['s1', 's2'], p2: ['s2'], p3: [] });
		await expect(drain()).resolves.toEqual({ pieces: 3, sets: 2, failed: [] });
		expect(deps.prepare).toHaveBeenCalledOnce();
		expect(deps.setsOf.mock.calls.slice(0, 2)).toEqual([
			['p1', ['left_by_p1']],
			['p2', ['left_by_p2']],
		]);
		expect(deps.refreshSet.mock.calls).toEqual([['s1'], ['s2']]);
		expect(deps.queueSearch.mock.calls).toEqual([[['s1', 's2']], [['s2']], [[]]]);
		expect(ended(deps)).toEqual(['p1', 'p2', 'p3']);
	});

	it('goes on batch by batch, working a set out again for a later batch’s move', async () => {
		const { deps, drain } = setUp(['p1', 'p2', 'p3'], { p1: ['s1'], p2: ['s1'], p3: ['s1'] });
		await expect(drain(2)).resolves.toEqual({ pieces: 3, sets: 2, failed: [] });
		expect(deps.queue.stockMoved.mock.calls).toEqual([
			[2, undefined],
			[2, 'p2'],
			[2, 'p3'],
		]);
		expect(deps.prepare).toHaveBeenCalledOnce();
	});

	it('leaves a product whose sets could not be worked out for the next pass, and holds up no other', async () => {
		const { deps, drain } = setUp(['p1', 'p2', 'p3'], { p1: ['s1'], p2: ['s2'], p3: ['s3'] });
		deps.refreshSet.mockRejectedValueOnce(new Error('changed meanwhile'));
		deps.queueSearch.mockRejectedValueOnce('no answer');
		await expect(drain()).resolves.toEqual({
			pieces: 1,
			sets: 2,
			failed: [
				{ productId: 'p1', error: 'changed meanwhile' },
				{ productId: 'p2', error: 'no answer' },
			],
		});
		expect(ended(deps)).toEqual(['p3']);
	});
});
