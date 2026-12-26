import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { NARROW_SCREEN_QUERY, NarrowScreen } from './narrow-screen';

/** A stand-in for the browser's media query list: `turn` plays the screen turning or the window resizing. */
function screenQuery(matches: boolean) {
	let listener: ((event: { matches: boolean }) => void) | null = null;
	const query = {
		matches,
		addEventListener: (_type: string, next: (event: { matches: boolean }) => void) => (listener = next),
	};
	return { query, turn: (now: boolean) => listener?.({ matches: now }) };
}

describe('NarrowScreen', () => {
	afterEach(() => vi.unstubAllGlobals());

	const narrow = (platform = 'browser') => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: PLATFORM_ID, useValue: platform }] });
		return TestBed.inject(NarrowScreen);
	};

	it('follows the desktop width as the screen turns or the window is resized', () => {
		const screen = screenQuery(true);
		const ask = vi.fn(() => screen.query);
		vi.stubGlobal('matchMedia', ask);
		const view = narrow();
		expect(ask).toHaveBeenCalledWith(NARROW_SCREEN_QUERY);
		expect(view.is()).toBe(true);
		screen.turn(false);
		expect(view.is()).toBe(false);
		screen.turn(true);
		expect(view.is()).toBe(true);
	});

	it('is off on the server, where there is no screen', () => {
		const ask = vi.fn(() => screenQuery(true).query);
		vi.stubGlobal('matchMedia', ask);
		expect(narrow('server').is()).toBe(false);
		expect(ask).not.toHaveBeenCalled();
	});
});
