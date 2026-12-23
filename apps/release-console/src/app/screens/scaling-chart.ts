import { KIT_COLOURS } from '../kit/ring';

import type { ScalingActivityRow } from '@saha-textile/release-console-contracts';

/**
 * Scaling › Activity's chart (droplet brief Part 1, picture 5): the p95 over the evening (cyan), the shop's copies as a
 * step line (violet), the shop's up line dashed in amber with its words, and a flag for each change and each decision
 * watch mode only wrote. Built from numbers and the kit's colours; words are escaped.
 */
const C = KIT_COLOURS['c'] as string;
const V = KIT_COLOURS['v'] as string;
const A = KIT_COLOURS['a'] as string;
const G = KIT_COLOURS['g'] as string;
const M = KIT_COLOURS['m'] as string;
/** One character's width of the flags' 10 px mono words, in the chart's units. */
const CHAR_W = 6.1;
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface ChartInput {
	/** [time ms, p95 ms] points, oldest first. */
	p95: [number, number][];
	/** The shop's copies over the window: [time ms, count] steps, oldest first. */
	copies: [number, number][];
	from: number;
	to: number;
	/** The shop's up line, in ms. */
	upLine: number;
	flags: { at: number; text: string; tone: 'g' | 'a' | 'm' }[];
	/** A time on the screen's clock, hours then minutes ("20:00"): the hour ticks' words, and where the whole hours fall. */
	clock: (t: number) => string;
}

/** The chart's drawing on a desktop (picture 5, 1240 by 170) and on the phone (Part 8, picture 5, 276 by 120). */
const DESK = { W: 1240, H: 170, pad: 20, base: 150, tall: 130, copies: 128, tick: 166, font: 10 };
const PHONE = { W: 276, H: 120, pad: 6, base: 104, tall: 90, copies: 88, tick: 117, font: 8 };

/**
 * The chart's SVG. The phone's is the same chart smaller: flags as lines only (the legend under it names them), the up
 * line without its words, and hour ticks kept clear of the edges.
 */
export function scalingChartSvg(c: ChartInput, phone = false): string {
	const d = phone ? PHONE : DESK;
	const { W, H } = d;
	const span = Math.max(1, c.to - c.from);
	const x = (t: number) => d.pad + ((t - c.from) / span) * (W - d.pad * 2);
	const top = Math.max(c.upLine * 1.5, ...c.p95.map(([, v]) => v), 1);
	const y = (ms: number) => d.base - (ms / top) * d.tall;
	const maxCopies = Math.max(4, ...c.copies.map(([, n]) => n));
	const ys = (n: number) => d.base - (n / maxCopies) * d.copies;
	const line = c.p95.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('');
	let steps = '';
	c.copies.forEach(([t, n], i) => {
		steps += i === 0 ? `M${x(t).toFixed(1)},${ys(n).toFixed(1)}` : `H${x(t).toFixed(1)}V${ys(n).toFixed(1)}`;
	});
	if (steps) steps += `H${x(c.to).toFixed(1)}`;
	// Whole hours on the screen's clock, never the browser's: a browser half an hour from the screen's zone would put
	// every tick at half past ("16:30").
	const hours: number[] = [];
	const minute = c.from - (c.from % 60_000);
	const first = minute - Number(c.clock(minute).slice(-2)) * 60_000;
	for (let t = first + 3_600_000; t <= c.to; t += 3_600_000)
		if (!phone || (x(t) > 16 && x(t) < W - 16)) hours.push(t);
	const ticks = hours
		.map(
			(t) =>
				`<text x="${x(t).toFixed(1)}" y="${d.tick}" text-anchor="middle" fill="${M}" font-family="IBM Plex Mono" font-size="${d.font}">${c.clock(t)}</text>`,
		)
		.join('');
	const colour = { g: G, a: A, m: M };
	// Each flag's words go in the first of three rows where they clear the words before them, right of the line, or
	// left of it where they would run off the chart's right edge.
	const ends = [-Infinity, -Infinity, -Infinity];
	const flags = c.flags
		.map((f) => {
			const at = x(f.at);
			const wide = f.text.length * CHAR_W;
			const left = at + 4 + wide > W;
			const start = left ? at - 4 - wide : at + 4;
			const row = Math.max(
				0,
				ends.findIndex((end) => end + 6 <= start),
			);
			ends[row] = start + wide;
			const fx = at.toFixed(1);
			const tx = (left ? at - 4 : at + 4).toFixed(1);
			return `<line x1="${fx}" x2="${fx}" y1="10" y2="150" stroke="${colour[f.tone]}" stroke-dasharray="3 3"/><text x="${tx}" y="${20 + row * 14}"${left ? ' text-anchor="end"' : ''} fill="${colour[f.tone]}" font-family="IBM Plex Mono" font-size="10">${esc(f.text)}</text>`;
		})
		.join('');
	const grid = (phone ? [30, 60, 90] : [40, 80, 120])
		.map((g) => `<line x1="0" x2="${W}" y1="${g}" y2="${g}" stroke="rgba(94,214,255,.08)"/>`)
		.join('');
	const up = y(c.upLine).toFixed(1);
	if (phone) {
		const marks = c.flags
			.map((f) => {
				const fx = x(f.at).toFixed(1);
				return `<line x1="${fx}" x2="${fx}" y1="6" y2="${d.base}" stroke="${colour[f.tone]}" stroke-dasharray="2 2"/>`;
			})
			.join('');
		return `<svg class="xsvg" role="img" aria-label="Shop p95 and shop copies" style="width: 100%; height: auto; display: block" viewBox="0 0 ${W} ${H}">${grid}<line x1="0" x2="${W}" y1="${up}" y2="${up}" stroke="${A}" stroke-dasharray="3 3"/>${line ? `<path d="${line}" fill="none" stroke="${C}" stroke-width="1.5"/>` : ''}${steps ? `<path d="${steps}" fill="none" stroke="${V}" stroke-width="1.8"/>` : ''}${marks}${ticks}</svg>`;
	}
	return `<svg class="xsvg" role="img" aria-label="Shop p95 and shop copies" style="width: 100%; height: auto; display: block" viewBox="0 0 ${W} ${H}">${grid}<line x1="0" x2="${W}" y1="${up}" y2="${up}" stroke="${A}" stroke-dasharray="4 4" stroke-width="1.2"/><text x="${W - 4}" y="${(y(c.upLine) - 4).toFixed(1)}" text-anchor="end" fill="${A}" font-family="IBM Plex Mono" font-size="10">shop up line ${c.upLine.toLocaleString('en-IN')} ms</text>${line ? `<path d="${line}" fill="none" stroke="${C}" stroke-width="1.8" style="filter:drop-shadow(0 0 4px ${C})"/>` : ''}${steps ? `<path d="${steps}" fill="none" stroke="${V}" stroke-width="2.2" style="filter:drop-shadow(0 0 4px ${V})"/>` : ''}${flags}${ticks}</svg>`;
}

/**
 * The shop's copies over the window from Activity's changes, ending at the count running now. Before the first change
 * it is that change's own "from" (`2 → 3`), else the count running now.
 */
export function copiesSteps(
	rows: ScalingActivityRow[],
	from: number,
	now: number,
	running: number,
): [number, number][] {
	const changes = rows
		.filter((r) => r.part === 'shop' && r.kind === 'change' && Date.parse(r.at) >= from)
		.flatMap((r) => {
			const m = /(?:(\d+)\s*)?→\s*(\d+)/.exec(r.change);
			return m ? [{ at: Date.parse(r.at), from: m[1] ? Number(m[1]) : null, to: Number(m[2]) }] : [];
		})
		.sort((a, b) => a.at - b.at);
	const start = changes[0]?.from ?? running;
	return [[from, start], ...changes.map((c): [number, number] => [c.at, c.to]), [now, running]];
}

/** Each change and decision of the window as a flag: a person's in green, watch only's in grey, a refusal in amber. */
export function flagsOf(rows: ScalingActivityRow[], from: number): ChartInput['flags'] {
	return rows
		.filter((r) => r.part.startsWith('shop') && Date.parse(r.at) >= from && r.kind !== 'alert')
		.map((r) => ({
			at: Date.parse(r.at),
			text:
				r.kind === 'refused'
					? 'refused: full'
					: r.kind === 'watch'
						? r.change
						: `${r.by === 'scaler' ? 'auto' : 'manual'} ${r.change}`,
			tone: r.kind === 'refused' ? ('a' as const) : r.kind === 'watch' ? ('m' as const) : ('g' as const),
		}))
		.sort((a, b) => a.at - b.at);
}
