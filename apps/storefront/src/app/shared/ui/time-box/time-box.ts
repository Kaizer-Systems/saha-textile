import { Component, computed, input, model, ViewEncapsulation } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2, type Select2Option, type Select2UpdateEvent } from 'ng-select2-component';

import { SearchFromStartDirective } from '@shared/directives/search-from-start.directive';

import { QUARTERS, timeWords } from './quarter-hours';

/**
 * The shop's time of day (India's), in steps of 15 minutes, in the shop theme's own dropdown (date rules, 26 Dec 2026):
 * picked, never typed. The list starts at `first`: for today, the next one still to come. A time that passes while the
 * page is open leaves the list; the page that holds it says so, and the server judges it again.
 */
@Component({
	selector: 'app-time-box',
	templateUrl: './time-box.html',
	styleUrl: './time-box.scss',
	encapsulation: ViewEncapsulation.None,
	imports: [Select2, SearchFromStartDirective, TranslocoModule],
})
export class TimeBox {
	readonly value = model.required<string>();
	readonly first = input('');
	readonly labelId = input.required<string>();

	protected readonly times = computed((): Select2Option[] =>
		QUARTERS.filter((time) => time >= this.first()).map((time) => ({ value: time, label: timeWords(time) })),
	);

	/** A time of our own list only: what became of the list in the page is not asked. */
	protected pick({ value }: Select2UpdateEvent): void {
		const row = this.times().find((time) => time.value === value);
		if (row) this.value.set(row.value as string);
	}
}
