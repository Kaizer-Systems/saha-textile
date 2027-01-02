import { describe, expect, it, vi } from 'vitest';

import { insightWeekId, weeklyBadges } from '../src/catalog/weekly-badges';
import { runWeeklyInsight, type WeeklyInsightDeps } from '../src/catalog/weekly-insight';
import type { PurchasedOrder } from '../src/ports/order.repository';

const now = new Date('2026-11-06T12:00:00.000Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

function run(orders: readonly PurchasedOrder[]) {
	const setInsightBadges = vi.fn(async (_badges: { bestseller: string[]; trending: string[] }) => undefined);
	const replaceFromInsightSet = vi.fn(
		async (input: { relations: readonly { sourceProductId: string; targetId: string; rank: number }[] }) =>
			input.relations.length,
	);
	const save = vi.fn(async (set: unknown) => set);
	async function* eachPurchased() {
		yield* orders;
	}
	const deps = {
		orders: { eachPurchased },
		products: { setInsightBadges },
		relations: { replaceFromInsightSet },
		insightSets: { save },
		transactions: { withTransaction: (work: (context: unknown) => unknown) => work({}) },
		now: () => now,
	} as unknown as WeeklyInsightDeps;
	return { result: runWeeklyInsight(deps), setInsightBadges, replaceFromInsightSet, save };
}

describe('the weekly insight job', () => {
	it('counts units, not orders, and treats recent sales as trending', async () => {
		const job = run([
			{ placedAt: daysAgo(90), lines: [{ productId: 'old', quantity: 5 }] },
			{ placedAt: daysAgo(2), lines: [{ productId: 'new', quantity: 1 }] },
		]);
		await job.result;

		expect(job.setInsightBadges).toHaveBeenCalledWith({ bestseller: ['old', 'new'], trending: [] });
	});

	it('saves relations for products bought together, and the set behind them', async () => {
		const job = run([
			{
				placedAt: daysAgo(1),
				lines: [
					{ productId: 'a', quantity: 1 },
					{ productId: 'b', quantity: 1 },
				],
			},
		]);
		const result = await job.result;

		expect(result).toEqual({ insightSetId: insightWeekId(now), relations: 4 });
		expect(job.save).toHaveBeenCalledWith(
			expect.objectContaining({ id: insightWeekId(now), generatedAt: now.toISOString(), relations: 4 }),
		);
	});

	it('clears the badges when there are no orders', async () => {
		const job = run([]);
		await job.result;

		expect(job.setInsightBadges).toHaveBeenCalledWith({ bestseller: [], trending: [] });
	});
});

/** How the job worked it out until 31 Dec 2026, from every order held at once. */
function heldAtOnce(orders: readonly PurchasedOrder[]) {
	const units = (of: readonly PurchasedOrder[]) => {
		const sold = new Map<string, number>();
		for (const line of of.flatMap((order) => order.lines))
			sold.set(line.productId, (sold.get(line.productId) ?? 0) + line.quantity);
		return [...sold].map(([productId, count]) => ({ productId, units: count }));
	};
	const since = now.getTime() - 30 * 86_400_000;
	const pairs = new Map<string, { sourceProductId: string; targetId: string; count: number }>();
	for (const order of orders) {
		const ids = [...new Set(order.lines.map((line) => line.productId))].sort();
		for (const sourceProductId of ids)
			for (const targetId of ids) {
				if (sourceProductId === targetId) continue;
				const key = `${sourceProductId}>${targetId}`;
				pairs.set(key, { sourceProductId, targetId, count: (pairs.get(key)?.count ?? 0) + 1 });
			}
	}
	return {
		badges: weeklyBadges(units(orders), units(orders.filter((order) => Date.parse(order.placedAt) >= since))),
		pairs: [...pairs.entries()]
			.sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
			.slice(0, 24)
			.map(([, { sourceProductId, targetId }]) => ({ sourceProductId, targetId })),
	};
}

/** The same made-up numbers for the same seed, in every run. */
function numbers(seed: number) {
	let state = seed;
	return (below: number) => {
		state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
		return Math.floor((state / 2 ** 32) * below);
	};
}

describe('counting the orders one after the other', () => {
	// Ids of every shape the shop has had: letters large and small, digits, signs, and one that is the start of another.
	const shapes = [(at: number) => `prd_${at}`, (at: number) => `P-${at}`, (at: number) => `p_${at}_saree`];

	it.each([
		['no order', 0, 5],
		['a few orders of few products, with many ties', 40, 6],
		['many orders of few products', 3_000, 30],
		['many products that are seldom bought twice', 1_500, 4_000],
	])('gives the same as holding them all: %s', async (_name, count, products) => {
		for (const seed of [1, 7, 2026]) {
			const next = numbers(seed);
			const orders = Array.from({ length: count }, (): PurchasedOrder => ({
				placedAt: daysAgo(next(120)),
				lines: Array.from({ length: next(6) }, () => {
					const at = next(products);
					return { productId: (shapes[at % 3] as (at: number) => string)(at), quantity: 1 + next(4) };
				}),
			}));
			const job = run(orders);
			await job.result;
			const before = heldAtOnce(orders);
			expect(job.setInsightBadges).toHaveBeenCalledExactlyOnceWith(before.badges);
			const relations = job.replaceFromInsightSet.mock.calls[0]?.[0].relations ?? [];
			expect(
				relations.map(({ sourceProductId, targetId, rank }) => ({ sourceProductId, targetId, rank })),
			).toEqual(before.pairs.flatMap((pair, rank) => [1, 2].map(() => ({ ...pair, rank }))));
		}
	});
});

describe('weekly badges', () => {
	it('keeps a bestseller out of trending and caps both', () => {
		const allTime = Array.from({ length: 12 }, (_, index) => ({ productId: `p${index}`, units: 100 - index }));
		const recent = [
			{ productId: 'p0', units: 50 },
			{ productId: 'fresh', units: 9 },
			{ productId: 'cold', units: 0 },
		];

		const badges = weeklyBadges(allTime, recent);

		expect(badges.bestseller).toHaveLength(8);
		expect(badges.trending).toEqual(['fresh']);
	});

	it('breaks ties by id, and needs no recent list', () => {
		expect(
			weeklyBadges([
				{ productId: 'b', units: 1 },
				{ productId: 'a', units: 1 },
			]).bestseller,
		).toEqual(['a', 'b']);
	});
});
