import type { SearchOutboxRepository } from '@saha-textile/core-domain';

/**
 * One dependency `/health/ready` reports.
 *
 * `required` decides whether a failure answers 503. Search is reported but not required: the
 * shop lists from Mongo when it is down, so pulling the API out of service would turn a degraded
 * shop into a dead one. A search that is down reads `degraded`, and a deploy accepts that. A provider
 * that refuses our sign-in (PayPal) is reported the same way (`ProviderSignIns`). Every probe answers
 * within 1.5 seconds, whatever it asks does: whoever checks `/health/ready` waits 2.
 */
export interface ReadinessProbe {
	name: string;
	required: boolean;
	check(): Promise<{ up: boolean; detail: string }>;
}

/**
 * How long the search line waits for the database. The servers' watchers and each server's scaler give `/health/ready`
 * 2 seconds, and a read can wait much longer than that while a new main copy is elected: words nobody decides on must
 * never make a server that serves look unwell.
 */
const SUMMARY_WITHIN_MS = 1_000;

/** Waiting search changes and the last nightly check, added to the search line. */
async function queueSummary(outbox: Pick<SearchOutboxRepository, 'stats' | 'lastCheck'> | null): Promise<string> {
	if (!outbox) return '';
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_, fail) => {
		timer = setTimeout(() => fail(new Error('The database did not answer in time.')), SUMMARY_WITHIN_MS);
	});
	try {
		const [stats, check] = await Promise.race([Promise.all([outbox.stats(), outbox.lastCheck()]), late]);
		const failing = stats.failing ? `, ${stats.failing} failing` : '';
		const last = check ? `last check ${check.checkedAt.toISOString()}` : 'no check yet';
		return `; ${stats.waiting} changes waiting${failing}; ${last}`;
	} catch {
		return '; change queue unreadable';
	} finally {
		clearTimeout(timer);
	}
}

export function readinessProbes(
	queue: { isReachable(): Promise<boolean> },
	search: { indexStatus(): Promise<{ up: boolean; detail: string }> },
	outbox: Pick<SearchOutboxRepository, 'stats' | 'lastCheck'> | null = null,
	providers: readonly ReadinessProbe[] = [],
): ReadinessProbe[] {
	return [
		{
			name: 'redis',
			required: true,
			check: async () => {
				const up = await queue.isReachable();
				return { up, detail: up ? 'connected' : 'unreachable' };
			},
		},
		{
			name: 'search',
			required: false,
			check: async () => {
				const [status, summary] = await Promise.all([search.indexStatus(), queueSummary(outbox)]);
				return { up: status.up, detail: `${status.detail}${summary}` };
			},
		},
		...providers,
	];
}
