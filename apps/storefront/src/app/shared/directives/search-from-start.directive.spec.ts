import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { SearchFromStartDirective } from './search-from-start.directive';

/** Fault 5 (owner, 25 Dec 2026): a search in a phone-code list shows what was found from its first line. */
@Component({
	selector: 'app-search-from-start-host',
	imports: [SearchFromStartDirective],
	template: `
		<select2>
			<input class="select2-search__field" />
			@if (open) {
				<ul class="select2-results__options"></ul>
			}
		</select2>
	`,
})
class Host {
	open = true;
}

const render = (open: boolean) => {
	const fixture = TestBed.createComponent(Host);
	fixture.componentInstance.open = open;
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	return {
		search: root.querySelector('input') as HTMLInputElement,
		list: root.querySelector('ul') as HTMLElement,
	};
};

describe('SearchFromStartDirective', () => {
	it('takes the list back to its start when the search words change, not on an arrow key', () => {
		const { search, list } = render(true);
		list.scrollTop = 3434;
		search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		expect(list.scrollTop).toBe(3434);
		search.dispatchEvent(new Event('input', { bubbles: true }));
		expect(list.scrollTop).toBe(0);
	});

	it('does nothing while no list is open', () => {
		const { search } = render(false);
		expect(() => search.dispatchEvent(new Event('input', { bubbles: true }))).not.toThrow();
	});
});
