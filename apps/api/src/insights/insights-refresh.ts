import type { InsightRefreshMode, InsightsRepository, JobLeasePort } from '@saha-textile/core-domain';

import { runUnderLease } from '../worker/lease-run';

/**
 * The one lease every Insights refresh takes (N-14), whoever asks: a page in any API copy finding the summaries older
 * than two minutes, the worker's 2-minute run, or its nightly one. Only one refresh runs at a time anywhere.
 */
export const INSIGHTS_REFRESH_LEASE = 'insights-refresh';
/** Lapses this long after a refresher stops; renewed every third of it while a long refresh lasts. */
export const INSIGHTS_REFRESH_LEASE_MS = 120_000;

/** Who refreshes: the lease store and this copy's name as a holder. */
export interface InsightsRefreshLease {
	readonly leases: JobLeasePort;
	readonly holder: string;
}

/**
 * One refresh of the Business Insights summaries with the current settings, under the Insights lease. Null when
 * another copy is refreshing right now. A failed refresh gives the lease back and throws.
 */
export async function runInsightsRefresh(
	repo: Pick<InsightsRepository, 'settings' | 'refresh'>,
	mode: InsightRefreshMode,
	now: Date,
	lease: InsightsRefreshLease,
): Promise<{ orders: number; rows: number } | null> {
	const settled = await runUnderLease(
		lease.leases,
		INSIGHTS_REFRESH_LEASE,
		lease.holder,
		INSIGHTS_REFRESH_LEASE_MS,
		async () => repo.refresh({ mode, settings: await repo.settings(), now }),
	);
	if (!settled) return null;
	if (!settled.ok) throw settled.error;
	return settled.value;
}
