import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';

import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { InboxService } from './inbox.service';

/** How often waiting messages are checked: a message goes 10 to about 14 seconds after Send. */
export const UNDO_SEND_SWEEP_MS = 2_000;

/**
 * Sends Inbox messages once their Undo time is up (C4). The waiting rows live in the database, so
 * a restart loses nothing: the first round after start-up sends what fell due meanwhile. One copy runs
 * each round, under the `undo-send` lease (droplet brief round 3, A-03); each row is still claimed before
 * it is sent. A round is recorded only when it sent something or failed (it runs every couple of seconds).
 */
@Injectable()
export class UndoSendDispatcher implements OnModuleInit {
	constructor(
		private readonly inbox: InboxService,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'undo-send',
				every: UNDO_SEND_SWEEP_MS,
				leaseMs: 60_000,
				record: 'work-only',
				run: () => this.round(),
			}),
		);
	}

	/** One round; says how many went, or nothing when none did. */
	async round(now = new Date()): Promise<string | void> {
		const sent = await this.inbox.dispatchDue(now);
		return sent ? `sent ${sent}` : undefined;
	}
}
