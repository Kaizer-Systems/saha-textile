import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REVEAL_DELAY_MS, REVEAL_TRIES, RING_MS, revealOpened } from './reveal-opened';

beforeEach(() => {
	vi.useFakeTimers();
	Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = '';
});

describe('revealOpened', () => {
	it('scrolls what opened into view, outlines it and puts the cursor in its editor', () => {
		document.body.innerHTML =
			'<div id="inbox_reply"><input type="hidden"><input disabled><div class="ed" contenteditable="true" tabindex="0"></div></div>';
		const box = document.getElementById('inbox_reply') as HTMLElement;
		const animate = vi.fn();
		box.animate = animate as never;
		revealOpened(document, 'inbox_reply', { block: 'start', ring: true });
		vi.advanceTimersByTime(REVEAL_DELAY_MS);
		expect(box.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
		expect(animate.mock.calls[0][1]).toEqual({ duration: RING_MS });
		expect(document.activeElement?.className).toBe('ed');
	});

	it('finds it by a selector, moves it only as far as needed, and with no animation support it just scrolls', () => {
		document.body.innerHTML = '<form class="rule-editor"><select><option>a</option></select></form>';
		const form = document.querySelector('.rule-editor') as HTMLElement;
		Object.defineProperty(form, 'animate', { value: undefined });
		revealOpened(document, '.rule-editor', { ring: true });
		vi.advanceTimersByTime(REVEAL_DELAY_MS);
		expect(form.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
		expect(document.activeElement?.tagName).toBe('SELECT');
	});

	it('without scrolling (a test browser) it still puts the cursor in place', () => {
		document.body.innerHTML = '<input id="plain">';
		(Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = undefined;
		revealOpened(document, 'plain');
		vi.advanceTimersByTime(REVEAL_DELAY_MS);
		expect(document.activeElement?.id).toBe('plain');
	});

	it('a field itself takes the cursor; focus can be left alone', () => {
		document.body.innerHTML = '<textarea id="reason"></textarea><input id="name">';
		revealOpened(document, 'reason');
		vi.advanceTimersByTime(REVEAL_DELAY_MS);
		expect(document.activeElement?.id).toBe('reason');
		revealOpened(document, 'name', { focus: false });
		vi.advanceTimersByTime(REVEAL_DELAY_MS);
		expect(document.activeElement?.id).toBe('reason');
	});

	it('waits for something drawn after a load, and gives up quietly after its tries', () => {
		revealOpened(document, 'late');
		vi.advanceTimersByTime(REVEAL_DELAY_MS * 2);
		document.body.innerHTML = '<div id="late"><p>no field here</p></div>';
		vi.advanceTimersByTime(REVEAL_DELAY_MS);
		expect((document.getElementById('late') as HTMLElement).scrollIntoView).toHaveBeenCalledTimes(1);
		revealOpened(document, '#1bad', {}, 1);
		vi.advanceTimersByTime(REVEAL_DELAY_MS);
		const spy = vi.spyOn(document, 'getElementById');
		revealOpened(document, 'never');
		vi.advanceTimersByTime(REVEAL_DELAY_MS * (REVEAL_TRIES + 2));
		expect(spy.mock.calls.filter(([id]) => id === 'never')).toHaveLength(REVEAL_TRIES);
	});
});
