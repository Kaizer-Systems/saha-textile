import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { InsMenu, type InsMenuItem } from './ins-menu';

/**
 * The Insights right-click menu (brief X2): opens where the pointer was but stays inside the window,
 * focuses its first line, moves with ↑ ↓ (wrapping), closes on Escape, and shows a board's own name
 * as it is in place of a translated label.
 */

const ITEMS: InsMenuItem[] = [
	{ key: 'filter', icon: 'ri-filter-3-line', label: 'ins_menu_filter' },
	{ key: 'split', icon: 'ri-git-branch-line', label: 'ins_menu_split', disabled: true },
	'divider',
	{ key: 'copy', icon: 'ri-file-copy-line', label: 'ins_menu_copy', keys: 'Ctrl C' },
	{ key: 'b1', icon: 'ri-layout-grid-line', label: 'ins_board', text: 'Puja board' },
];

async function open(
	options: {
		items?: readonly InsMenuItem[];
		at?: { x: number; y: number };
		view?: { width: number; height: number };
		title?: string;
	} = {},
) {
	TestBed.configureTestingModule({
		imports: [
			InsMenu,
			TranslocoTestingModule.forRoot({
				langs: { en: { ins_menu_filter: 'Filter to this', ins_menu_copy: 'Copy', ins_board: 'Board' } },
				translocoConfig: {
					availableLangs: ['en'],
					defaultLang: 'en',
					missingHandler: { logMissingKey: false },
				},
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(InsMenu);
	const menu = fixture.componentInstance;
	const chosen: string[] = [];
	let closed = 0;
	menu.choose.subscribe((key) => chosen.push(key));
	menu.closed.subscribe(() => closed++);
	fixture.componentRef.setInput('items', options.items ?? ITEMS);
	fixture.componentRef.setInput('at', options.at ?? { x: 100, y: 120 });
	if (options.view) fixture.componentRef.setInput('view', options.view);
	if (options.title !== undefined) fixture.componentRef.setInput('title', options.title);
	fixture.detectChanges();
	await fixture.whenStable();
	const el = fixture.nativeElement as HTMLElement;
	const list = el.querySelector('ul.ins-ctx') as HTMLUListElement;
	const press = (key: string) => {
		const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
		list.dispatchEvent(event);
		return event;
	};
	return { fixture, menu, el, list, press, chosen, closed: () => closed };
}

describe('InsMenu', () => {
	it('opens where the pointer was when that is well inside the window', async () => {
		const { menu, list } = await open({ at: { x: 100, y: 120 } });
		expect(menu.place()).toEqual({ x: 100, y: 120 });
		expect(list.style.left).toBe('100px');
		expect(list.style.top).toBe('120px');
	});

	it('keeps 8 px inside the top left corner', async () => {
		const { menu } = await open({ at: { x: 2, y: -40 } });
		expect(menu.place()).toEqual({ x: 8, y: 8 });
	});

	it('opens back towards the pointer near the right and bottom edges, by the menu’s own height', async () => {
		const { menu } = await open({ at: { x: 1000, y: 700 }, view: { width: 800, height: 600 } });
		// 800 - 248 wide; 600 - 40 - 5 lines × 36 high.
		expect(menu.place()).toEqual({ x: 552, y: 380 });
	});

	it('shows the title line only when there is one, and each line’s label, shortcut and own words', async () => {
		const plain = await open();
		expect(plain.el.querySelector('.ins-ctx-head')).toBeNull();
		TestBed.resetTestingModule();
		const { el } = await open({ title: 'Banarasi · ₹1.2L' });
		expect(el.querySelector('.ins-ctx-head')?.textContent?.trim()).toBe('Banarasi · ₹1.2L');
		const buttons = [...el.querySelectorAll('button')];
		expect(buttons.map((button) => button.id)).toEqual([
			'ins_menu_filter',
			'ins_menu_split',
			'ins_menu_copy',
			'ins_menu_b1',
		]);
		expect(buttons[0]?.textContent?.trim()).toBe('Filter to this');
		expect(buttons[1]?.disabled).toBe(true);
		expect(buttons[2]?.querySelector('kbd')?.textContent).toBe('Ctrl C');
		expect(buttons[3]?.textContent?.trim()).toBe('Puja board');
		expect(el.querySelectorAll('hr.dropdown-divider')).toHaveLength(1);
	});

	it('focuses the first line that can be chosen once drawn', async () => {
		const { el } = await open();
		expect(document.activeElement).toBe(el.querySelector('#ins_menu_filter'));
	});

	it('moves down and up through the lines that can be chosen, wrapping at both ends', async () => {
		const { el, press } = await open();
		const focused = () => (document.activeElement as HTMLElement).id;
		const down = press('ArrowDown');
		expect(down.defaultPrevented).toBe(true);
		// The disabled line and the divider are skipped.
		expect(focused()).toBe('ins_menu_copy');
		press('ArrowDown');
		expect(focused()).toBe('ins_menu_b1');
		press('ArrowDown');
		expect(focused()).toBe('ins_menu_filter');
		press('ArrowUp');
		expect(focused()).toBe('ins_menu_b1');
		press('ArrowUp');
		expect(focused()).toBe('ins_menu_copy');
		expect(el.querySelector('#ins_menu_split')).not.toBe(document.activeElement);
	});

	it('leaves other keys alone', async () => {
		const { press, closed } = await open();
		const tab = press('Tab');
		expect(tab.defaultPrevented).toBe(false);
		expect((document.activeElement as HTMLElement).id).toBe('ins_menu_filter');
		expect(closed()).toBe(0);
	});

	it('closes on Escape, and on a click or right-click outside it', async () => {
		const { el, press, closed } = await open();
		press('Escape');
		expect(closed()).toBe(1);
		const cover = el.querySelector('.ins-ctx-cover') as HTMLElement;
		cover.click();
		expect(closed()).toBe(2);
		const right = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		cover.dispatchEvent(right);
		expect(right.defaultPrevented).toBe(true);
		expect(closed()).toBe(3);
		const inside = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		el.querySelector('ul')?.dispatchEvent(inside);
		expect(inside.defaultPrevented).toBe(true);
	});

	it('sends the chosen line’s key', async () => {
		const { el, chosen } = await open();
		(el.querySelector('#ins_menu_copy') as HTMLButtonElement).click();
		(el.querySelector('#ins_menu_b1') as HTMLButtonElement).click();
		expect(chosen).toEqual(['copy', 'b1']);
	});

	it('focuses nothing and moves nowhere when no line can be chosen', async () => {
		const before = document.activeElement;
		const { press } = await open({
			items: [{ key: 'split', icon: 'ri-git-branch-line', label: 'ins_menu_split', disabled: true }, 'divider'],
		});
		expect(document.activeElement).toBe(before);
		const down = press('ArrowDown');
		expect(down.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(before);
	});
});
