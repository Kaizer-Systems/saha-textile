import { Select2 } from 'ng-select2-component';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { applyTypedLetters } from './typed-letters';

/** Every letter typed into a theme dropdown's search box is kept (Create order's buyer box turned "Priya" into "Pia"). */

type KeyDown = (event: unknown, create?: boolean) => void;
const library = Select2.prototype as unknown as { keyDown: KeyDown };
/** The library's own handler, watched. It is kept the first time this is applied, so it stands in for the whole file. */
const own = vi.fn<KeyDown>();
library.keyDown = own;

const searchBox = (value = '', css = 'select2-search__field') => {
	const box = document.createElement('input');
	box.className = css;
	box.value = value;
	return box;
};

describe('the letters typed into a dropdown’s search box', () => {
	beforeEach(() => own.mockClear());

	it('are in the library’s own text at once, before any later paint', () => {
		applyTypedLetters();
		const host = { searchText: '', keyDown: library.keyDown };
		const box = searchBox();
		const added = vi.spyOn(box, 'addEventListener');
		host.keyDown({ target: box, key: 'P' });
		box.value = 'Pr';
		box.dispatchEvent(new Event('input'));
		expect(host.searchText).toBe('Pr');
		// The next key finds the box already followed.
		host.keyDown({ target: box, key: 'r' });
		expect(added).toHaveBeenCalledTimes(1);
	});

	it('leave a typeahead field, and a key pressed outside a box, as the library has them', () => {
		applyTypedLetters();
		const host = { searchText: 'old', keyDown: library.keyDown };
		const typeahead = searchBox('Priya', 'select2-selection__typeahead');
		for (const target of [typeahead, document.createElement('div'), null]) host.keyDown({ target, key: 'a' });
		host.keyDown(undefined);
		typeahead.dispatchEvent(new Event('input'));
		expect(host.searchText).toBe('old');
	});

	it('still go to the library’s own handler, once however often this is applied', () => {
		applyTypedLetters();
		applyTypedLetters();
		const host = { searchText: '', keyDown: library.keyDown };
		const event = { target: searchBox(), key: 'Tab' };
		host.keyDown(event, true);
		expect(own).toHaveBeenCalledExactlyOnceWith(event, true);
		expect(own.mock.contexts[0]).toBe(host);
	});
});
