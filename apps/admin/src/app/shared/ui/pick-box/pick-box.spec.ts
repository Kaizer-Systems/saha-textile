import { CUSTOM_ELEMENTS_SCHEMA, Component, PLATFORM_ID, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { Select2 } from 'ng-select2-component';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type PickKind, PickNames, type PickRow } from '@core/picks/pick-names';

import { PickBox } from './pick-box';

/** The box alone, over names a test knows. The forms that use it have their own cases in saved-picks.spec.ts. */

@Component({
	selector: 'select2',
	template: '',
	inputs: [
		'data',
		'value',
		'multiple',
		'disabled',
		'customSearchEnabled',
		'placeholder',
		'noResultMessage',
		'templates',
		'templateSelection',
	],
})
class PickerStandIn {}

const photo = (thumbnailUrl: string | null) => ({ thumbnailUrl }) as PickRow['product'];
const ROWS: PickRow[] = [
	{ id: 'p1', name: 'Katan silk', code: 'ST-1', product: photo('silk.webp') },
	{ id: 'p2', name: 'Tant cotton', code: 'ST-2', product: photo(null) },
	{ id: 'p3', name: 'Jamdani', code: 'ST-3', product: photo(null) },
];

describe('the box that picks by search', () => {
	const unread = signal(false);
	const search = vi.fn();
	const need = vi.fn();
	const names = {
		need,
		search,
		rowOf: (_kind: PickKind, id: string) => ROWS.find((row) => row.id === id) ?? null,
		nameOf: (_kind: PickKind, id: string, bare?: boolean) => {
			const row = ROWS.find((one) => one.id === id);
			if (!row) return 'gone';
			return bare ? row.name : `${row.name} · ${row.code}`;
		},
		anyUnread: () => unread(),
	};

	beforeEach(() => {
		vi.useFakeTimers();
		unread.set(false);
		need.mockReset();
		search.mockReset().mockReturnValue(of(ROWS));
	});
	afterEach(() => void vi.useRealTimers());

	function configure(platform = 'browser') {
		TestBed.configureTestingModule({
			imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [
				{ provide: PickNames, useValue: names },
				{ provide: PLATFORM_ID, useValue: platform },
			],
		}).overrideComponent(PickBox, {
			remove: { imports: [Select2] },
			add: { imports: [PickerStandIn], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
		});
	}
	function open(inputs: Record<string, unknown> = {}): ComponentFixture<PickBox> {
		configure();
		const fixture = TestBed.createComponent(PickBox);
		fixture.componentRef.setInput('boxId', 'products');
		for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
		fixture.detectChanges();
		vi.advanceTimersByTime(250);
		fixture.detectChanges();
		return fixture;
	}
	const listed = (box: PickBox) => box.options().map((option) => option.value);

	it('lists what is chosen, whatever the search found, and the first few before anything is typed', () => {
		const { componentInstance: box } = open({ chosen: ['old', 'p2'] });
		expect(need).toHaveBeenCalledWith('product', ['old', 'p2']);
		expect(search).toHaveBeenCalledExactlyOnceWith('product', '', 15);
		expect(listed(box)).toEqual(['old', 'p1', 'p2', 'p3']);
		expect(box.options()[0]).toEqual({ value: 'old', label: 'gone', data: { name: 'gone', image: null } });
		expect(box.options()[1]?.data).toEqual({ name: 'Katan silk · ST-1', image: 'silk.webp' });
		expect(box.options()[2]?.data).toEqual({ name: 'Tant cotton · ST-2', image: 'assets/images/product.png' });
	});

	it('offers only what may be picked here, and still lists a chosen one that may not', () => {
		const { componentInstance: box } = open({
			chosen: ['p1'],
			offers: (row: PickRow) => row.id === 'p3',
			codes: false,
		});
		expect(listed(box)).toEqual(['p1', 'p3']);
		expect(box.options().map((option) => option.label)).toEqual(['Katan silk', 'Jamdani']);
	});

	it('searches once typing rests, finds nothing when the search fails, and still asks after that', () => {
		const { componentInstance: box } = open({ kind: 'customer', shows: 25 });
		search.mockReturnValue(throwError(() => new Error('down')));
		box.ask('as');
		box.ask('asha');
		vi.advanceTimersByTime(250);
		expect(search.mock.calls).toEqual([
			['customer', '', 25],
			['customer', 'asha', 25],
		]);
		expect(listed(box)).toEqual([]);
		search.mockReturnValue(of(ROWS));
		box.ask('');
		vi.advanceTimersByTime(250);
		expect(listed(box)).toEqual(['p1', 'p2', 'p3']);
	});

	it('starts again when it is asked for another kind', () => {
		const fixture = open({ kind: 'customer' });
		search.mockReturnValue(of([]));
		fixture.componentRef.setInput('kind', 'business');
		fixture.detectChanges();
		expect(listed(fixture.componentInstance)).toEqual([]);
		vi.advanceTimersByTime(250);
		expect(search).toHaveBeenLastCalledWith('business', '', 15);
	});

	it('tells what a person changed, and nothing when the picker only reports what it holds', () => {
		const { componentInstance: box } = open({ chosen: ['old', 'p2'] });
		const told = vi.fn();
		box.chosen.subscribe(told);
		box.pick(['p2', 'old']);
		expect(told).not.toHaveBeenCalled();
		box.pick(['old', 'p2', 'p3']);
		expect(told).toHaveBeenLastCalledWith(['old', 'p2', 'p3']);
		box.pick(['p2', 'p3']);
		expect(told).toHaveBeenLastCalledWith(['p2', 'p3']);
	});

	it('is closed while a chosen name could not be read, and where the page closes it', () => {
		const fixture = open({ chosen: ['p1'] });
		const { componentInstance: box } = fixture;
		expect(box.closed()).toBe(false);
		unread.set(true);
		expect(box.closed()).toBe(true);
		expect(box.chosen()).toEqual(['p1']);
		unread.set(false);
		fixture.componentRef.setInput('locked', true);
		expect(box.closed()).toBe(true);
	});

	it.each(['none', 'list', 'all'])(
		'lets a long name wrap on its chip, so it never widens a page (%s)',
		(pictures) => {
			TestBed.configureTestingModule({
				imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })],
				providers: [{ provide: PickNames, useValue: names }],
			});
			const fixture = TestBed.createComponent(PickBox);
			for (const [name, value] of Object.entries({ boxId: 'products', chosen: ['p1'], pictures }))
				fixture.componentRef.setInput(name, value);
			fixture.detectChanges();
			vi.advanceTimersByTime(250);
			fixture.detectChanges();
			const chip = (fixture.nativeElement as HTMLElement).querySelector('.select2-selection__choice');
			expect(chip?.querySelector('.text-wrap.text-break[dir="auto"]')?.textContent.trim()).toBe(
				'Katan silk · ST-1',
			);
			expect(chip?.querySelectorAll('img')).toHaveLength(pictures === 'all' ? 1 : 0);
		},
	);

	it('is a form control: it shows the value it is given and hands back what a person picks', () => {
		@Component({
			template: '<app-pick-box boxId="products" [formControl]="control" />',
			imports: [PickBox, ReactiveFormsModule],
		})
		class Host {
			readonly control = new FormControl<unknown>(['p1', '', 7]);
		}
		configure();
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		const { control } = fixture.componentInstance;
		const box = fixture.debugElement.children[0]?.componentInstance as PickBox;
		expect(box.chosen()).toEqual(['p1', '7']);
		box.pick(['p1', '7', 'p2']);
		expect(control.value).toEqual(['p1', '7', 'p2']);
		control.setValue(null);
		expect(box.chosen()).toEqual([]);
		control.disable();
		expect(box.closed()).toBe(true);
	});

	it('draws and reads no list on the server', () => {
		configure('server');
		const fixture = TestBed.createComponent(PickBox);
		fixture.componentRef.setInput('boxId', 'products');
		fixture.detectChanges();
		vi.advanceTimersByTime(250);
		expect(fixture.nativeElement.querySelector('select2')).toBeNull();
		expect(search).not.toHaveBeenCalled();
	});
});
