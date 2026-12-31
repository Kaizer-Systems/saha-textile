import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pill } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { LoaderStore } from '@core/state/loader.store';
import { NarrowScreen } from '@shared/util/narrow-screen';

import { Table, type TableReading } from './table';

import type { IBaseRow, ITableColumn, ITableConfig } from '@data-access/interfaces/table.interface';

const COLUMNS: ITableColumn[] = [
	{ title: 'name', dataField: 'name', holds: 'name' },
	{ title: 'note', dataField: 'note', holds: 'text' },
	{ title: 'status', dataField: 'status', holds: 'pill', html: true },
	{ title: 'products', dataField: 'products', holds: 'count', action: 'products' },
	{ title: 'on', dataField: 'on', holds: 'choice', type: 'switch' },
];
const ROW = {
	id: 1,
	name: 'Silk <new> & Cotton',
	note: 'Width < 45" & <b>bold</b>',
	status: pill('pending', 'Waiting & checking'),
	products: '6 <products>',
	on: '1',
};

/** The shared list as a page draws it: rows of a table, or cards below desktop width. */
function draw(cards: boolean, tableConfig: ITableConfig<IBaseRow>, reading: TableReading | null = null) {
	TestBed.configureTestingModule({
		imports: [Table, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			{ provide: AuthStore, useValue: { permissions: signal<string[]>([]) } },
			{ provide: LoaderStore, useValue: { status: signal(false) } },
			{ provide: NarrowScreen, useValue: { is: signal(cards) } },
		],
	});
	const fixture = TestBed.createComponent(Table);
	fixture.componentRef.setInput('tableConfig', tableConfig);
	fixture.componentRef.setInput('reading', reading);
	fixture.detectChanges();
	return { fixture, page: fixture.nativeElement as HTMLElement };
}

afterEach(() => {
	document.body.classList.remove('loader-none');
});

describe.each([
	['a table', false],
	['cards', true],
])('the shared list as %s', (_, cards) => {
	const cells = (page: HTMLElement) =>
		cards
			? [
					page.querySelector('#table_cards .flex-grow-1 > div') as HTMLElement,
					...page.querySelectorAll<HTMLElement>('#table_cards .col'),
				]
			: [...page.querySelectorAll<HTMLElement>('tbody > tr:first-child > td')];

	it('shows typed words as typed, a page’s markup as markup, and draws its own cells', () => {
		const { page } = draw(cards, { columns: COLUMNS, data: [ROW], total: 1 });
		const drawn = cells(page);
		expect(drawn).toHaveLength(5);
		const [name, note, status, products, on] = drawn as [
			HTMLElement,
			HTMLElement,
			HTMLElement,
			HTMLElement,
			HTMLElement,
		];
		expect(name.textContent).toContain(ROW.name);
		expect(page.querySelector('.name-lines')?.getAttribute('title')).toBe(ROW.name);
		expect(note.textContent).toContain(ROW.note);
		expect(page.querySelector('b')).toBeNull();
		expect(status.querySelector('.status-pending > span')?.textContent).toBe('Waiting & checking');
		expect(products.querySelector('a.theme-color')?.textContent?.trim()).toBe(ROW.products);
		expect(on.querySelector<HTMLInputElement>('.switch input')?.checked).toBe(true);
	});

	it('says there are none only after an answer, and shows a reading that failed in place of the rows', () => {
		const [answer, failed, refetch] = [signal<unknown>(undefined), signal(true), vi.fn()];
		const { fixture, page } = draw(
			cards,
			{ columns: COLUMNS, data: [], total: 0 },
			{ data: answer, isLoadingError: failed, refetch },
		);
		const said = () => {
			fixture.detectChanges();
			return [
				!!page.querySelector('app-read-failed'),
				page.textContent?.includes('no_records_found'),
				!!page.querySelector('.custom-pagination'),
			];
		};
		expect(said()).toEqual([true, false, false]);
		page.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
		expect(refetch).toHaveBeenCalledOnce();
		failed.set(false);
		expect(said()).toEqual([false, false, true]);
		answer.set({ items: [] });
		expect(said()).toEqual([false, true, true]);
		answer.set(undefined);
		fixture.componentRef.setInput('reading', null);
		expect(said()).toEqual([false, true, true]);
	});
});
