import {
	ChangeDetectionStrategy,
	Component,
	computed,
	effect,
	ElementRef,
	inject,
	input,
	linkedSignal,
	output,
	signal,
} from '@angular/core';

import {
	type DayLimits,
	dayPlus,
	dayPlusMonths,
	pickedRefused,
	pickedWords,
} from '@saha-textile/release-console-contracts';

import { KitIconDirective } from '../kit/ic';
import { WEEK } from '../screens/calendar-tiles';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];
const plusMonths = (month: string, by: number): string => dayPlusMonths(`${month}-01`, by).slice(0, 7);
/** How many years a page of the year list holds. */
const YEARS = 12;

/** A month's days in weeks of seven from Monday, empty before its first and after its last. */
export function weeksOf(month: string): (string | null)[][] {
	const first = `${month}-01`;
	const count = Number(dayPlus(dayPlusMonths(first, 1), -1).slice(8));
	// 1970-01-01 was a Thursday, the fourth day of a week that starts on Monday.
	const before = (Math.floor(Date.parse(`${first}T00:00:00Z`) / 86_400_000) + 3) % 7;
	const cells = [...Array(before).fill(null), ...Array.from({ length: count }, (_, n) => dayPlus(first, n))];
	while (cells.length % 7) cells.push(null);
	return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/**
 * The calendar part of the console's date fields (the developer, 26 Dec 2026: the console's own, in its own style, used
 * again on every page). It knows days alone: which are chosen, which can't be and why. The field around it says what a
 * pick means; the time part (`rc-time-list`) stands beside it where a time is wanted too.
 *
 * Its month and its year each open a list, so a far-off day is a few presses away. From the keyboard the arrows move by
 * a day and a week, Page Up and Page Down by a month (with Shift by a year), Home and End to the week's ends; Enter or
 * Space picks. A day that can't be chosen is grey, still takes the focus and the finger, and says why.
 */
@Component({
	selector: 'rc-calendar',
	imports: [KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'rc-cal' },
	template: `
		<div class="hd">
			<button
				type="button"
				class="btn"
				[attr.aria-label]="view() === 'years' ? 'Earlier years' : 'Earlier month'"
				[attr.data-tip]="view() === 'years' ? 'Earlier years' : 'Earlier month'"
				[disabled]="!canTurn(-1)"
				(click)="turn(-1)"
			>
				<i
					class="ic s"
					rcIc="tabler/chevron-left"
				></i>
			</button>
			<div class="tabsr">
				<button
					type="button"
					[attr.aria-expanded]="view() === 'months'"
					[class.on]="view() === 'months'"
					(click)="show('months')"
				>
					{{ monthName(month()) }}
				</button>
				<button
					type="button"
					[attr.aria-expanded]="view() === 'years'"
					[class.on]="view() === 'years'"
					(click)="show('years')"
				>
					{{ month().slice(0, 4) }}
				</button>
			</div>
			<button
				type="button"
				class="btn"
				[attr.aria-label]="view() === 'years' ? 'Later years' : 'Later month'"
				[attr.data-tip]="view() === 'years' ? 'Later years' : 'Later month'"
				[disabled]="!canTurn(1)"
				(click)="turn(1)"
			>
				<i
					class="ic s"
					rcIc="tabler/chevron-right"
				></i>
			</button>
		</div>
		@switch (view()) {
			@case ('days') {
				<div class="ms">
					@for (m of shown(); track m) {
						<div
							role="grid"
							[attr.aria-label]="monthName(m) + ' ' + m.slice(0, 4)"
						>
							@if (shown().length > 1) {
								<div class="mn">{{ monthName(m) }} {{ m.slice(0, 4) }}</div>
							}
							<div
								class="wk"
								role="row"
							>
								@for (d of week; track d) {
									<span
										class="lbl"
										role="columnheader"
									>
										{{ d.slice(0, 2) }}
									</span>
								}
							</div>
							@for (row of weeks(m); track $index) {
								<div
									class="wk"
									role="row"
								>
									@for (d of row; track $index) {
										@if (d) {
											<button
												type="button"
												role="gridcell"
												class="d"
												[attr.aria-label]="words(d)"
												[attr.aria-selected]="days().includes(d)"
												[attr.aria-disabled]="why(d) ? true : null"
												[attr.data-day]="d"
												[attr.data-tip]="why(d)"
												[attr.tabindex]="d === at() ? 0 : -1"
												[class.mid]="inside(d)"
												[class.now]="d === today()"
												[class.on]="days().includes(d)"
												(click)="press(d)"
												(keydown)="key($event, d)"
											>
												{{ +d.slice(8) }}
											</button>
										} @else {
											<span role="gridcell"></span>
										}
									}
								</div>
							}
						</div>
					}
				</div>
			}
			@case ('months') {
				<div class="ls">
					@for (name of names; track name) {
						<button
							type="button"
							class="d"
							[class.on]="month() === monthOf($index)"
							[disabled]="!holds(monthOf($index))"
							(click)="go(monthOf($index))"
						>
							{{ name }}
						</button>
					}
				</div>
			}
			@case ('years') {
				<div class="ls">
					@for (y of years(); track y) {
						<button
							type="button"
							class="d"
							[class.on]="month().slice(0, 4) === '' + y"
							[disabled]="!holdsYear(y)"
							(click)="goYear(y)"
						>
							{{ y }}
						</button>
					}
				</div>
			}
		}
	`,
})
export class Calendar {
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	/** The chosen day, or the first and the last of a range. */
	readonly days = input.required<readonly string[]>();
	readonly limits = input.required<DayLimits>();
	/** Today in India, by the console's API. */
	readonly today = input.required<string>();
	/** Months side by side: two for a range where there is room. */
	readonly months = input(1);
	readonly picked = output<string>();
	/** A day that can't be chosen was pressed: why, for the line above; empty once the calendar moves on. */
	readonly told = output<string>();

	protected readonly week = WEEK;
	protected readonly names = MONTHS;
	protected readonly weeks = weeksOf;
	protected readonly words = pickedWords;
	protected readonly view = signal<'days' | 'months' | 'years'>('days');
	/** The day the keyboard stands on: the one just picked, else a range's first, else today, held inside the limits. */
	protected readonly at = linkedSignal<readonly string[], string>({
		source: () => this.days(),
		computation: (days, before) =>
			before && days.includes(before.value) ? before.value : this.held(days[0] ?? this.today()),
	});
	/** The first month on show. It stays where it is while the keyboard's day is on show. */
	protected readonly month = linkedSignal<string, string>({
		source: () => this.at().slice(0, 7),
		computation: (month, before) => {
			const others = this.months() - 1;
			if (before && before.value <= month && month <= plusMonths(before.value, others)) return before.value;
			// Of two months the later one is the day's own where the next has no day to choose: November and December.
			const earlier = plusMonths(month, -others);
			return this.holds(plusMonths(month, others)) || !this.holds(earlier) ? month : earlier;
		},
	});
	protected readonly shown = computed(() =>
		Array.from({ length: this.months() }, (_, n) => plusMonths(this.month(), n)),
	);
	private readonly yearsFrom = signal(0);
	protected readonly years = computed(() => Array.from({ length: YEARS }, (_, n) => this.yearsFrom() + n));
	private entering = false;

	constructor() {
		// The day the keyboard moved to takes the focus once it is drawn.
		effect(() => {
			const day = this.at();
			this.shown();
			if (!this.entering || this.view() !== 'days') return;
			this.entering = false;
			queueMicrotask(() => this.host.nativeElement.querySelector<HTMLElement>(`[data-day="${day}"]`)?.focus());
		});
	}

	/** The keyboard goes into the calendar. */
	focus(): void {
		this.host.nativeElement.querySelector<HTMLElement>('[data-day][tabindex="0"]')?.focus();
	}

	protected monthName(month: string): string {
		return FULL_MONTHS[Number(month.slice(5, 7)) - 1] as string;
	}
	protected monthOf(index: number): string {
		return `${this.month().slice(0, 4)}-${String(index + 1).padStart(2, '0')}`;
	}
	protected why(day: string): string | null {
		return pickedRefused([day], this.limits());
	}
	protected inside(day: string): boolean {
		const [from, to] = this.days();
		return !!from && !!to && from < day && day < to;
	}

	private held(day: string): string {
		const { first, last } = this.limits();
		if (first && day < first) return first;
		return last && day > last ? last : day;
	}
	/** Whether a month has a day that can be chosen. */
	protected holds(month: string): boolean {
		const { first, last } = this.limits();
		return (!first || month >= first.slice(0, 7)) && (!last || month <= last.slice(0, 7));
	}
	protected holdsYear(year: number): boolean {
		const { first, last } = this.limits();
		return (!first || year >= Number(first.slice(0, 4))) && (!last || year <= Number(last.slice(0, 4)));
	}
	protected canTurn(by: 1 | -1): boolean {
		if (this.view() === 'years') return this.holdsYear(by < 0 ? this.yearsFrom() - 1 : this.yearsFrom() + YEARS);
		const edge = by < 0 ? this.month() : (this.shown().at(-1) as string);
		return this.holds(plusMonths(edge, by));
	}
	protected turn(by: 1 | -1): void {
		this.told.emit('');
		if (this.view() === 'years') this.yearsFrom.update((from) => from + by * YEARS);
		else this.month.set(plusMonths(this.month(), by));
	}
	/** Opens the month or the year list, or closes it again. */
	protected show(list: 'months' | 'years'): void {
		this.told.emit('');
		if (list === 'years') this.yearsFrom.set(Number(this.month().slice(0, 4)) - (YEARS - 5));
		this.view.update((now) => (now === list ? 'days' : list));
	}
	protected go(month: string): void {
		this.month.set(month);
		this.at.set(this.held(`${month}-01`));
		this.view.set('days');
	}
	/** The same month of another year, or the nearest one that has a day to choose. */
	protected goYear(year: number): void {
		this.go(this.held(`${year}${this.month().slice(4)}-01`).slice(0, 7));
	}

	protected press(day: string): void {
		this.at.set(day);
		const why = this.why(day);
		if (why) this.told.emit(`${pickedWords(day)}: ${why}`);
		else this.picked.emit(day);
	}

	protected key(e: KeyboardEvent, day: string): void {
		const weekday = weeksOf(day.slice(0, 7))
			.find((row) => row.includes(day))
			?.indexOf(day) as number;
		const to: Record<string, () => string> = {
			ArrowLeft: () => dayPlus(day, -1),
			ArrowRight: () => dayPlus(day, 1),
			ArrowUp: () => dayPlus(day, -7),
			ArrowDown: () => dayPlus(day, 7),
			PageUp: () => dayPlusMonths(day, e.shiftKey ? -12 : -1),
			PageDown: () => dayPlusMonths(day, e.shiftKey ? 12 : 1),
			Home: () => dayPlus(day, -weekday),
			End: () => dayPlus(day, 6 - weekday),
		};
		const move = to[e.key];
		if (!move) return;
		e.preventDefault();
		const next = move();
		// It goes no further than the months that hold a day to choose, and says why there.
		if (!this.holds(next.slice(0, 7))) {
			this.told.emit(`${pickedWords(next)}: ${this.why(next)}`);
			return;
		}
		this.told.emit('');
		this.entering = true;
		this.at.set(next);
	}
}
