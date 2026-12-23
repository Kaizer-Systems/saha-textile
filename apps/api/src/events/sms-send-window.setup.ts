import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import {
	COUNTRY_TIME_ZONE_ADDITIONS,
	type CountryTimeZonesRepository,
	PROMOTIONAL_SMS_HOURS,
	type PromotionalSmsHoursRepository,
	type TimeZoneDataPort,
} from '@saha-textile/core-domain';

import { StartupTasks } from '../infra/cluster/startup-tasks';
import { COUNTRY_TIME_ZONES_REPOSITORY, PROMOTIONAL_SMS_HOURS_REPOSITORY, TIME_ZONE_DATA_PORT } from '../infra/tokens';

/**
 * Loads the offer SMS window's data at every start, in every copy (owner, 24 Dec 2026: "a time zone table in the
 * database, every country with its time zones. From the standard table, it's refreshed as data, not code."):
 *
 * - `country-time-zones` (safeTwice `versioned`): every country and its zones from the tz data this copy's Node ships,
 *   written only where a row is missing or of an older tz version, so a Node upgrade with newer tz data reloads the
 *   table by itself; then the rows for countries the tz data has no zone for, added where missing.
 * - `promotional-sms-hours` (safeTwice `keyed`): the starting sending hours, added where their key is not stored yet;
 *   a stored entry is never overwritten, so an edit made in the collection stays.
 */
@Injectable()
export class SmsSendWindowSetup implements OnModuleInit {
	constructor(
		@Inject(COUNTRY_TIME_ZONES_REPOSITORY) private readonly zones: CountryTimeZonesRepository,
		@Inject(PROMOTIONAL_SMS_HOURS_REPOSITORY) private readonly hours: PromotionalSmsHoursRepository,
		@Inject(TIME_ZONE_DATA_PORT) private readonly tz: TimeZoneDataPort,
		@Optional() @Inject(StartupTasks) private readonly startup: StartupTasks | null = null,
	) {}

	onModuleInit(): void {
		this.startup?.register({ name: 'country-time-zones', safeTwice: 'versioned', run: () => this.loadZones() });
		this.startup?.register({ name: 'promotional-sms-hours', safeTwice: 'keyed', run: () => this.seedHours() });
	}

	/** The zone table from the tz data, then the rows added by hand; says what it wrote. */
	async loadZones(now: Date = new Date()): Promise<string> {
		const data = this.tz.countryZones();
		const at = now.toISOString();
		const written = await this.zones.refreshFromTz(data.version, data.source, data.countries, at);
		const added = await this.zones.addMissing(COUNTRY_TIME_ZONE_ADDITIONS, at);
		return `${data.countries.length} countries in tz data ${data.version}: ${written} rows written, ${added} added by hand`;
	}

	/** The starting sending hours, where missing; says how many it added. */
	async seedHours(): Promise<string> {
		return `${await this.hours.seed(PROMOTIONAL_SMS_HOURS)} sending-hours entries added`;
	}
}
