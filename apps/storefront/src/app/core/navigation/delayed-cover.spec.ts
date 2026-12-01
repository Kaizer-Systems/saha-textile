import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { afterPaint, DelayedCover, FADE_MS, HOLD_BACK_MS, SHORTEST_COVER_MS } from './delayed-cover';

/** Frames as a timer of one tick, so a test controls them like any other wait. */
const frames = (run: () => void) => void setTimeout(run, 1);
const state = (cover: DelayedCover) => ({ mounted: cover.mounted(), shown: cover.shown() });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('DelayedCover (page-change brief rev 3, owner 2 Dec 2026)', () => {
	it('shows nothing for a wait under half a second', () => {
		const cover = new DelayedCover(frames);
		cover.begin();
		vi.advanceTimersByTime(HOLD_BACK_MS - 1);
		cover.end();
		vi.advanceTimersByTime(HOLD_BACK_MS);
		expect(state(cover)).toEqual({ mounted: false, shown: false });
	});

	it('fades in after half a second, stays at least 0.4 s, then fades out and leaves (7A)', () => {
		const cover = new DelayedCover(frames);
		cover.begin();
		cover.begin();
		vi.advanceTimersByTime(HOLD_BACK_MS);
		expect(state(cover)).toEqual({ mounted: true, shown: false });
		vi.advanceTimersByTime(1);
		expect(state(cover)).toEqual({ mounted: true, shown: true });
		vi.advanceTimersByTime(99);
		cover.end();
		vi.advanceTimersByTime(SHORTEST_COVER_MS - 101);
		expect(cover.shown()).toBe(true);
		vi.advanceTimersByTime(1);
		expect(state(cover)).toEqual({ mounted: true, shown: false });
		vi.advanceTimersByTime(FADE_MS);
		expect(state(cover)).toEqual({ mounted: false, shown: false });
		cover.end();
		expect(state(cover)).toEqual({ mounted: false, shown: false });
	});

	it('leaves at once when the wait outlasted the shortest cover', () => {
		const cover = new DelayedCover(frames);
		cover.begin();
		vi.advanceTimersByTime(HOLD_BACK_MS + SHORTEST_COVER_MS + 1000);
		cover.end();
		vi.advanceTimersByTime(0);
		expect(cover.shown()).toBe(false);
		cover.end();
		vi.advanceTimersByTime(FADE_MS);
		expect(cover.mounted()).toBe(false);
	});

	it('stays when a new wait starts before it has left, or while it fades out', () => {
		const cover = new DelayedCover(frames);
		cover.begin();
		vi.advanceTimersByTime(HOLD_BACK_MS);
		cover.end();
		cover.begin();
		vi.advanceTimersByTime(SHORTEST_COVER_MS + FADE_MS);
		expect(state(cover)).toEqual({ mounted: true, shown: true });
		cover.end();
		vi.advanceTimersByTime(0);
		expect(state(cover)).toEqual({ mounted: true, shown: false });
		cover.begin();
		vi.advanceTimersByTime(FADE_MS);
		expect(state(cover)).toEqual({ mounted: true, shown: true });
	});

	it('does not fade in once it has started leaving', () => {
		const painted: Array<() => void> = [];
		const cover = new DelayedCover((run) => painted.push(run));
		cover.begin();
		vi.advanceTimersByTime(HOLD_BACK_MS);
		cover.end();
		vi.advanceTimersByTime(SHORTEST_COVER_MS);
		painted.forEach((run) => run());
		expect(state(cover)).toEqual({ mounted: true, shown: false });
	});

	it('waits two frames before fading in, or none where there are no frames', () => {
		const run = vi.fn();
		vi.stubGlobal('requestAnimationFrame', (next: () => void) => setTimeout(next, 16));
		afterPaint(run);
		vi.advanceTimersByTime(16);
		expect(run).not.toHaveBeenCalled();
		vi.advanceTimersByTime(16);
		expect(run).toHaveBeenCalledOnce();
		vi.stubGlobal('requestAnimationFrame', undefined);
		afterPaint(run);
		expect(run).toHaveBeenCalledTimes(2);
		const plain = new DelayedCover();
		plain.begin();
		vi.advanceTimersByTime(HOLD_BACK_MS);
		expect(state(plain)).toEqual({ mounted: true, shown: true });
	});
});
