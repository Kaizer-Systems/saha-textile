import type { SaleRule, SaleSetup } from '@saha-textile/contracts';

import { applySaleRule } from '../bundle/sale-rule';
import { endMoment } from '../days/days';

// The one sale-rule sum lives with the set engine, which is also built on its own for the apps.
export { applySaleRule };

/** Above this many percent off, the Review tab warns: it catches typing 90 for 9. */
export const SALE_WARNING_PERCENT = 60;

/** Where a product's sale rule came from. `held` means no sale price at all. */
export type SaleRuleSource = 'product' | 'exception' | 'category' | 'tag' | 'held';

export interface SaleCandidate {
	rule: SaleRule;
	source: Exclude<SaleRuleSource, 'held'>;
	/** The category or the tag whose line it came from; both null for a product's own rule. */
	categoryId: string | null;
	tagId: string | null;
}

export interface SaleResolution {
	source: SaleRuleSource;
	/** Empty when held back or not in the sale. Several only when categories or tags disagree. */
	candidates: SaleCandidate[];
}

/** The categories and the tags one product has, as a sale asks about them. */
export interface SaleGroups {
	/** Whether the product sits in this category, its child categories included. */
	inCategory: (categoryId: string) => boolean;
	hasTag: (tagId: string) => boolean;
}

/**
 * The rule a product follows in a sale, or null when the sale doesn't touch it.
 *
 * A product's own rule wins. Then any own rule set as an exception in a category's or a tag's line.
 * Then a hold-back in any of those lines, which keeps the product out even if another line would
 * discount it. Then the category and tag rules, which count the same; when two of them reach the
 * product the lower price wins, which only the price can tell, so every candidate is kept and
 * `salePriceINR` picks.
 */
export function resolveSaleRule(setup: SaleSetup, productId: string, groups: SaleGroups): SaleResolution | null {
	const own = setup.products.find((line) => line.productId === productId);
	if (own)
		return {
			source: 'product',
			candidates: [{ rule: own.rule, source: 'product', categoryId: null, tagId: null }],
		};
	const lines = [
		...setup.categories
			.filter((line) => groups.inCategory(line.categoryId))
			.map((line) => ({ line, source: 'category' as const, categoryId: line.categoryId, tagId: null })),
		...setup.tags
			.filter((line) => groups.hasTag(line.tagId))
			.map((line) => ({ line, source: 'tag' as const, categoryId: null, tagId: line.tagId })),
	];
	const [first] = lines;
	if (!first) return null;
	const exceptions = lines.flatMap(({ line, categoryId, tagId }) =>
		line.exceptions.filter((row) => row.productId === productId).map((row) => ({ row, categoryId, tagId })),
	);
	const ownRules = exceptions.flatMap(({ row, categoryId, tagId }) =>
		row.mode === 'own' && row.rule ? [{ rule: row.rule, source: 'exception' as const, categoryId, tagId }] : [],
	);
	if (ownRules.length) return { source: 'exception', candidates: ownRules };
	if (exceptions.some(({ row }) => row.mode === 'held')) return { source: 'held', candidates: [] };
	return {
		source: first.source,
		candidates: lines.map(({ line, source, categoryId, tagId }) => ({
			rule: line.rule,
			source,
			categoryId,
			tagId,
		})),
	};
}

/** The lowest price any candidate rule gives this SKU, or null when none applies. */
export function salePriceINR(candidates: readonly SaleCandidate[], normalINR: number, sku: string): number | null {
	let best: number | null = null;
	for (const candidate of candidates) {
		const price = applySaleRule(candidate.rule, normalINR, sku);
		if (price !== null && (best === null || price < best)) best = price;
	}
	return best;
}

/** Why a rule is refused on Save, before any price is known. Null when it is fine. */
export function saleRuleProblem(rule: SaleRule): string | null {
	if (rule.kind === 'percent' && (rule.value <= 0 || rule.value >= 100)) return 'percent_out_of_range';
	if (rule.kind === 'amount' && (rule.value <= 0 || !Number.isInteger(rule.value))) return 'amount_not_whole';
	if (rule.kind === 'fixed') {
		const prices = [rule.value, ...Object.values(rule.skuPrices)];
		if (!Object.keys(rule.skuPrices).length && rule.value <= 0) return 'fixed_zero';
		if (prices.some((price) => !Number.isInteger(price) || price < 0)) return 'fixed_not_whole';
	}
	return null;
}

/** More than 60% off: shown as a warning on Review, never refused. */
export function saleWarning(normalINR: number, saleINR: number | null): boolean {
	if (saleINR === null || normalINR <= 0) return false;
	return ((normalINR - saleINR) / normalINR) * 100 > SALE_WARNING_PERCENT;
}

/** Every product a sale names outright, every category, and every tag. Used for the overlap check. */
export function saleTargets(setup: SaleSetup): { productIds: string[]; categoryIds: string[]; tagIds: string[] } {
	return {
		productIds: setup.products.map((line) => line.productId),
		categoryIds: setup.categories.map((line) => line.categoryId),
		tagIds: setup.tags.map((line) => line.tagId),
	};
}

/** Two time windows share at least one moment. A null end is open. */
export function windowsOverlap(
	a: { startsAt: string; endsAt: string | null },
	b: { startsAt: string; endsAt: string | null },
): boolean {
	const aStart = Date.parse(a.startsAt);
	const bStart = Date.parse(b.startsAt);
	const aEnd = a.endsAt ? endMoment(a.endsAt).getTime() : Number.POSITIVE_INFINITY;
	const bEnd = b.endsAt ? endMoment(b.endsAt).getTime() : Number.POSITIVE_INFINITY;
	return aStart < bEnd && bStart < aEnd;
}
