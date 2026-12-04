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
import { DomSanitizer } from '@angular/platform-browser';

/** One line of an area chart: its colour and its values, oldest first. */
export interface AreaSeries {
	colour: string;
	values: number[];
}

let uid = 0;
const f = (n: number) => n.toFixed(1);

/** The SVG of the D2 pictures' area chart (redesign.html drawArea), from real values. */
export function areaSvg(series: AreaSeries[], width: number, height: number, max: number, bare: boolean): string {
	const W = Math.max(40, width);
	const H = height;
	const n = Math.max(2, ...series.map((s) => s.values.length));
	const pad = bare ? 2 : 6;
	const x = (i: number) => (i * W) / (n - 1);
	const y = (v: number) => H - pad - (Math.min(v, max) / max) * (H - pad * 2);
	let defs = '<defs>';
	let grid = '';
	let body = '';
	if (!bare)
		for (let k = 1; k < 4; k++)
			grid += `<line x1="0" x2="${W}" y1="${f((H * k) / 4)}" y2="${f((H * k) / 4)}" stroke="rgba(94,214,255,.08)"/>`;
	for (const s of series) {
		if (!s.values.length) continue;
		const id = `ka${++uid}`;
		defs += `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.colour}" stop-opacity="0.38"/><stop offset="1" stop-color="${s.colour}" stop-opacity="0"/></linearGradient>`;
		const pts = s.values.map((v, i) => [x(i), y(v)] as const);
		const line = 'M' + pts.map((p) => `${f(p[0])},${f(p[1])}`).join('L');
		body += `<path d="${line}L${W},${H}L0,${H}Z" fill="url(#${id})"/><path d="${line}" fill="none" stroke="${s.colour}" stroke-width="${bare ? 1.4 : 1.8}" stroke-linejoin="round" style="filter:drop-shadow(0 0 4px ${s.colour})"/>`;
		const last = pts[pts.length - 1] as readonly [number, number];
		body += `<circle cx="${f(last[0])}" cy="${f(last[1])}" r="${bare ? 2.2 : 3}" fill="${s.colour}"/>`;
		if (!bare) body += `<circle cx="${f(last[0])}" cy="${f(last[1])}" r="7" fill="${s.colour}" opacity=".22"/>`;
	}
	return `<svg class="xsvg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs}</defs>${grid}${body}</svg>`;
}

/**
 * The kit's area chart (`.xchart`), as drawn in the approved D2 pictures: a glowing line over a
 * fading area, a dot on the newest value, faint grid lines. It redraws at its box's width.
 */
@Component({
	selector: 'rc-k-area',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'xchart', '[innerHTML]': 'svg()' },
	template: '',
})
export class KitArea {
	readonly series = input.required<AreaSeries[]>();
	readonly height = input(80);
	readonly max = input(100);
	/** Without grid lines and halo, for small charts inside a tile. */
	readonly bare = input(false);
	private readonly width = signal(300);
	private readonly sanitizer = inject(DomSanitizer);
	// Built only from numbers and the kit's own colours, never from text a provider sent.
	protected readonly svg = computed(() =>
		this.sanitizer.bypassSecurityTrustHtml(
			areaSvg(this.series(), this.width(), this.height(), this.max(), this.bare()),
		),
	);

	constructor() {
		const el = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
		if (typeof ResizeObserver !== 'function') return;
		const ro = new ResizeObserver(() => this.width.set(el.clientWidth || 300));
		ro.observe(el);
		inject(DestroyRef).onDestroy(() => ro.disconnect());
	}
}
