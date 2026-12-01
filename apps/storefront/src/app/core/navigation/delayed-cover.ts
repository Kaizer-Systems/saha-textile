import { signal } from '@angular/core';

/** A wait shorter than this shows nothing (page-change brief rev 3 §4, owner 2 Dec 2026). */
export const HOLD_BACK_MS = 500;
/** Once shown, the cover stays at least this long, so it never blinks. */
export const SHORTEST_COVER_MS = 400;
/** Bootstrap's own fade (`.fade`, `.show`) takes 0.15 s. */
export const FADE_MS = 150;

type Phase = 'idle' | 'waiting' | 'shown' | 'leaving';

/**
 * Runs `run` once the cover has been drawn see-through at least once, so Bootstrap's fade has a start to fade from.
 * Without frames to wait for, at once.
 */
export function afterPaint(run: () => void): void {
	if (typeof requestAnimationFrame !== 'function') {
		run();
		return;
	}
	requestAnimationFrame(() => requestAnimationFrame(run));
}

/**
 * A cover over the page for a wait the shopper started (page-change brief rev 3, approved 2 Dec 2026; the currency
 * change keeps the same time, answer 4A). A wait under half a second shows nothing. A longer one fades the cover in,
 * keeps it at least 0.4 s, and fades it out as soon as the wait is over, wherever its loader is in its round (7A).
 */
export class DelayedCover {
	/** The cover is in the page. */
	readonly mounted = signal(false);
	/** The cover is fully in view (Bootstrap's `show`); false while it fades in or out. */
	readonly shown = signal(false);
	private phase: Phase = 'idle';
	private shownAt = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly nextPaint: (run: () => void) => void = afterPaint) {}

	/** A wait starts. While one is already on, it carries on; a cover that was leaving comes back. */
	begin(): void {
		if (this.phase === 'waiting') return;
		clearTimeout(this.timer);
		if (this.phase === 'idle') {
			this.phase = 'waiting';
			this.timer = setTimeout(() => this.show(), HOLD_BACK_MS);
			return;
		}
		this.phase = 'shown';
		this.shown.set(true);
	}

	/** The wait is over. */
	end(): void {
		if (this.phase === 'waiting') {
			clearTimeout(this.timer);
			this.phase = 'idle';
			return;
		}
		if (this.phase !== 'shown') return;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.leave(), Math.max(0, SHORTEST_COVER_MS - (Date.now() - this.shownAt)));
	}

	private show(): void {
		this.phase = 'shown';
		this.shownAt = Date.now();
		this.mounted.set(true);
		this.nextPaint(() => {
			if (this.phase === 'shown') this.shown.set(true);
		});
	}

	private leave(): void {
		this.phase = 'leaving';
		this.shown.set(false);
		this.timer = setTimeout(() => {
			this.phase = 'idle';
			this.mounted.set(false);
		}, FADE_MS);
	}
}
