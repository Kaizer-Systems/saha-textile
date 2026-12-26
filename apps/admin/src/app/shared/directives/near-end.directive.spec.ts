import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { NearEndDirective } from './near-end.directive';

@Component({
	template: `
		<div style="overflow:auto">
			<ul
				[appNearEnd]="rows()"
				(nearEnd)="asked = asked + 1"
			></ul>
		</div>
	`,
	imports: [NearEndDirective],
})
class ListPage {
	readonly rows = signal<number | null>(200);
	asked = 0;
}

/** A list on a screen 900 high, its end `end` below the top of the screen. */
async function mount(end: number) {
	const at = { end };
	vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
	vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ bottom: at.end }) as DOMRect);
	const fixture = TestBed.createComponent(ListPage);
	document.body.append(fixture.nativeElement);
	await fixture.whenStable();
	const page = fixture.componentInstance;
	const box = fixture.nativeElement.querySelector('div') as HTMLElement;
	const show = async (rows: number | null) => {
		page.rows.set(rows);
		await fixture.whenStable();
	};
	return { at, box, fixture, page, show };
}
afterEach(() => {
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

describe('a list that asks for its next part', () => {
	it('asks when its end comes within a screen, whichever box is scrolled, and not before', async () => {
		const { at, box, page } = await mount(1_801);
		expect(page.asked).toBe(0);
		box.dispatchEvent(new Event('scroll'));
		expect(page.asked).toBe(0);
		at.end = 1_800;
		box.dispatchEvent(new Event('scroll'));
		expect(page.asked).toBe(1);
		window.dispatchEvent(new Event('resize'));
		expect(page.asked).toBe(2);
	});

	it('asks by itself while it is shorter than the screen, part after part', async () => {
		const { page, show } = await mount(700);
		expect(page.asked).toBe(1);
		await show(null);
		await show(400);
		expect(page.asked).toBe(2);
	});

	it('does not ask again by itself for a part that could not be loaded, only at the next scroll', async () => {
		const { box, page, show } = await mount(700);
		await show(null);
		await show(200);
		expect(page.asked).toBe(1);
		box.dispatchEvent(new Event('scroll'));
		expect(page.asked).toBe(2);
	});

	it('asks nothing while a part is on its way, once all is there, or after the page is left', async () => {
		const { box, fixture, page, show } = await mount(700);
		await show(null);
		box.dispatchEvent(new Event('scroll'));
		expect(page.asked).toBe(1);
		await show(400);
		fixture.destroy();
		document.dispatchEvent(new Event('scroll'));
		window.dispatchEvent(new Event('resize'));
		expect(page.asked).toBe(2);
	});
});
