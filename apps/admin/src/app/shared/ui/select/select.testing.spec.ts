import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Select2, type Select2Data, type Select2UpdateValue } from 'ng-select2-component';
import { describe, expect, it } from 'vitest';

import { choose, chosenIn, isList, isOff, listsNamed, nameOf, optionsOf } from './select.testing';

/** What the specs use to read and fill a theme dropdown as a person does. */

@Component({
	imports: [Select2],
	template: `
		<label id="city_label">City</label>
		<select2
			id="city"
			ariaLabelledby="city_label"
			[data]="cities"
			[value]="city()"
			(update)="city.set($event.value)"
		/>
		<select2
			id="off"
			title="Shut list"
			[data]="cities"
			[value]="null"
			[disabled]="true"
		/>
		<select2
			id="many"
			[data]="cities"
			[value]="many()"
			[multiple]="true"
			(update)="many.set($event.value)"
		/>
		<select2 id="bare" />
		<input id="box" />
	`,
})
class Lists {
	readonly cities: Select2Data = [
		{ label: 'Bengal', options: [{ value: 'kol', label: 'Kolkata' }] },
		{ value: 'del', label: 'Delhi' },
		{ value: 'bom', label: 'Mumbai', disabled: true },
	];
	readonly city = signal<Select2UpdateValue>('kol');
	readonly many = signal<Select2UpdateValue>(['del']);
}

async function drawn() {
	const fixture = TestBed.createComponent(Lists);
	fixture.detectChanges();
	await fixture.whenStable();
	const root = fixture.nativeElement as HTMLElement;
	return { page: fixture.componentInstance, root, at: (id: string) => root.querySelector(`#${id}`) };
}

describe('reading and filling a theme dropdown in a spec', () => {
	it('tells a theme dropdown from another box, and finds it by the name a screen reader says', async () => {
		const { root, at } = await drawn();
		expect([isList(at('city')), isList(at('box')), isList(null)]).toEqual([true, false, false]);
		expect([nameOf(at('city')), nameOf(at('off')), nameOf(at('many')), nameOf(null)]).toEqual([
			'City',
			'Shut list',
			null,
			null,
		]);
		expect(listsNamed(root, 'City')).toEqual([at('city')]);
		expect(listsNamed(null, 'City')).toEqual([]);
	});

	it('reads the rows inside groups and beside them, the one chosen, and whether it is off', async () => {
		const { at } = await drawn();
		expect(optionsOf(at('city'))).toEqual([
			{ value: 'kol', textContent: 'Kolkata', disabled: false },
			{ value: 'del', textContent: 'Delhi', disabled: false },
			{ value: 'bom', textContent: 'Mumbai', disabled: true },
		]);
		expect(optionsOf(at('bare'))).toEqual([]);
		expect([chosenIn(at('city')), chosenIn(at('off'))]).toEqual(['kol', undefined]);
		expect([isOff(at('city')), isOff(at('off'))]).toEqual([false, true]);
	});

	it('picks a row and tells the page, one value or several', async () => {
		const { page, at } = await drawn();
		choose(at('city'), 'del');
		expect([page.city(), chosenIn(at('city'))]).toEqual(['del', 'del']);
		choose(at('many'), 'kol');
		expect(page.many()).toEqual(['del', 'kol']);
	});

	it('fails where a person could not pick: a shut list, a greyed row, a row that is not there, no dropdown', async () => {
		const { at } = await drawn();
		expect(() => choose(at('off'), 'kol')).toThrow('"kol" can\'t be picked in off: kol,del,bom');
		expect(() => choose(at('city'), 'bom')).toThrow('"bom" can\'t be picked in city');
		expect(() => choose(at('city'), 'pnq')).toThrow('"pnq" can\'t be picked in city');
		expect(() => optionsOf(at('box'))).toThrow('no theme dropdown at <input id="box">');
		expect(() => optionsOf(null)).toThrow('no theme dropdown at null');
	});
});
