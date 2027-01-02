import { Injectable } from '@angular/core';

import { NgbCalendarGregorian, NgbDate } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';

import { dayStruct } from './date-limits';

/**
 * The calendars' own today is India's, whatever day the computer's zone is on. A calendar that holds no day yet opens on
 * the month of its today: in a zone behind India that was the month gone by for the first hours of the 1st, and the year
 * gone by on 1 January.
 */
@Injectable()
export class IndiaCalendar extends NgbCalendarGregorian {
	override getToday(): NgbDate {
		return NgbDate.from(dayStruct(todayInIndia())) as NgbDate;
	}
}
