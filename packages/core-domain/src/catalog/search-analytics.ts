import type { DailyProductClicks } from '../ports/search-analytics.repository';
import { addDays, daysBetween, istDay } from '../days/days';

/** How far back Trending looks. */
export const TRENDING_WINDOW_DAYS = 14;
/** A click this many days old counts half as much as one today. */
export const TRENDING_HALF_LIFE_DAYS = 7;
/** Fewer ranked products than this and the box shows bestsellers as Popular instead. */
export const TRENDING_MIN_PRODUCTS = 4;
/** Long enough to keep the reports, short enough that nothing piles up. */
export const SEARCH_ANALYTICS_RETENTION_DAYS = 180;

const MAX_QUERY_LENGTH = 100;

/**
 * One spelling per search, so "Red  Silk " and "red silk" add up. NFKC folds look-alike
 * characters; Bengali letters keep their own case-free form.
 */
export function normalizeSearchQuery(q: string): string {
	return q.normalize('NFKC').toLocaleLowerCase('en').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_LENGTH).trim();
}

/** The first and last day Trending reads, ending today. */
export function trendingRange(now: Date): { fromDate: string; toDate: string } {
	const toDate = istDay(now);
	return { fromDate: addDays(toDate, 1 - TRENDING_WINDOW_DAYS), toDate };
}

export interface TrendingScore {
	productId: string;
	score: number;
}

/**
 * Products by search-result clicks, newer days weighted higher so last month's favourite gives
 * way to this week's. Ties go to the lower product id, so the order never flickers.
 */
export function rankTrending(rows: readonly DailyProductClicks[], now: Date): TrendingScore[] {
	const today = istDay(now);
	const scores = new Map<string, number>();
	for (const row of rows) {
		if (row.clicks <= 0) continue;
		const age = Math.max(0, daysBetween(row.date, today));
		if (age >= TRENDING_WINDOW_DAYS) continue;
		const weight = 0.5 ** (age / TRENDING_HALF_LIFE_DAYS);
		scores.set(row.productId, (scores.get(row.productId) ?? 0) + row.clicks * weight);
	}
	// Product ids are the map's keys, so two rows never share one.
	return [...scores]
		.map(([productId, score]) => ({ productId, score }))
		.sort((a, b) => b.score - a.score || (a.productId < b.productId ? -1 : 1));
}
