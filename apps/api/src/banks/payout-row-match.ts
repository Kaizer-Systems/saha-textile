import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';

import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { SettlementsService } from './settlements.service';

/** How often the rows that wait in Suspense are looked at again. */
export const PAYOUT_ROW_MATCH_MS = 60 * 60_000;

/** The refused rows a run names; they are tried again next time. */
const NAMED = 10;

/**
 * Audit A-11: a payout row that matched no payment waits in Suspense ("Payouts not matched"). Every hour one API copy,
 * under the `payout-row-match` lease, looks for its payment again and clears it once that payment is recorded; each row
 * has an entry key of its own, so a second run posts nothing.
 */
@Injectable()
export class PayoutRowMatch implements OnModuleInit {
	constructor(
		@Inject(SettlementsService) private readonly settlements: Pick<SettlementsService, 'matchWaiting'>,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'payout-row-match',
				every: PAYOUT_ROW_MATCH_MS,
				leaseMs: 10 * 60_000,
				record: 'work-only',
				run: ({ signal }) => this.round(signal),
			}),
		);
	}

	/** One pass, and what the run row says of it; nothing when no row was cleared or refused. */
	async round(signal?: AbortSignal): Promise<string | undefined> {
		const { cleared, refused } = await this.settlements.matchWaiting(undefined, signal);
		const said = [
			...(cleared ? [`matched ${cleared}`] : []),
			...(refused.length
				? [
						`${refused.length} not taken: ${refused
							.slice(0, NAMED)
							.map((row) => `${row.reference} (${row.why})`)
							.join(', ')}`,
					]
				: []),
		];
		return said.join('; ') || undefined;
	}
}
