import { addDays, daysBetween } from '../days/days';
import { istDay } from '../purchasing/fiscal-year';

export interface UnitCount {
	productId: string;
	units: number;
}

const ranked = (counts: readonly UnitCount[]): string[] =>
	[...counts]
		.filter((row) => row.units > 0)
		.sort((a, b) => b.units - a.units || a.productId.localeCompare(b.productId))
		.map((row) => row.productId);

/**
 * Weekly badge assignment from saved order counts. Bestsellers lead on all-time units;
 * trending is what is selling now and is not already a bestseller.
 *
 * The storefront never calls this. The media worker runs it. The same counts
 * always produce the same ids, so running a week twice does not change the result.
 */
export function weeklyBadges(
	allTime: readonly UnitCount[],
	recent: readonly UnitCount[] = [],
): { bestseller: string[]; trending: string[] } {
	const bestseller = ranked(allTime).slice(0, 8);
	const taken = new Set(bestseller);
	return {
		bestseller,
		trending: ranked(recent)
			.filter((id) => !taken.has(id))
			.slice(0, 8),
	};
}

/**
 * Stable id for one ISO week of India days, so a second run in that week replaces the same set. The weekly job runs
 * at 04:00 on Monday in India, which is still Sunday in UTC.
 */
export function insightWeekId(now = new Date()): string {
	const today = istDay(now);
	// A week belongs to the year its Thursday is in.
	const thursday = addDays(today, 4 - (new Date(`${today}T00:00:00Z`).getUTCDay() || 7));
	const year = thursday.slice(0, 4);
	const week = Math.ceil((daysBetween(`${year}-01-01`, thursday) + 1) / 7);
	return `insight_${year}_w${String(week).padStart(2, '0')}`;
}

/** One pair of products is one number: this many products fit before two pairs could share one. */
const PRODUCTS_MAX = 2 ** 26;

interface CountedPair {
	sourceProductId: string;
	targetId: string;
	count: number;
}

const pairName = (pair: CountedPair): string => `${pair.sourceProductId}>${pair.targetId}`;
const byCount = (a: CountedPair, b: CountedPair): number => b.count - a.count || pairName(a).localeCompare(pairName(b));

/**
 * Which products were bought in the same order, counted order by order. A product is never paired with itself. Two
 * products are held once, as one number and not as text in both directions: a shop has far more pairs than products, and
 * they are all held until the last order is read.
 */
export class BoughtTogether {
	private readonly numbers = new Map<string, number>();
	private readonly products: string[] = [];
	private readonly counts = new Map<number, number>();

	add(productIds: Iterable<string>): void {
		const numbers = [...new Set(productIds)].map((id) => this.numberOf(id)).sort((a, b) => a - b);
		numbers.forEach((first, at) => {
			for (const second of numbers.slice(at + 1)) {
				const pair = first * PRODUCTS_MAX + second;
				this.counts.set(pair, (this.counts.get(pair) ?? 0) + 1);
			}
		});
	}

	/** The pairs bought together most often, each in both directions; those bought as often by their ids. */
	top(limit: number): Array<{ sourceProductId: string; targetId: string }> {
		const best: CountedPair[] = [];
		for (const [pair, count] of this.counts) {
			const one = this.products[Math.floor(pair / PRODUCTS_MAX)] as string;
			const other = this.products[pair % PRODUCTS_MAX] as string;
			for (const next of [
				{ sourceProductId: one, targetId: other, count },
				{ sourceProductId: other, targetId: one, count },
			]) {
				const last = best[limit - 1];
				if (last && byCount(next, last) > 0) continue;
				best.push(next);
				best.sort(byCount);
				best.length = Math.min(best.length, limit);
			}
		}
		return best.map(({ sourceProductId, targetId }) => ({ sourceProductId, targetId }));
	}

	private numberOf(productId: string): number {
		const known = this.numbers.get(productId);
		if (known !== undefined) return known;
		const next = this.products.push(productId) - 1;
		this.numbers.set(productId, next);
		return next;
	}
}
