import { describe, expect, it, vi } from 'vitest';

import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { StockCountsController } from '../src/purchasing/stock.controller';

/**
 * "Done counting" (audit 2 S-10): the reviewer is shown the differences as they stand now, as Approve will post them,
 * not the stored lines, whose differences are worked out only when read.
 */

const reviewer = { userId: 'adm_1', permissions: ['stock_count.post', 'stock.cost'] } as never;
/** Five expected, four counted: one short, which the stored line doesn't hold yet. */
const stored = {
	id: 'sc_1',
	number: 'SC/26-27/000001',
	label: 'Rack 3',
	scope: { kind: 'all', categoryIds: [], variantIds: [] },
	locationId: null,
	blind: true,
	counterIds: [],
	counterNames: [],
	status: 'counting',
	startedAt: '2026-11-24T04:00:00.000Z',
	startedBy: 'adm_1',
	lines: [
		{
			variantId: 'v1',
			productId: 'p1',
			sku: 'SAR-1',
			title: 'Baluchari saree',
			optionsLabel: 'maroon',
			imageUrl: null,
			soldBy: 'piece',
			atStart: 5,
			soldDuring: 0,
			expected: 5,
			counted: 4,
			difference: null,
			valueINR: null,
			note: null,
			countedBy: 'adm_2',
			countedAt: '2026-11-24T05:00:00.000Z',
			recount: false,
		},
	],
	totals: { skus: 1, counted: 1, differences: 0 },
	postedAt: null,
	postedBy: null,
	approvalRequestId: null,
	updatedBy: null,
	version: 2,
};

function build() {
	let current: Record<string, unknown> = stored;
	const counts = {
		findById: vi.fn(async () => current),
		save: vi.fn(async (next: Record<string, unknown>, version: number | null) => {
			current = { ...next, version: (version ?? 0) + 1 };
			return (version ?? 0) + 1;
		}),
	};
	const stock = {
		movedSince: vi.fn(async () => new Map()),
		openLayers: vi.fn(async () => [{ variantId: 'v1', remaining: 5, costINR: 1_000, receivedAt: '2026-04-01' }]),
	};
	const support = {
		record: vi.fn(async () => undefined),
		nameOf: async () => 'Rina',
		guardStale: async <T>(work: () => Promise<T>) => work(),
		inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }),
	};
	const writer = { layersAt: async <T>(layers: readonly T[]) => [...layers], placeOf: async () => null };
	const service = new StockCountsService(
		counts as never,
		stock as never,
		{} as never,
		{} as never,
		writer as never,
		support as never,
	);
	return { service, counts, stock };
}

describe('Done counting (S-10)', () => {
	it('shows the reviewer the difference as Approve will post it', async () => {
		const { service, stock } = build();
		const done = await service.finish('sc_1', 'adm_1', reviewer);
		expect(done).toMatchObject({ status: 'review', version: 3 });
		expect(done.lines[0]).toMatchObject({ expected: 5, counted: 4, difference: -1 });
		expect(done.totals.differences).toBe(1);
		expect(stock.movedSince).toHaveBeenCalled();
	});

	it('hands the person to the service from the route', async () => {
		const counts = { finish: vi.fn(async (...args: unknown[]) => args) };
		const controller = new StockCountsController(counts as never, {} as never);
		expect(await controller.finish('sc_1', {}, reviewer)).toEqual(['sc_1', 'adm_1', reviewer, {}]);
	});

	it('hands the lines sent back, and who sends them, to the service from the route', async () => {
		const counts = { recount: vi.fn(async (...args: unknown[]) => args) };
		const controller = new StockCountsController(counts as never, {} as never);
		expect(await controller.recount('sc_1', { variantIds: ['v1'] }, reviewer)).toEqual([
			'sc_1',
			['v1'],
			'adm_1',
			reviewer,
		]);
	});
});

describe('saving a counted line again (audit 2 A-64, review P4)', () => {
	const counter = { userId: 'adm_3', permissions: [] } as never;

	it('keeps when and by whom it was counted for the same figure or a note, and moves both for a changed figure', async () => {
		const { service, counts } = build();
		await service.enter('sc_1', { lines: [{ variantId: 'v1', counted: 4, note: 'behind the rack' }] }, counter);
		const kept = counts.save.mock.calls[0]?.[0] as { lines: Record<string, unknown>[] };
		expect(kept.lines[0]).toMatchObject({
			counted: 4,
			note: 'behind the rack',
			countedBy: 'adm_2',
			countedAt: '2026-11-24T05:00:00.000Z',
		});
		await service.enter('sc_1', { lines: [{ variantId: 'v1', counted: 3, note: null }] }, counter);
		const moved = counts.save.mock.calls[1]?.[0] as { lines: Record<string, unknown>[] };
		expect(moved.lines[0]).toMatchObject({ counted: 3, countedBy: 'adm_3' });
		expect(moved.lines[0]?.['countedAt']).not.toBe('2026-11-24T05:00:00.000Z');
	});
});
