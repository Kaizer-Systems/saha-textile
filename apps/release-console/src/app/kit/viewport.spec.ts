import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { NARROW_QUERY, PHONE_QUERY, Viewport } from './viewport';

type Listener = (e: { matches: boolean }) => void;

/** A window whose two queries answer on their own, and can change later. */
function sized(phone: boolean, narrow: boolean) {
	const lists: Record<string, Listener[]> = { [PHONE_QUERY]: [], [NARROW_QUERY]: [] };
	const answers: Record<string, boolean> = { [PHONE_QUERY]: phone, [NARROW_QUERY]: narrow };
	vi.stubGlobal(
		'matchMedia',
		vi.fn((q: string) => ({
			matches: answers[q],
			addEventListener: (_: string, l: Listener) => lists[q]?.push(l),
		})),
	);
	TestBed.resetTestingModule();
	const vp = TestBed.inject(Viewport);
	const change = (q: string, matches: boolean) => lists[q]?.forEach((l) => l({ matches }));
	return { vp, change };
}

afterEach(() => vi.unstubAllGlobals());

describe('the tablet split view’s width (D3b)', () => {
	it('is 768 to 1,023 px: below is the phone app, from 1,024 px the desktop', () => {
		expect(PHONE_QUERY).toBe('(max-width: 1023px)');
		expect(NARROW_QUERY).toBe('(max-width: 767px)');
	});

	it('draws the tablet in a tablet-sized window, with the phone’s pieces, and follows the window', () => {
		const { vp, change } = sized(true, false);
		expect([vp.phone(), vp.tablet()]).toEqual([true, true]);
		change(NARROW_QUERY, true);
		expect([vp.phone(), vp.tablet()]).toEqual([true, false]);
		change(NARROW_QUERY, false);
		change(PHONE_QUERY, false);
		expect([vp.phone(), vp.tablet()]).toEqual([false, false]);
		change(PHONE_QUERY, true);
		expect([vp.phone(), vp.tablet()]).toEqual([true, true]);
	});

	it('is the phone app in a phone-sized window, and the desktop in a wide one', () => {
		expect([sized(true, true).vp.phone(), sized(true, true).vp.tablet()]).toEqual([true, false]);
		expect([sized(false, false).vp.phone(), sized(false, false).vp.tablet()]).toEqual([false, false]);
	});
});
