import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { KitArea } from '../kit/area';
import { type Beat, KitBeats } from '../kit/beats';
import { KIT_COLOURS } from '../kit/ring';

/** One figure card of the Load balancing and Scaling screens: Fleet home's own figure card (label, value, line). */
export interface LbFigure {
	label: string;
	value: string;
	unit?: string;
	sub: string;
	tone: 'c' | 'g' | 'a' | 'r' | 'v' | 'm';
	subTone?: 'c' | 'g' | 'a' | 'r' | 'v' | 'm';
	/** The card's line over the last hour; heartbeat bars instead when `beats` is set. */
	line?: number[];
	beats?: Beat[];
	/** The amber card edge of a figure that needs a look. */
	hot?: boolean;
	/** The phone's short label ("visitors/s") and value. */
	phone?: { label: string; value: string };
}

/**
 * The figures row: on the desktop Fleet home's `.xrow c5` of `.xp > .xk` cards with their line or beats (droplet brief
 * pictures 1–7: "the figure cards with their lines and beats"), on the phone the three-figure `.xp` of Fleet's phone
 * page.
 */
@Component({
	selector: 'rc-lb-figures',
	imports: [KitArea, KitBeats],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (phone()) {
			<div
				class="xp"
				style="padding: 12px"
			>
				<div
					style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; width: 100%; text-align: center"
				>
					@for (f of figures(); track f.label) {
						<div class="xk">
							<span class="l">{{ f.phone?.label ?? f.label }}</span>
							<span
								style="font-size: 18px"
								[class]="'n t' + f.tone"
							>
								{{ f.phone?.value ?? f.value }}
							</span>
						</div>
					}
				</div>
			</div>
		} @else {
			<div class="xrow c5">
				@for (f of figures(); track f.label) {
					<div [class]="f.hot ? 'xp hot' : 'xp'">
						<div class="xk">
							<span class="l">{{ f.label }}</span>
							<span [class]="'n t' + f.tone">
								{{ f.value }}
								@if (f.unit) {
									<small>{{ f.unit }}</small>
								}
							</span>
							<span [class]="'d t' + (f.subTone ?? 'm')">{{ f.sub }}</span>
						</div>
						@if (f.beats) {
							<rc-k-beats
								[beats]="f.beats"
								[seed]="$index + 21"
							/>
						} @else {
							<rc-k-area
								[series]="[{ colour: colour(f.tone), values: f.line ?? [] }]"
								[height]="34"
								[max]="top(f.line ?? [])"
								[bare]="true"
							/>
						}
					</div>
				}
			</div>
		}
	`,
})
export class LbFigures {
	readonly figures = input.required<LbFigure[]>();
	readonly phone = input(false);

	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
	/** The line's top with a little room, as Fleet's cards draw it. */
	protected top(values: number[]): number {
		return Math.max(1, ...values) * 1.15;
	}
}
