import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';

import { ScheduledJobs, defineJob } from '../infra/cluster/scheduled-jobs';
import { CountriesNotOfferedService } from './countries-not-offered.service';

/** The country data is republished monthly and each copy reads its index again every six hours. */
export const COUNTRY_NAMES_EVERY_MS = 6 * 60 * 60 * 1000;
export const COUNTRY_NAMES_LEASE_MS = 5 * 60_000;

/**
 * The timed job `countries-not-offered-names`: the queued refresh that keeps the names and calling codes on Settings ›
 * Countries we don't offer in step with the shop's country data. One copy runs it at a time (a lease); a second run
 * finds nothing left to change.
 */
@Injectable()
export class CountryNamesJob implements OnModuleInit {
	constructor(
		@Inject(CountriesNotOfferedService) private readonly countries: CountriesNotOfferedService,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'countries-not-offered-names',
				every: COUNTRY_NAMES_EVERY_MS,
				leaseMs: COUNTRY_NAMES_LEASE_MS,
				record: 'work-only',
				run: () => this.countries.refreshCopies(),
			}),
		);
	}
}
