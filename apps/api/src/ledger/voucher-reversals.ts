import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';

import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { LedgerService } from './ledger.service';

/** How often the job looks for a voucher whose reversal day has come. */
export const VOUCHER_REVERSALS_MS = 60 * 60_000;

/** The refused ones a run row names; the worklist lists them all. */
const NAMED = 10;

/**
 * IB-3: the reversal a voucher plans for a later day ("Reverse on": an accrual undone in the next month) posts by
 * itself. Every hour one API copy, under the `voucher-reversals` lease, reverses the vouchers due by today; each has
 * the key `auto-reverse:<voucher>` and is marked reversed in the same transaction, so a second run posts nothing.
 */
@Injectable()
export class VoucherReversalsService implements OnModuleInit {
	constructor(
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'runDueReversals'>,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'voucher-reversals',
				every: VOUCHER_REVERSALS_MS,
				leaseMs: 10 * 60_000,
				record: 'work-only',
				run: ({ signal }) => this.round(signal),
			}),
		);
	}

	/** One pass, and what the run row says of it; nothing when nothing was due. */
	async round(signal?: AbortSignal): Promise<string | undefined> {
		const { done, refused } = await this.ledger.runDueReversals(undefined, signal);
		const said = [
			...(done ? [`reversed ${done}`] : []),
			...(refused.length
				? [
						`${refused.length} not taken: ${refused
							.slice(0, NAMED)
							.map((r) => `${r.number} (${r.why})`)
							.join(', ')}`,
					]
				: []),
		];
		return said.join('; ') || undefined;
	}
}
