import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';

import { type JobContext, ScheduledJobs, defineJob } from '../infra/cluster';
import { AuthService } from './auth.service';

/** A code is waited for with the page open, so a copy that stopped is made good within a minute. */
export const ACCOUNT_MESSAGE_ROUND_MS = 20_000;

/**
 * Sends the sign-in codes and reset links whose API copy stopped between answering and sending. Normally it finds none:
 * the copy that took the request sends its message itself, right after it answered.
 */
@Injectable()
export class AccountMessageRound implements OnModuleInit {
	constructor(
		private readonly auth: AuthService,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'account-message-round',
				every: ACCOUNT_MESSAGE_ROUND_MS,
				leaseMs: 60_000,
				record: 'work-only',
				run: (context) => this.round(context),
			}),
		);
	}

	/** One round; what it did, for the run record, or nothing when no message was waiting. */
	async round(context: Pick<JobContext, 'signal'>): Promise<string | void> {
		const finished = await this.auth.sendPendingMessages(() => context.signal.aborted);
		if (finished) return `finished ${finished}`;
	}
}
