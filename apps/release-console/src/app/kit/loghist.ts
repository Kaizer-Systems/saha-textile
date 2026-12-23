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

/** One minute of a log: how many lines it wrote, and how many of them were errors. */
export interface LogBin {
	lines: number;
	errors: number;
}

const f = (n: number) => n.toFixed(1);

/**
 * `<rc-k-loghist [bins]>`: the D2.5 picture's lines-per-minute histogram (d-script `hist`): a faint
 * cyan bar a minute, its errors stacked in red on top. It redraws at its box's width.
 */
@Component({
	selector: 'rc-k-loghist',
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
					rx="1.5"
					opacity=".55"
					[attr.x]="b.x"
					[attr.y]="b.y"
					[attr.width]="draw().bw"
					[attr.height]="b.h"
					[attr.fill]="cyan"
				/>
				@if (b.eh) {
					<rect
						rx="1.5"
						[attr.x]="b.x"
						[attr.y]="b.ey"
						[attr.width]="draw().bw"
						[attr.height]="b.eh"
						[attr.fill]="red"
					/>
				}
			}
		</svg>
	`,
})
export class KitLogHist {
	readonly bins = input.required<LogBin[]>();
	readonly height = input(44);
	protected readonly cyan = KIT_COLOURS['c'];
	protected readonly red = KIT_COLOURS['r'];
	private readonly width = signal(600);
	protected readonly draw = computed(() => {
		const W = Math.max(100, this.width());
		const H = this.height();
		const bins = this.bins();
		const n = Math.max(1, bins.length);
		const top = Math.max(1, ...bins.map((b) => b.lines));
		const bw = W / n;
		return {
			w: W,
			bw: f(Math.max(1, bw - 2)),
			bars: bins.map((b, i) => {
				const others = b.lines - b.errors;
				const h = (others / top) * (H - 4);
				const eh = (b.errors / top) * (H - 4);
				return { x: f(i * bw + 1), y: f(H - h), h: f(h), ey: f(H - h - eh), eh: eh ? f(eh) : null };
			}),
		};
	});
	protected readonly summary = computed(() => {
		const bins = this.bins();
		const lines = bins.reduce((a, b) => a + b.lines, 0);
		const errors = bins.reduce((a, b) => a + b.errors, 0);
		return `${lines} lines in ${bins.length} minutes, ${errors} errors`;
	});

	constructor() {
		const el = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
		if (typeof ResizeObserver !== 'function') return;
		const ro = new ResizeObserver(() => this.width.set(el.clientWidth || 600));
		ro.observe(el);
		inject(DestroyRef).onDestroy(() => ro.disconnect());
	}
}
