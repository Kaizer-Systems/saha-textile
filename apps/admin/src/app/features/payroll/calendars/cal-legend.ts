import { NgTemplateOutlet } from '@angular/common';
import { Component, input, model } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import type { LegendChip, LegendRow } from './calendar-model';

/**
 * The calendars' legend (section 14, K A): each kind of day as an Insights chip with its colour or pattern, in labelled
 * rows when long (one row when short); a click turns that kind on and off on the calendar (`hidden`). Patterns mean
 * nothing depends on colour alone.
 */
@Component({
	selector: 'app-cal-legend',
	imports: [TranslocoModule, NgTemplateOutlet],
	template: `
		@let all = rows();
		@if (all.length === 1 && !all[0]?.label) {
			<div
				role="group"
				[class]="'ins-chips ' + cls()"
				[attr.aria-label]="'cal_kinds' | transloco"
			>
				@for (item of all[0]?.items ?? []; track $index) {
					@if (chipOf(item); as c) {
						<ng-container *ngTemplateOutlet="chip; context: { $implicit: c }" />
					}
				}
			</div>
		} @else {
			<div
				role="group"
				[class]="'cal-legend ' + cls()"
				[attr.aria-label]="'cal_kinds' | transloco"
			>
				@for (row of all; track row.label) {
					<span class="ins-fbar-label">{{ row.label }}</span>
					<div class="ins-chips">
						@for (item of row.items; track $index) {
							@if (chipOf(item); as c) {
								<ng-container *ngTemplateOutlet="chip; context: { $implicit: c }" />
							} @else {
								<span class="ins-fbar-label ms-3">{{ labelOf(item) }}</span>
							}
						}
					</div>
				}
			</div>
		}
		<ng-template
			#chip
			let-c
		>
			<button
				type="button"
				class="ins-chip"
				[attr.data-cal-k]="c.kind"
				[attr.aria-pressed]="!hidden().includes(c.kind)"
				(click)="toggle(c.kind)"
			>
				@if (c.swatch === 'locked') {
					<i class="ri-lock-line me-1"></i>
				} @else if (c.swatch === 'change') {
					<span class="cal-swatch cal-swatch-ask">?</span>
				} @else {
					<span
						class="cal-swatch"
						[style]="c.swatch"
					></span>
				}
				{{ c.words }}
			</button>
		</ng-template>
	`,
})
export class CalLegend {
	readonly rows = input<readonly LegendRow[]>([]);
	readonly cls = input('mb-3');
	/** The kinds turned off. */
	readonly hidden = model<readonly string[]>([]);

	readonly chipOf = (item: LegendRow['items'][number]): LegendChip | null => ('kind' in item ? item : null);
	/** A label inside a row (the template asks only for items that are not chips). */
	readonly labelOf = (item: LegendRow['items'][number]) => (item as { label: string }).label;

	toggle(kind: string): void {
		const now = this.hidden();
		this.hidden.set(now.includes(kind) ? now.filter((k) => k !== kind) : [...now, kind]);
	}
}

/** Whether a part showing these kinds is turned off in the legend (it is then dimmed). */
export function dimmed(ks: string, hidden: readonly string[]): boolean {
	return !!ks && ks.split(' ').some((k) => hidden.includes(k));
}
