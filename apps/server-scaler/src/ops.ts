import { opsJobsSchema } from '@saha-textile/release-console-contracts';
import { scalerSaleEventsSchema } from '@saha-textile/release-console-contracts/scaler';

import { opsHeaders } from './own-server.js';

const MINUTE = 60_000;

/**
 * The API's read-only operations address (`/ops`, behind the ops token): the jobs waiting in the worker's queues, and
 * the sale events coming or running. Without a token, or when the API does not answer, it reads nothing.
 */
export class OpsReader {
	constructor(
		private readonly url: string,
		private readonly token: string | undefined,
		private readonly fetchFn: typeof fetch,
		/** This server's name in the layout, which its calls are counted under; null on a layout of one server. */
		private readonly server: () => Promise<string | null>,
	) {}

	private async get(path: string): Promise<unknown> {
		if (!this.token) return null;
		try {
			const answer = await this.fetchFn(new URL(path, this.url), {
				headers: await opsHeaders(this.token, this.server),
				signal: AbortSignal.timeout(5_000),
			});
			if (answer.status === 404) return { missing: true };
			return answer.ok ? await answer.json() : null;
		} catch {
			return null;
		}
	}

	/** Jobs waiting in every queue, or null when unread. */
	async queueWaiting(): Promise<number | null> {
		const jobs = opsJobsSchema.safeParse(await this.get('/ops/jobs'));
		return jobs.success ? jobs.data.queues.reduce((sum, queue) => sum + queue.waiting, 0) : null;
	}

	/** True when a sale event starts within `beforeMin` minutes or runs now (no route yet, or unread: false). */
	async saleNear(now: number, beforeMin: number): Promise<boolean> {
		const events = scalerSaleEventsSchema.safeParse(await this.get('/ops/sale-events'));
		if (!events.success) return false;
		return events.data.events.some(
			(event) =>
				Date.parse(event.startsAt) - beforeMin * MINUTE <= now &&
				(event.endsAt === null || now < Date.parse(event.endsAt)),
		);
	}
}

/** The edge's open connections from its stub_status page ("Active connections: 12"), or null. */
export async function edgeConnections(url: string, fetchFn: typeof fetch): Promise<number | null> {
	try {
		const answer = await fetchFn(url, { signal: AbortSignal.timeout(2_000) });
		const count = /Active connections:\s*(\d+)/.exec(await answer.text());
		return count ? Number(count[1]) : null;
	} catch {
		return null;
	}
}
