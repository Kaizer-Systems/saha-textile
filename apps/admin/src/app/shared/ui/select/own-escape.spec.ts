import { Select2 } from 'ng-select2-component';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { applyOwnEscape } from './own-escape';

/** Esc on an open theme dropdown shuts the list alone; the pop-up around it stays with what was typed in it. */

type Handler = (event: KeyboardEvent, create?: boolean) => void;
const library = Select2.prototype as unknown as Record<'keyDown' | 'openKey', Handler>;
/** The library's own handlers, watched: each shuts an open list on Esc. They are kept the first time this is applied. */
const own = {
	keyDown: vi.fn(function (this: { isOpen: boolean }, event: KeyboardEvent) {
		if (event.key === 'Escape') this.isOpen = false;
	}),
	openKey: vi.fn(function (this: { isOpen: boolean }, event: KeyboardEvent) {
		if (event.key === 'Escape') this.isOpen = false;
	}),
};
Object.assign(library, own);

/** A list inside a pop-up: the keys its pop-up hears. */
function inPopup(name: 'keyDown' | 'openKey', isOpen: boolean) {
	const popup = document.createElement('div');
	const box = popup.appendChild(document.createElement('div'));
	const heard: string[] = [];
	const list = { isOpen };
	box.addEventListener('keydown', (event) => library[name].call(list as never, event, true));
	popup.addEventListener('keydown', (event) => heard.push(event.key));
	const press = (key: string) => box.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
	return { list, heard, press };
}

describe.each(['keyDown', 'openKey'] as const)('Esc in a theme dropdown (%s)', (name) => {
	// In braces: what a hook hands back is run as its clean-up.
	beforeEach(() => {
		own[name].mockClear();
	});

	it('shuts an open list and stays there; the next one reaches the pop-up', () => {
		applyOwnEscape();
		const { list, heard, press } = inPopup(name, true);
		press('Escape');
		expect([list.isOpen, heard]).toEqual([false, []]);
		press('Escape');
		expect(heard).toEqual(['Escape']);
	});

	it('leaves every other key as the library has it', () => {
		const { heard, press } = inPopup(name, true);
		for (const key of ['ArrowDown', 'Tab', 'a']) press(key);
		expect(heard).toEqual(['ArrowDown', 'Tab', 'a']);
	});

	it('asks the library’s own handler once, however often this is applied', () => {
		applyOwnEscape();
		applyOwnEscape();
		const { list, press } = inPopup(name, true);
		press('Escape');
		expect(own[name]).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'Escape' }), true);
		expect(own[name].mock.contexts[0]).toBe(list);
	});
});
