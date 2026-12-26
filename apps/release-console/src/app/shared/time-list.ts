import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, inject, input, output } from '@angular/core';

/** Minutes between two rows: a plan is made by the quarter hour. */
const STEP = 15;
const two = (n: number) => String(n).padStart(2, '0');
/** Every quarter hour of a day: "00:00" to "23:45". */
export const QUARTERS: readonly string[] = Array.from(
	{ length: (24 * 60) / STEP },
	(_, n) => `${two(Math.floor((n * STEP) / 60))}:${two((n * STEP) % 60)}`,
);
/** The end of a day, in a list of ends. */
export const DAY_END = '24:00';

/**
 * The time part of the console's date fields: a list of quarter hours in India's time, the kit's own rows (`.xpal .it`),
 * beside or under the calendar. A list of ends begins after the day's first minute and closes with the day's end.
 * The arrows move by a row, Page Up and Page Down by an hour, Home and End to the day's ends.
 */
@Component({
	selector: 'rc-time-list',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'rc-times' },
	template: `
		<div class="lbl">{{ label() }}</div>
		<div
			class="rows"
			role="listbox"
			tabindex="0"
			[attr.aria-label]="label()"
			[attr.aria-activedescendant]="id() + '-' + value()"
			(keydown)="key($event)"
		>
			@for (t of ends() ? endTimes : quarters; track t) {
				<div
					class="it"
					role="option"
					[id]="id() + '-' + t"
					[class.on]="t === value()"
					[attr.aria-selected]="t === value()"
					(click)="picked.emit(t)"
				>
					{{ t }}
					@if (t === dayEnd) {
						<span class="tm">day’s end</span>
					}
				</div>
			}
		</div>
	`,
})
export class TimeList {
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	readonly id = input.required<string>();
	readonly label = input.required<string>();
	readonly value = input.required<string>();
	/** A list of ends: no 00:00, and "24:00, end of the day" last. */
	readonly ends = input(false);
	readonly picked = output<string>();
	protected readonly quarters = QUARTERS;
	protected readonly endTimes = [...QUARTERS.slice(1), DAY_END];
	protected readonly dayEnd = DAY_END;

	constructor() {
		afterNextRender(() => this.reveal(this.value()));
	}

	/** Brings a row into the list's middle, without moving the page. */
	private reveal(time: string): void {
		const rows = this.host.nativeElement.querySelector<HTMLElement>('.rows') as HTMLElement;
		const row = rows.children[(this.ends() ? this.endTimes : QUARTERS).indexOf(time)] as HTMLElement | undefined;
		if (row) rows.scrollTop = row.offsetTop - rows.offsetTop - (rows.clientHeight - row.offsetHeight) / 2;
	}

	protected key(e: KeyboardEvent): void {
		const times = this.ends() ? this.endTimes : QUARTERS;
		const at = times.indexOf(this.value());
		const to: Record<string, number> = {
			ArrowUp: at - 1,
			ArrowDown: at + 1,
			PageUp: at - 60 / STEP,
			PageDown: at + 60 / STEP,
			Home: 0,
			End: times.length - 1,
		};
		const next = to[e.key];
		if (next === undefined) return;
		e.preventDefault();
		const time = times[Math.max(0, Math.min(next, times.length - 1))] as string;
		this.picked.emit(time);
		this.reveal(time);
	}
}
