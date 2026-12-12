import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	computed,
	inject,
	input,
	signal,
} from '@angular/core';

import { KIT_COLOURS } from './ring';

const f = (n: number) => n.toFixed(1);
const GAP = 6;
const LABEL_W = 76;

/**
 * `<rc-k-bars [values]>`: the D2 Server picture's per-core bars (d-script `bars`): one bar a core,
 * amber above 80%, each named "core 1 · 31%" at its top while the names fit, else one line for all
 * of them ("16 cores · average 4% · busiest 9%"). It redraws at its box's width.
 */
@Component({
	selector: 'rc-k-bars',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'xchart', role: 'img', '[attr.aria-label]': 'summary()' },
	template: `
		<svg
			class="xsvg"
			[attr.width]="draw().w"
			[attr.height]="height()"
		>
			@for (b of draw().bars; track $index) {
				<rect
					rx="3"
					opacity=".85"
					[attr.x]="b.x"
					[attr.y]="b.y"
					[attr.width]="draw().bw"
					[attr.height]="b.h"
					[attr.fill]="b.fill"
				/>
				@if (draw().named) {
					<text
						y="10"
						fill="#86a7bb"
						[attr.x]="b.tx"
					>
						core {{ $index + 1 }} · {{ b.v }}%
					</text>
				}
			}
			@if (!draw().named && draw().bars.length) {
				<text
					x="4"
					y="10"
					fill="#86a7bb"
				>
					{{ draw().bars.length }} cores · average {{ draw().average }}% · busiest {{ draw().busiest }}%
				</text>
			}
		</svg>
	`,
})
export class KitBars {
	/** Each core's busy share, in percent. */
	readonly values = input.required<number[]>();
	readonly height = input(46);
	/**
	 * The colours: `d2` as the D2 Server picture (amber above 80%), `load` as the R2 Server picture G-13 (red from 85%,
	 * amber from 60%, cyan below).
	 */
	readonly scale = input<'d2' | 'load'>('d2');
	private readonly width = signal(200);
	protected readonly draw = computed(() => {
		const W = Math.max(60, this.width());
		const H = this.height();
		const values = this.values();
		const n = Math.max(1, values.length);
		const bw = (W - GAP * (n - 1)) / n;
		const shares = values.map((v) => Math.round(Math.max(0, Math.min(100, v))));
		const load = this.scale() === 'load';
		const fill = (v: number) =>
			load
				? v >= 85
					? KIT_COLOURS['r']
					: v >= 60
						? KIT_COLOURS['a']
						: KIT_COLOURS['c']
				: v > 80
					? KIT_COLOURS['a']
					: KIT_COLOURS['c'];
		return {
			w: W,
			bw: f(bw),
			// "core 12 · 100%" needs about 76 pixels; narrower bars share one line of words instead.
			named: bw >= LABEL_W,
			average: Math.round(shares.reduce((a, b) => a + b, 0) / n),
			busiest: Math.max(0, ...shares),
			bars: values.map((raw, i) => {
				const v = Math.round(Math.max(0, Math.min(100, raw)));
				const h = (Math.max(4, v) / 100) * (H - 12);
				const x = i * (bw + GAP);
				return {
					v,
					x: f(x),
					tx: f(x + 4),
					y: f(H - h),
					h: f(h),
					fill: fill(v),
				};
			}),
		};
	});
	protected readonly summary = computed(() =>
		this.values()
			.map((v, i) => `core ${i + 1} ${Math.round(v)}%`)
			.join(', '),
	);

	constructor() {
		const el = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
		if (typeof ResizeObserver !== 'function') return;
		const ro = new ResizeObserver(() => this.width.set(el.clientWidth || 200));
		ro.observe(el);
		inject(DestroyRef).onDestroy(() => ro.disconnect());
	}
}
