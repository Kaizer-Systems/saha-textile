import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';

import { ScheduledJobs, defineJob } from '../infra/cluster/scheduled-jobs';
import { LocationsService } from './locations.service';

/** Shortly after midnight in India, and soon after a server that was down on the day is back. */
export const LATER_DETAILS_EVERY_MS = 15 * 60_000;
export const LATER_DETAILS_LEASE_MS = 5 * 60_000;

/**
 * The timed job `details-on-their-day`: a name or an address typed ahead holds by itself from its day, and the values
 * copied from it follow here. Every such copy names its file under `onItsDay` in the register of copied values. One copy
 * runs it at a time (a lease); a second run finds nothing left to change.
 */
@Injectable()
export class LaterDetailsJob implements OnModuleInit {
	constructor(
		@Inject(LocationsService) private readonly locations: Pick<LocationsService, 'followNamesOnTheirDay'>,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'details-on-their-day',
				every: LATER_DETAILS_EVERY_MS,
				leaseMs: LATER_DETAILS_LEASE_MS,
				record: 'work-only',
				run: () => this.locations.followNamesOnTheirDay(),
			}),
		);
	}
}
