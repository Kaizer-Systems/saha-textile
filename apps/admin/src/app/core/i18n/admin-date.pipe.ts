import { formatDate } from '@angular/common';
import { LOCALE_ID, Pipe, inject, type PipeTransform } from '@angular/core';

import { dateLanguage, dateWords } from './date-language';

/**
 * The admin's `date` pipe: Angular's own formats ("d MMM y, h:mm a"), with the month and weekday words in the admin's
 * language (BN-3: Bengali names, English digits). It takes Angular's place in every screen's imports, so templates
 * keep `| date: '…'` as they are. It reads the language on each check, so a switch shows at once, and works a date
 * out again only when the value, format, zone or language changed.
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
		const key = `${value instanceof Date ? value.getTime() : value}|${format}|${timezone ?? ''}|${use}|${dateLanguage()}`;
		if (this.last?.key !== key) this.last = { key, text: dateWords(formatDate(value, format, use, timezone)) };
		return this.last.text;
	}
}
