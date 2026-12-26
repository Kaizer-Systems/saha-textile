import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NarrowScreen } from './narrow-screen';
import { RowCards } from './row-cards';

const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));

const table = (classes = '', width = 900) => `
	<div class="frame">
		<table class="theme-table ${classes}" data-width="${width}">
			<thead><tr>
				<th class="holds-pick"></th><th class="holds-name">Item</th><th class="holds-money text-end"> In
				stock </th><th>Note</th>
			</tr></thead>
			<tbody>
				<tr><td class="pick"></td><td class="item">Saree</td><td class="stock">₹5</td><td class="note">New</td><td class="more">x</td></tr>
				<tr><td colspan="2" class="group">Two sarees</td><td class="after">₹10</td></tr>
			</tbody>
			<tfoot><tr><td colspan="3">Total</td><td class="total">₹15</td></tr></tfoot>
		</table>
	</div>`;

describe('RowCards', () => {
	const narrow = signal(true);
	const all = () => [...document.querySelectorAll<HTMLTableElement>('table')];
	const carded = () => all().map((one) => one.classList.contains('row-cards'));
	const cell = (name: string) => document.querySelector<HTMLElement>(`.${name}`) as HTMLElement;
	let place = 400;

	/** The page holds these tables, and the frame round each is `place` pixels wide. */
	const start = async (html: string) => {
		document.body.innerHTML = html;
		TestBed.configureTestingModule({ providers: [{ provide: NarrowScreen, useValue: { is: narrow } }] });
		TestBed.runInInjectionContext(() => TestBed.inject(RowCards).start(document));
		TestBed.tick();
		await frame();
	};

	beforeEach(() => {
		narrow.set(true);
		place = 400;
		vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
			return this.classList.contains('row-cards') ? place : Number(this.dataset['width'] ?? 0);
		});
		vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => place);
	});

	afterEach(() => {
		narrow.set(false);
		TestBed.tick();
		vi.restoreAllMocks();
		document.body.innerHTML = '';
	});

	it('shows the rows of a table wider than its frame as cards, and leaves one that fits', async () => {
		await start(table() + table('', 300));
		expect(carded()).toEqual([true, false]);
		expect([cell('pick'), cell('item'), cell('stock'), cell('note')].map((one) => ({ ...one.dataset }))).toEqual([
			{ label: '', holds: 'pick' },
			{ label: 'Item', holds: 'lead' },
			{ label: 'In stock', holds: 'money' },
			{ label: 'Note', holds: '' },
		]);
	});

	it('counts a cell across several columns, which says what it is by itself', async () => {
		await start(table());
		expect({ ...cell('group').dataset }).toEqual({});
		expect(cell('after').dataset['label']).toBe('In stock');
		expect(cell('total').dataset['label']).toBe('Note');
		// A row with a cell more than the headings keeps it, without a heading.
		expect({ ...cell('more').dataset }).toEqual({ label: '', holds: '' });
	});

	it('leaves the tables that stay tables, and one without a single row of headings', async () => {
		await start(
			['table-sticky-first', 'cal-month', 'fm-table', 'stays-table'].map((one) => table(one)).join('') +
				'<div><table class="theme-table" data-width="900"><tbody><tr><td>1</td></tr></tbody></table></div>',
		);
		expect(carded()).toEqual([false, false, false, false, false]);
	});

	it('shows a file’s links as cards, though they wear the look of the Media page’s lists', async () => {
		await start(table('fm-table fm-links') + table('fm-table'));
		expect(carded()).toEqual([true, false]);
		expect({ ...cell('item').dataset }).toEqual({ label: 'Item', holds: 'lead' });
	});

	it('follows what the page draws, and labels a row drawn later', async () => {
		await start('<div id="page"></div>');
		(document.querySelector('#page') as HTMLElement).innerHTML = table();
		await frame();
		expect(carded()).toEqual([true]);
		all()[0]?.tBodies[0]?.insertAdjacentHTML('beforeend', '<tr><td></td><td class="late">Dupatta</td></tr>');
		await frame();
		expect(cell('late').dataset['label']).toBe('Item');
	});

	it('is a table again once the screen has room for it, or is a desktop’s', async () => {
		await start(table());
		place = 1000;
		window.dispatchEvent(new Event('resize'));
		window.dispatchEvent(new Event('resize'));
		await frame();
		expect(carded()).toEqual([false]);
		place = 400;
		window.dispatchEvent(new Event('resize'));
		await frame();
		expect(carded()).toEqual([true]);
		narrow.set(false);
		TestBed.tick();
		expect(carded()).toEqual([false]);
	});

	it('does nothing more when the screen became a desktop’s before the next paint', async () => {
		await start(table('', 300));
		(all()[0] as HTMLTableElement).dataset['width'] = '900';
		window.dispatchEvent(new Event('resize'));
		narrow.set(false);
		TestBed.tick();
		await frame();
		expect(carded()).toEqual([false]);
	});
});
