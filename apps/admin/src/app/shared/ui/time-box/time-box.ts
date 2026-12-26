import { Component, computed, input, model } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { DATE_STEP_MINUTES } from '@saha-textile/core-domain/date-rules';
import { Select2, type Select2Option, type Select2UpdateValue } from 'ng-select2-component';

import { timeText } from '@core/date-rules/date-text';

const two = (value: number): string => String(value).padStart(2, '0');
/** "10:30 am" of a time of day, as the calendar writes a moment's. */
const words = (time: string): string => timeText(`2026-01-01T${time}:00+05:30`);
/** Every quarter hour of a day: "00:00" to "23:45". */
const QUARTERS = Array.from({ length: (24 * 60) / DATE_STEP_MINUTES }, (_, step) => {
	const minutes = step * DATE_STEP_MINUTES;
	return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
});
/** Every hour ("10 am"); the first row is none, for a day nobody was marked out on. The list marks its rows, so each box has its own. */
const everyHour = (): Select2Option[] => [
	{ value: '', label: '—' },
	...Array.from({ length: 24 }, (_, hour) => ({
		value: two(hour),
		label: words(`${two(hour)}:00`).replace(':00', ''),
	})),
];
const everyMinute = (): Select2Option[] =>
	Array.from({ length: 60 }, (_, minute) => ({ value: two(minute), label: two(minute) }));

/**
 * A time of day (India's), picked from the theme's own dropdown and never typed (date rules, rulings 30 and 31). A plan
 * (opening hours, a shift, the hours messages go out in) is one list in steps of 15 minutes. `exact`, where a real minute
 * is recorded (attendance), is the hour and the minute as two lists beside each other. The form gets what the browser's
 * own box gave it: "09:30", empty for none.
 *
 * A pick counts only when it is one of our own rows: what the page's HTML was made to say is never read back.
 *
 * No CSS class of its own.
 */
@Component({ selector: 'app-time-box', templateUrl: './time-box.html', imports: [Select2, TranslocoModule] })
export class TimeBox {
	readonly value = model('');
	readonly exact = input(false);
	/** The time it comes after: the list begins a step later. The form says it when the one it holds is earlier. */
	readonly after = input('');
	readonly boxId = input('');
	/** What it is, for its hover name and a screen reader ("From", "In"). */
	readonly label = input.required<string>();
	readonly disabled = input(false);

	protected readonly hours = everyHour();
	protected readonly minutes = everyMinute();
	/** Every quarter hour that can be, and the time it holds, also one typed long ago that is on none of them. */
	protected readonly times = computed((): Select2Option[] =>
		[...new Set([...QUARTERS.filter((time) => time > this.after()), this.value()])]
			.filter((time) => time !== '')
			.sort()
			.map((time) => ({ value: time, label: words(time) })),
	);

	protected pick(time: Select2UpdateValue): void {
		const row = this.times().find(({ value }) => value === time);
		if (row) this.value.set(String(row.value));
	}

	/** The hour begins on its first minute, or keeps the minute there was; no hour is no time at all. */
	protected pickHour(hour: Select2UpdateValue): void {
		const row = this.hours.find(({ value }) => value === hour);
		if (row) this.value.set(row.value === '' ? '' : `${row.value}:${this.value().slice(3) || '00'}`);
	}

	protected pickMinute(minute: Select2UpdateValue): void {
		const row = this.minutes.find(({ value }) => value === minute);
		if (row && this.value()) this.value.set(`${this.value().slice(0, 2)}:${row.value}`);
	}
}
