import { inject, Injectable } from '@angular/core';

import { NgbDatepickerI18n, type NgbDateStruct } from '@ng-bootstrap/ng-bootstrap';

import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { intlLocale } from '@core/i18n/locale';

/** A day (`YYYY-MM-DD`) as the calendar takes it. */
export const structOf = (day: string): NgbDateStruct => {
	const [year, month, date] = day.split('-').map(Number) as [number, number, number];
	return { year, month, day: date };
};

/** The calendar's months, weekdays and read-out days in the page's language, its digits English. */
@Injectable()
export class CalendarWords extends NgbDatepickerI18n {
	private readonly locale = inject(ACTIVE_LOCALE);

	private write({ year, month, day }: NgbDateStruct, options: Intl.DateTimeFormatOptions): string {
		const locale = this.locale === 'en' ? 'en-IN' : intlLocale(this.locale);
		return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(
			new Date(Date.UTC(year, month - 1, day)),
		);
	}

	/** 1 is Monday; 1 January 2024 was one. */
	getWeekdayLabel(weekday: number): string {
		return this.write({ year: 2024, month: 1, day: weekday }, { weekday: 'short' });
	}

	getMonthShortName(month: number): string {
		return this.write({ year: 2024, month, day: 1 }, { month: 'short' });
	}

	getMonthFullName(month: number): string {
		return this.write({ year: 2024, month, day: 1 }, { month: 'long' });
	}

	getDayAriaLabel(date: NgbDateStruct): string {
		return this.write(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
	}

	/** "Sun, 27 Dec 2026", as the box shows it. */
	day(day: string): string {
		const date = structOf(day);
		const month = this.locale === 'bn' ? 'long' : 'short';
		return `${this.write(date, { weekday: 'short' })}, ${this.write(date, { day: 'numeric', month, year: 'numeric' })}`;
	}
}
