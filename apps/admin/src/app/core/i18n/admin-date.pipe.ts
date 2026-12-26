import { formatDate } from '@angular/common';
import { LOCALE_ID, Pipe, inject, type PipeTransform } from '@angular/core';

import { dateLanguage, dateWords } from './date-language';

/** India keeps +05:30 all year. */
const INDIA = '+0530';
/** A day, a month or a year with no time: Angular reads and writes these in the computer's own zone. */
const DAY_ALONE = /^\d{4}(-\d{1,2}){0,2}$/;

/**
 * The admin's `date` pipe: Angular's own formats ("d MMM y, h:mm a"), with the month and weekday words in the admin's
 * language (BN-3: Bengali names, English digits). It takes Angular's place in every screen's imports, so templates
 * keep `| date: '…'` as they are. A time shows as it is in India, whatever zone the computer is set to, unless the
 * template names another; a day alone (`2026-11-15`) has no time to move and is shown as it is. It reads the language
 * on each check, so a switch shows at once, and works a date out again only when the value, format, zone or language
 * changed.
 */
@Pipe({ name: 'date', pure: false })
export class AdminDatePipe implements PipeTransform {
	private readonly appLocale = inject(LOCALE_ID);
	private last: { key: string; text: string | null } | null = null;

	transform(
		value: Date | string | number | null | undefined,
		format = 'mediumDate',
		timezone?: string,
		locale?: string,
	): string | null {
		if (value === null || value === undefined || value === '') return null;
		const use = locale ?? this.appLocale;
		const zone = timezone ?? (typeof value === 'string' && DAY_ALONE.test(value) ? undefined : INDIA);
		const key = `${value instanceof Date ? value.getTime() : value}|${format}|${zone ?? ''}|${use}|${dateLanguage()}`;
		if (this.last?.key !== key) this.last = { key, text: dateWords(formatDate(value, format, use, zone)) };
		return this.last.text;
	}
}
