import { Inject, Injectable } from '@nestjs/common';
import type { Employee } from '@saha-textile/contracts';

import type { DatePerson } from './date-person';
import { DateRulesService } from './date-rules.service';
import { PeopleDateRecords, type PersonDays } from './records-people';

/** A person's record about to be saved: each day it changes is judged by the limits its box shows. */
@Injectable()
export class PersonDaysCheck {
	constructor(
		@Inject(PeopleDateRecords) private readonly records: Pick<PeopleDateRecords, 'daysOf'>,
		@Inject(DateRulesService) private readonly rules: Pick<DateRulesService, 'check'>,
	) {}

	async check(before: Employee | null, sent: PersonDays, by: DatePerson | null, now: Date): Promise<void> {
		for (const { field, value, ...how } of await this.records.daysOf(before, sent, now))
			await this.rules.check(field, value, { ...how, person: by, now });
	}
}
