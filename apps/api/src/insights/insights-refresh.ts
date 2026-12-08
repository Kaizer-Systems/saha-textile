import type { InsightRefreshMode, InsightsRepository } from '@saha-textile/core-domain';

/** One scheduled refresh of the Business Insights summaries, with the current settings. */
export async function runInsightsRefresh(
	repo: Pick<InsightsRepository, 'settings' | 'refresh'>,
	mode: InsightRefreshMode,
	now: Date,
): Promise<{ orders: number; rows: number }> {
	const settings = await repo.settings();
	return repo.refresh({ mode, settings, now });
}
