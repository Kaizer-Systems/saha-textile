import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { KIT_COLOURS } from './ring';

/** One slice of the donut: its name, its share in percent and its tone letter. */
export interface DonutPart {
	label: string;
	pct: number;
	tone: string;
}

const R = 34;
const C = 2 * Math.PI * R;
const f = (n: number) => n.toFixed(1);

/**
 * `<rc-k-donut [parts] centre under>`: the D2 Server picture's "what fills it" donut (d-script
 * `donut`): a slice per part round a 96-pixel ring, "Free" faint, the figure in the middle and a
 * legend of squares beside it.
 */
@Component({
	selector: 'rc-k-donut',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'xchart' },
	template: `
		<div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
			<svg
				width="96"
				height="96"
				viewBox="0 0 96 96"
				role="img"
				[attr.aria-label]="centre() + ' ' + under()"
			>
				@for (s of slices(); track s.label) {
					<circle
						cx="48"
						cy="48"
						fill="none"
						stroke-width="12"
						transform="rotate(-90 48 48)"
						[attr.r]="r"
						[attr.stroke]="s.colour"
						[attr.stroke-opacity]="s.label === 'Free' ? 0.25 : 1"
						[attr.stroke-dasharray]="s.dash"
						[attr.stroke-dashoffset]="s.offset"
					/>
				}
				<text
					x="48"
					y="46"
					text-anchor="middle"
					font-family="Chakra Petch, sans-serif"
					font-size="15"
					font-weight="600"
					fill="#e2f6ff"
				>
					{{ centre() }}
				</text>
				<text
					x="48"
					y="60"
					text-anchor="middle"
					font-family="IBM Plex Mono, monospace"
					font-size="8"
					fill="#86a7bb"
				>
					{{ under() }}
				</text>
			</svg>
			<div style="display: grid; gap: 3px">
				@for (s of slices(); track s.label) {
					<span class="xm">
						<span [style.color]="s.colour">■</span>
						{{ s.label }} {{ s.pct }}%
					</span>
				}
			</div>
		</div>
	`,
})
export class KitDonut {
	readonly parts = input.required<DonutPart[]>();
	/** The figure in the middle ("53%") and the words under it ("of 80 GB"). */
	readonly centre = input('');
	readonly under = input('');
	protected readonly r = R;
	protected readonly slices = computed(() => {
		let off = 0;
		return this.parts().map((p) => {
			const pct = Math.max(0, Math.min(100, Math.round(p.pct)));
			const len = (C * pct) / 100;
			const s = {
				label: p.label,
				pct,
				colour: KIT_COLOURS[p.tone] ?? KIT_COLOURS['c'],
				dash: `${f(len)} ${f(C)}`,
				offset: f(-off),
			};
			off += len;
			return s;
		});
	});
}
