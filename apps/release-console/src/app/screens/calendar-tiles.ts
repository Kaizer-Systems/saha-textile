import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { indiaDay, type ProductTable } from '@saha-textile/release-console-contracts';

import { KitPanel } from '../kit/panel';

/** The week as the release calendar's table heads its columns (Ship › Plan › Release calendar). */
export const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Whether a product table is the release calendar's month: one column per weekday, Monday first. */
export const isCalendar = (t: ProductTable): boolean => t.columns.map((c) => c.label).join() === WEEK.join();

/** Today in India (the owner's clock, as the calendar's quiet hours are), `YYYY-MM-DD`. */
export const todayInIndia = (now: Date = new Date()): string => indiaDay(now);

/** A day tile, styled as the approved frame draws it (d-36): blank before the 1st, a day, or today. */
export interface DayTile {
	key: string;
	text: string;
	today: boolean;
	style: string;
}

const TILE = 'min-height:64px;border-radius:12px;padding:8px;font:600 13px var(--f-mono);';
const PLAIN = `${TILE}border:1px solid var(--ln);background:rgba(255,255,255,.025);`;
const BLANK = `${TILE}border:1px solid var(--ln);background:transparent;`;
const TODAY = `${TILE}border:1px solid var(--c);background:linear-gradient(135deg,rgba(94,214,255,.16),rgba(155,123,255,.1));box-shadow:0 0 18px -8px var(--c)`;

/**
 * The month's tiles, week by week: each cell's words as the API writes them ("3 ⛔ freeze · Production ✓ 2
 * releases · Staging"), today's tile lit when the month (its title's `· YYYY-MM`) is this one.
 */
export function dayTiles(t: ProductTable, today: string): DayTile[] {
	const month = / · (\d{4}-\d{2})$/.exec(t.title)?.[1];
	const day = month === today.slice(0, 7) ? String(Number(today.slice(8, 10))) : '';
	return t.rows.flatMap((r, w) =>
		t.columns.map((c) => {
			const text = String(r.cells[c.key] ?? '');
			const isToday = !!day && text.split(' ')[0] === day;
			return { key: `${w}-${c.key}`, text, today: isToday, style: isToday ? TODAY : text ? PLAIN : BLANK };
		}),
	);
}

/**
 * Ship › Plan › Release calendar on a desktop, as the approved frame draws it (d-36): the month as a grid of day
 * tiles under the weekday labels, today's tile lit with its "today" chip. Freezes and releases stay in the tiles'
 * words. The phone keeps the kit's list (its own frame).
 */
@Component({
	selector: 'rc-calendar-tiles',
	imports: [KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-panel [title]="title()">
			<div style="display: grid; grid-template-columns: repeat(7, 1fr); gap: 8px">
				@for (d of week; track d) {
					<span
						class="lbl"
						style="text-align: center"
					>
						{{ d }}
					</span>
				}
				@for (c of tiles(); track c.key) {
					<div [style]="c.style">
						{{ c.text }}
						@if (c.today) {
							<div
								class="chipg c"
								style="margin-top: 8px; font-size: 9px"
							>
								today
							</div>
						}
					</div>
				}
			</div>
		</rc-k-panel>
	`,
})
export class CalendarTiles {
	readonly table = input.required<ProductTable>();
	/** Today, `YYYY-MM-DD` (India); by the clock when not given, read again with each new table. */
	readonly today = input<string | null>(null);
	protected readonly week = WEEK;
	protected readonly title = computed(() => `${this.table().title} · ${this.table().rows.length}`);
	protected readonly tiles = computed(() => dayTiles(this.table(), this.today() ?? todayInIndia()));
}
