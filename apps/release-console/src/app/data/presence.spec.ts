import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Presence } from './presence';

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-25T09:00:00Z') }));
afterEach(() => vi.useRealTimers());

describe('how long nobody has touched the page', () => {
	it('counts whole seconds since the last key, press, scroll or move', () => {
		const here = TestBed.inject(Presence);
		vi.advanceTimersByTime(90_400);
		expect(here.idle()).toBe(90);
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
		expect(here.idle()).toBe(0);
	});

	it('does not count a pointer that did not move: the page changed under it', () => {
		const here = TestBed.inject(Presence);
		vi.advanceTimersByTime(60_000);
		const move = (movementX: number, movementY: number) =>
			document.dispatchEvent(Object.assign(new Event('pointermove'), { movementX, movementY }));
		move(0, 0);
		expect(here.idle()).toBe(60);
		move(0, 3);
		expect(here.idle()).toBe(0);
		vi.advanceTimersByTime(5000);
		move(2, 0);
		expect(here.idle()).toBe(0);
	});

	it('is never less than nothing when the computer’s clock is set back', () => {
		const here = TestBed.inject(Presence);
		vi.setSystemTime(new Date('2026-12-25T08:00:00Z'));
		expect(here.idle()).toBe(0);
	});
});
