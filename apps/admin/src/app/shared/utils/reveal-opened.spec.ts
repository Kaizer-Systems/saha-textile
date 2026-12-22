import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REVEAL_WAIT_MS, RING_MS, revealOpened } from './reveal-opened';

/** The frames the page asked for and has not drawn yet, and the time of the last one drawn. */
let asked: FrameRequestCallback[] = [];
let clock = 0;

/** Draws `count` frames, 16 ms apart, each running what was asked of it. */
function frames(count: number): void {
	for (let drawn = 0; drawn < count; drawn += 1) {
		clock += 16;
		const due = asked;
		asked = [];
		for (const callback of due) callback(clock);
	}
}

const byId = (id: string) => document.getElementById(id) as HTMLElement;

beforeEach(() => {
	asked = [];
	clock = 0;
	vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => asked.push(callback));
	Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

describe('revealOpened', () => {
	it('acts once what opened is drawn: scrolls it into view, outlines it and puts the cursor in its editor', () => {
		document.body.innerHTML =
			'<div id="inbox_reply"><input type="hidden"><input disabled><div class="ed" contenteditable="true" tabindex="0"></div></div>';
		const box = byId('inbox_reply');
		const animate = vi.fn();
		box.animate = animate as never;
		revealOpened(document, 'inbox_reply', { block: 'start', ring: true });
		// The button's own frame draws what it opened; the helper looks in the frame after it.
		frames(1);
		expect(box.scrollIntoView).not.toHaveBeenCalled();
		frames(1);
		expect(box.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
		expect(animate.mock.calls[0][1]).toEqual({ duration: RING_MS });
		expect(document.activeElement?.className).toBe('ed');
	});

	it('finds it by a selector, moves it only as far as needed, and with no animation support it just scrolls', () => {
		document.body.innerHTML = '<form class="rule-editor"><select><option>a</option></select></form>';
		const form = document.querySelector('.rule-editor') as HTMLElement;
		Object.defineProperty(form, 'animate', { value: undefined });
		revealOpened(document, '.rule-editor', { ring: true });
		frames(2);
		expect(form.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
		expect(document.activeElement?.tagName).toBe('SELECT');
	});

	it('without scrolling (a test browser) it still puts the cursor in place', () => {
		document.body.innerHTML = '<input id="plain">';
		(Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = undefined;
		revealOpened(document, 'plain');
		frames(2);
		expect(document.activeElement?.id).toBe('plain');
	});

	it('a field itself takes the cursor; focus can be left alone', () => {
		document.body.innerHTML = '<textarea id="reason"></textarea><input id="name">';
		revealOpened(document, 'reason');
		frames(2);
		expect(document.activeElement?.id).toBe('reason');
		revealOpened(document, 'name', { focus: false });
		frames(2);
		expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([byId('reason'), byId('name')]);
		expect(document.activeElement?.id).toBe('reason');
	});

	it('the button that opened it keeps the cursor only until the new row is drawn (a zone’s Add rule)', () => {
		document.body.innerHTML = '<button id="add_rule">Add rule</button>';
		byId('add_rule').focus();
		revealOpened(document, 'zone_rule_r1');
		document.body.insertAdjacentHTML('beforeend', '<div id="zone_rule_r1"><input id="rule_name"></div>');
		frames(2);
		expect(document.activeElement?.id).toBe('rule_name');
	});

	it('someone who has already clicked or typed somewhere else keeps their cursor there; it still scrolls', () => {
		document.body.innerHTML =
			'<button id="add_rule">Add rule</button><input id="try_search"><div id="zone_rule_r2"><input id="rule_name"></div>';
		byId('add_rule').focus();
		revealOpened(document, 'zone_rule_r2');
		byId('try_search').focus();
		frames(2);
		expect(byId('zone_rule_r2').scrollIntoView).toHaveBeenCalledTimes(1);
		expect(document.activeElement?.id).toBe('try_search');
	});

	it('a button that went away when its box opened leaves the cursor on the page, so the box takes it', () => {
		document.body.innerHTML = '<button id="reply">Reply</button>';
		byId('reply').focus();
		revealOpened(document, 'reply_box');
		document.body.innerHTML = '<div id="reply_box"><textarea></textarea></div>';
		frames(2);
		expect(document.activeElement?.tagName).toBe('TEXTAREA');
	});

	it('waits for something drawn after a load, and gives up quietly once its time is up', () => {
		revealOpened(document, 'late');
		frames(4);
		document.body.innerHTML = '<div id="late"><p>no field here</p></div>';
		frames(1);
		expect(byId('late').scrollIntoView).toHaveBeenCalledTimes(1);
		frames(5);
		expect(asked).toHaveLength(0);

		revealOpened(document, '#1bad');
		frames(2);
		const spy = vi.spyOn(document, 'getElementById');
		revealOpened(document, 'never');
		frames(Math.ceil(REVEAL_WAIT_MS / 16) + 5);
		const looks = spy.mock.calls.filter(([id]) => id === 'never').length;
		expect(looks).toBe(Math.ceil(REVEAL_WAIT_MS / 16) + 1);
		expect(asked).toHaveLength(0);
	});

	it('a page with no window (a document made in memory) is left alone', () => {
		const page = document.implementation.createHTMLDocument('');
		page.body.innerHTML = '<input id="x">';
		revealOpened(page, 'x');
		frames(2);
		expect(window.requestAnimationFrame).not.toHaveBeenCalled();
	});
});
