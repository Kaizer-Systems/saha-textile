import { Injectable } from '@angular/core';

import { NgbDatepickerI18nDefault, type NgbDateStruct } from '@ng-bootstrap/ng-bootstrap';

import { dateText, monthText, weekdayText } from '@core/date-rules/date-text';
import { dateLanguage, dateWords } from '@core/i18n/date-language';

const pad = (value: number) => String(value).padStart(2, '0');
/** `2026-05-08` of a calendar's own date. */
export const dayValue = ({ year, month, day }: NgbDateStruct): string => `${year}-${pad(month)}-${pad(day)}`;
/** "11 May 2026", what a closed box of a range calendar shows; nothing while no day is picked. */
export const dayShown = (date: NgbDateStruct | null): string => (date ? dateText(dayValue(date)) : '');

/**
 * The calendar's own words in the admin's language (BN-3: Bengali month and weekday names, English digits), and each
 * day read out as a whole: "Sat, 2 May 2026, Before the order day (Mon, 4 May 2026)" for one that can't be chosen.
 */
@Injectable()
export class DateBoxI18n extends NgbDatepickerI18nDefault {
	/** Why a day can't be chosen, or null; the box fills it in. */
	reason: (day: string) => string | null = () => null;

	override getWeekdayLabel(
		weekday: number,
		width: Exclude<Intl.DateTimeFormatOptions['weekday'], undefined> = 'narrow',
	) {
		if (dateLanguage() !== 'bn') return super.getWeekdayLabel(weekday, width);
		// 1 May 2000 was a Monday.
		return new Date(Date.UTC(2000, 4, weekday)).toLocaleDateString('bn-IN', { weekday: width, timeZone: 'UTC' });
	}

	override getMonthShortName(month: number): string {
		return dateWords(super.getMonthShortName(month));
	}

	override getMonthFullName(month: number): string {
		return dateWords(super.getMonthFullName(month));
	}

	override getMonthLabel(date: NgbDateStruct): string {
		return monthText(dayValue({ ...date, day: 1 }));
	}

	override getDayAriaLabel(date: NgbDateStruct): string {
		const day = dayValue(date);
		return [weekdayText(day), this.reason(day)].filter(Boolean).join(', ');
	}
}
