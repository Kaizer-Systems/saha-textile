import {
	afterNextRender,
	Component,
	computed,
	ElementRef,
	inject,
	Injector,
	input,
	model,
	viewChild,
	ViewEncapsulation,
} from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import {
	NgbDatepicker,
	NgbDatepickerI18n,
	type NgbDateStruct,
	NgbDropdown,
	NgbDropdownAnchor,
	NgbDropdownMenu,
	type PlacementArray,
} from '@ng-bootstrap/ng-bootstrap';

import { CalendarWords, structOf } from './calendar-words';

const two = (value: number): string => String(value).padStart(2, '0');
const dayOf = ({ year, month, day }: NgbDateStruct): string => `${year}-${two(month)}-${two(day)}`;
/** Below the box where there is room, else above it. */
const PLACEMENTS: PlacementArray = ['bottom-start', 'top-start'];
const OPENING_KEYS = new Set(['ArrowDown', 'Enter', ' ']);

/**
 * The shop's one day: the theme's box with the shop's calendar (date rules, 26 Dec 2026). It is picked, never typed: the
 * value lives here and is never read back from the page, so a box changed by hand in the page changes nothing. The days
 * that can be picked (`first` to `last`) are the server's, given by the page that uses it, never this device's clock; the
 * server judges the day again. Its styles travel with the pages that use it, so the other pages load nothing of it.
 */
@Component({
	selector: 'app-day-box',
	templateUrl: './day-box.html',
	styleUrl: './day-box.scss',
	encapsulation: ViewEncapsulation.None,
	imports: [TranslocoModule, NgbDropdown, NgbDropdownAnchor, NgbDropdownMenu, NgbDatepicker],
	providers: [CalendarWords, { provide: NgbDatepickerI18n, useExisting: CalendarWords }],
})
export class DayBox {
	readonly value = model.required<string>();
	readonly first = input.required<string>();
	readonly last = input.required<string>();
	/** How many days ahead the last one lies, when that is what limits it: the calendar's line says so. */
	readonly ahead = input<number | null>(null);
	readonly boxId = input.required<string>();

	private readonly injector = inject(Injector);
	private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');
	private readonly calendar = viewChild(NgbDatepicker);

	protected readonly words = inject(CalendarWords);
	protected readonly placements = PLACEMENTS;
	protected readonly text = computed(() => (this.value() ? this.words.day(this.value()) : ''));
	protected readonly from = computed(() => structOf(this.first()));
	protected readonly to = computed(() => structOf(this.last()));
	protected readonly limits = computed(() => ({
		key: this.ahead() === null ? 'day_limits' : 'day_limits_ahead',
		words: { from: this.words.day(this.first()), to: this.words.day(this.last()), days: this.ahead() },
	}));
	protected readonly opens = computed(() => structOf(this.value() || this.first()));

	protected readonly chosen = (date: NgbDateStruct): boolean => dayOf(date) === this.value();

	protected pick(date: NgbDateStruct, menu: NgbDropdown): void {
		this.value.set(dayOf(date));
		menu.close();
		this.box().nativeElement.focus();
	}

	/** From the keyboard the calendar opens with the focus on its day, where the arrows move it. */
	protected keyed(event: KeyboardEvent, menu: NgbDropdown): void {
		if (!OPENING_KEYS.has(event.key)) return;
		event.preventDefault();
		menu.open();
		afterNextRender(
			() => {
				const calendar = this.calendar();
				// Esc in that same instant shut it again.
				if (!calendar) return;
				calendar.focusDate(this.opens());
				calendar.focus();
			},
			{ injector: this.injector },
		);
	}
}
