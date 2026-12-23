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

/** A dashed line across the chart at one value, with its words at the right (D2's memory limit). */
export interface AreaLimit {
	at: number;
	label: string;
}
/** A violet flag at one point of the line (D2's release marks). */
export interface AreaMark {
	at: number;
	label: string;
	/** What hovering the flag says (APM's release: its commits since the one before, G-05); none draws no hover. */
	title?: string;
}
/** What else the D2 drawer draws: lines stacked on each other, a limit line, flags. */
export interface AreaExtras {
	stack?: boolean;
	limit?: AreaLimit | null;
	marks?: AreaMark[];
}

let uid = 0;
const f = (n: number) => n.toFixed(1);
/** Text for inside the SVG: never markup. */
const text = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A hover's words inside the SVG: every character that could start markup or end an attribute is escaped. */
const hoverText = (t: string) => text(t.slice(0, 300)).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const RED = '#ff4f6d';
const VIOLET = '#9b7bff';

/** The SVG of the D2 pictures' area chart (redesign.html drawArea), from real values. */
export function areaSvg(
	series: AreaSeries[],
	width: number,
	height: number,
	max: number,
	bare: boolean,
	extras: AreaExtras = {},
): string {
	const W = Math.max(40, width);
	const H = height;
	const stack = !!extras.stack;
	const n = Math.max(2, ...series.map((s) => s.values.length));
	const pad = bare ? 2 : 6;
	const x = (i: number) => (i * W) / (n - 1);
	const y = (v: number) => H - pad - (Math.min(v, max) / max) * (H - pad * 2);
	const acc: number[] = Array.from({ length: n }, () => 0);
	let defs = '<defs>';
	let grid = '';
	let body = '';
	let extra = '';
	if (!bare)
		for (let k = 1; k < 4; k++)
			grid += `<line x1="0" x2="${W}" y1="${f((H * k) / 4)}" y2="${f((H * k) / 4)}" stroke="rgba(94,214,255,.08)"/>`;
	for (const s of series) {
		if (!s.values.length) continue;
		const id = `ka${++uid}`;
		defs += `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.colour}" stop-opacity="${stack ? 0.55 : 0.38}"/><stop offset="1" stop-color="${s.colour}" stop-opacity="0"/></linearGradient>`;
		const pts = s.values.map((v, i) => [x(i), y(stack ? (acc[i] as number) + v : v)] as const);
		const line = 'M' + pts.map((p) => `${f(p[0])},${f(p[1])}`).join('L');
		const area = stack
			? line +
				'L' +
				s.values
					.map((_, i) => [x(i), y(acc[i] as number)] as const)
					.reverse()
					.map((p) => `${f(p[0])},${f(p[1])}`)
					.join('L') +
				'Z'
			: `${line}L${W},${H}L0,${H}Z`;
		body += `<path d="${area}" fill="url(#${id})"/><path d="${line}" fill="none" stroke="${s.colour}" stroke-width="${bare ? 1.4 : 1.8}" stroke-linejoin="round" style="filter:drop-shadow(0 0 4px ${s.colour})"/>`;
		const last = pts[pts.length - 1] as readonly [number, number];
		body += `<circle cx="${f(last[0])}" cy="${f(last[1])}" r="${bare ? 2.2 : 3}" fill="${s.colour}"/>`;
		if (!bare) body += `<circle cx="${f(last[0])}" cy="${f(last[1])}" r="7" fill="${s.colour}" opacity=".22"/>`;
		if (stack) s.values.forEach((v, i) => (acc[i] = (acc[i] as number) + v));
	}
	if (extras.limit) {
		const ly = Math.max(1, Math.min(H - 1, y(extras.limit.at)));
		extra += `<line x1="0" x2="${W}" y1="${f(ly)}" y2="${f(ly)}" stroke="${RED}" stroke-dasharray="4 4" stroke-width="1.2"/><text x="${W - 4}" y="${f(Math.max(10, ly - 4))}" text-anchor="end" fill="${RED}">${text(extras.limit.label)}</text>`;
	}
	for (const m of extras.marks ?? []) {
		const mx = x(m.at);
		const wd = m.label.length * 5.6 + 8;
		const flag = `<line x1="${f(mx)}" x2="${f(mx)}" y1="0" y2="${H}" stroke="${VIOLET}" stroke-dasharray="2 3"/><rect x="${f(Math.min(mx + 2, W - wd))}" y="2" width="${f(wd)}" height="13" rx="3" fill="rgba(155,123,255,.28)" stroke="${VIOLET}" stroke-width=".8"/><text x="${f(Math.min(mx + 6, W - wd + 4))}" y="12" fill="#e9e1ff">${text(m.label)}</text>`;
		// A hover's words come from GitHub (commit messages): escaped as text and cut at 300 characters.
		extra += m.title ? `<g><title>${hoverText(m.title)}</title>${flag}</g>` : flag;
	}
	return `<svg class="xsvg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs}</defs>${grid}${body}${extra}</svg>`;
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
	/** Each line drawn on top of the ones before it (memory by container). */
	readonly stack = input(false);
	/** A dashed red line at a value, with its words (a memory limit). */
	readonly limit = input<AreaLimit | null>(null);
	/** Violet flags at points of the line. */
	readonly marks = input<AreaMark[]>([]);
	private readonly width = signal(300);
	private readonly sanitizer = inject(DomSanitizer);
	// Built from numbers, the kit's own colours and escaped words only, never markup a provider sent.
	protected readonly svg = computed(() =>
		this.sanitizer.bypassSecurityTrustHtml(
			areaSvg(this.series(), this.width(), this.height(), this.max(), this.bare(), {
				stack: this.stack(),
				limit: this.limit(),
				marks: this.marks(),
			}),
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
