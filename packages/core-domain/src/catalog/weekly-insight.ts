import type { ProductRelation } from '@saha-textile/contracts';

import type { ProductInsightSetRepository, ProductRelationRepository } from '../ports/catalog-extended.repository';
import type { ProductRepository } from '../ports/catalog.repository';
import type { OrderRepository } from '../ports/order.repository';
import type { TransactionManagerPort } from '../ports/transaction-manager.port';
import { BoughtTogether, insightWeekId, weeklyBadges, type UnitCount } from './weekly-badges';

const RECENT_DAYS = 30;
/** How many pairs of products become relations, each direction its own. */
const PAIRS = 24;
const DAY_MS = 86_400_000;

export interface WeeklyInsightDeps {
	orders: Pick<OrderRepository, 'eachPurchased'>;
	products: Pick<ProductRepository, 'setInsightBadges'>;
	relations: Pick<ProductRelationRepository, 'replaceFromInsightSet'>;
	insightSets: ProductInsightSetRepository;
	transactions: TransactionManagerPort;
	now: () => Date;
}

/** Pieces sold of each product, counted line by line. */
class UnitsSold {
	private readonly units = new Map<string, number>();

	add(lines: readonly { productId: string; quantity: number }[]): void {
		for (const line of lines) this.units.set(line.productId, (this.units.get(line.productId) ?? 0) + line.quantity);
	}

	counts(): UnitCount[] {
		return [...this.units].map(([productId, units]) => ({ productId, units }));
	}
}

/**
 * Monday job. The same week id replaces the same rows, and no orders clears the badges. The orders are counted as they are
 * read, and none of them is kept: they are every sale the shop ever made.
 *
 * The badges, what is bought together and the week's own record are copies of the same orders, saved in one transaction:
 * the shop shows this week's whole or still last week's, and a job that stopped does it again.
 */
export async function runWeeklyInsight(deps: WeeklyInsightDeps) {
	const now = deps.now();
	const insightSetId = insightWeekId(now);
	const since = now.getTime() - RECENT_DAYS * DAY_MS;
	const allTime = new UnitsSold();
	const recent = new UnitsSold();
	const together = new BoughtTogether();
	for await (const order of deps.orders.eachPurchased()) {
		allTime.add(order.lines);
		if (new Date(order.placedAt).getTime() >= since) recent.add(order.lines);
		together.add(order.lines.map((line) => line.productId));
	}
	const badges = weeklyBadges(allTime.counts(), recent.counts());
	const relations = together.top(PAIRS).flatMap((pair, rank) =>
		(['cross_sell', 'bought_together'] as const).map((relationType): ProductRelation => ({
			id: `rel_${insightSetId}_${relationType}_${pair.sourceProductId}_${pair.targetId}`,
			sourceProductId: pair.sourceProductId,
			relationType,
			targetType: 'product',
			targetId: pair.targetId,
			surfaces: ['product_detail'],
			rank,
			source: 'insight_set',
			insightSetId,
			reason: null,
			startsAt: null,
			endsAt: null,
			status: 'live',
		})),
	);
	return deps.transactions.withTransaction(async (context) => {
		await deps.products.setInsightBadges(badges);
		const written = await deps.relations.replaceFromInsightSet({ insightSetId, relations }, context);
		await deps.insightSets.save({
			id: insightSetId,
			generatedAt: now.toISOString(),
			bestseller: badges.bestseller,
			trending: badges.trending,
			relations: written,
		});
		return { insightSetId, relations: written };
	});
}
