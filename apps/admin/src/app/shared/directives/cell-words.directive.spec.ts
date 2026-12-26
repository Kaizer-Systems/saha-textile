import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { nameLines, pill } from '@core/purchasing/purchasing-format';

import { CellWordsDirective } from './cell-words.directive';

import type { ITableColumn } from '@data-access/interfaces/table.interface';

@Component({
	imports: [CellWordsDirective],
	template: `
		<div
			[appCellWords]="words()"
			[column]="column()"
		></div>
	`,
})
class CellHost {
	readonly words = signal<unknown>('');
	readonly column = signal<ITableColumn>({ holds: 'text' });
}

/** One cell of a column, and what it becomes when its words change. */
function cell(holds: ITableColumn['holds'], html?: true) {
	TestBed.resetTestingModule();
	const fixture = TestBed.createComponent(CellHost);
	fixture.componentInstance.column.set({ holds, ...(html ? { html } : {}) });
	const div = (fixture.nativeElement as HTMLElement).querySelector('div') as HTMLElement;
	return (words: unknown) => {
		fixture.componentInstance.words.set(words);
		fixture.detectChanges();
		return div;
	};
}

describe('CellWordsDirective', () => {
	it('shows words as they were typed, whatever they look like', () => {
		const say = cell('text');
		const typed = [
			'Silk & Cotton',
			'Width < 45"',
			'Kantha <new>',
			'<b>Bold</b> & <img src=x onerror=alert(1)>',
			"Weaver's &amp; <script>alert(1)</script>",
			'plain',
			'',
		];
		expect(typed.map((words) => say(words).textContent)).toEqual(typed);
		for (const words of typed) expect(say(words).children).toHaveLength(0);
		expect([12, null, undefined].map((words) => say(words).textContent)).toEqual(['12', '', '']);
	});

	it('keeps a number and a day of typed words on one line each', () => {
		const div = cell('text')('Bill <A> TI/26-27/000006 of 26 Dec 2026');
		expect(div.textContent).toBe('Bill <A> TI/26-27/000006 of 26 Dec 2026');
		expect([...div.children].map((piece) => [piece.className, piece.textContent])).toEqual([
			['d-inline text-nowrap', 'TI/26-27/000006'],
			['d-inline text-nowrap', '26 Dec 2026'],
		]);
	});

	it('draws the markup a page built, with the words in it as typed', () => {
		const say = cell('pill', true);
		const div = say(pill('pending', 'Waiting <1 day> & more'));
		expect(div.innerHTML).toBe('<div class="status-pending"><span>Waiting &lt;1 day&gt; &amp; more</span></div>');
		expect(say('Silk &amp; Cotton').textContent).toBe('Silk & Cotton');
		expect(say('₹1,83,750').textContent).toBe('₹1,83,750');
	});

	it('cleans the markup before it is shown', () => {
		const div = cell(
			'text',
			true,
		)(
			'<b onclick="alert(1)">Bill</b><img src="x" onerror="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)">x</a>',
		);
		expect(div.querySelector('b')?.outerHTML).toBe('<b>Bill</b>');
		expect(div.innerHTML).not.toMatch(/onclick|onerror|<script|"javascript:/);
	});

	it('holds a name to two lines with the whole of it on hover, typed or escaped', () => {
		const look = (div: HTMLElement) => [div.textContent, div.className, div.getAttribute('title')];
		expect(look(cell('name')('Silk <new> &amp; "Cotton"'))).toEqual([
			'Silk <new> &amp; "Cotton"',
			'name-lines',
			'Silk <new> &amp; "Cotton"',
		]);
		expect(look(cell('person')(null))).toEqual(['', 'name-lines', '']);
		expect(look(cell('person', true)('Silk &lt;new&gt; &amp; Cotton'))).toEqual([
			'Silk <new> & Cotton',
			'name-lines',
			'Silk <new> & Cotton',
		]);
		expect(look(cell('money')('₹500'))).toEqual(['₹500', '', null]);
	});

	it('leaves a name with markup of its own as its page built it, also when the words change', () => {
		const say = cell('name', true);
		const div = say('Kantha');
		expect([div.className, div.title]).toEqual(['name-lines', 'Kantha']);
		say(`${nameLines('Tussar & Silk')}<small>ST-1</small>`);
		expect([div.className, div.getAttribute('title')]).toEqual(['', null]);
		expect(div.querySelector('.name-lines')?.getAttribute('title')).toBe('Tussar & Silk');
	});
});
