import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** One check of a row of heartbeat bars: passed, slow (amber), failed (red) or not run yet. */
export type Beat = 'ok' | 'slow' | 'failed' | 'none';
const CLASS: Record<Beat, string> = { ok: '', slow: 'a', failed: 'r', none: 'e' };

/**
 * The bars' brightness, as the approved D2 pictures vary it (0.55 to 1): the pictures' own seeded
 * sequence, so the same row always looks the same.
 */
export function beatShades(n: number, seed: number): number[] {
	let s = seed | 0;
	const r = () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return Array.from({ length: n }, () => Number((0.55 + r() * 0.45).toFixed(2)));
}

/**
 * `<rc-k-beats [beats]>`: the kit's heartbeat bars (Uptime Kuma style in the D2 pictures), one bar per
 * check, oldest first; amber for slow, red for failed, faint for a check not run yet.
 */
@Component({
	selector: 'rc-k-beats',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'xbeats', role: 'img', '[attr.aria-label]': 'summary()' },
	template: `
		@for (b of bars(); track $index) {
			<i
				[class]="b.cls"
				[style.opacity]="b.shade"
			></i>
		}
	`,
})
export class KitBeats {
	readonly beats = input.required<Beat[]>();
	/** Keeps a row's brightness pattern steady (the pictures seed it per row). */
	readonly seed = input(1);
	protected readonly bars = computed(() => {
		const beats = this.beats();
		const shades = beatShades(beats.length, this.seed());
		return beats.map((b, i) => ({ cls: CLASS[b], shade: shades[i] as number }));
	});
	protected readonly summary = computed(() => {
		const beats = this.beats();
		const failed = beats.filter((b) => b === 'failed').length;
		const slow = beats.filter((b) => b === 'slow').length;
		return `${beats.length} checks: ${failed} failed, ${slow} slow`;
	});
}
