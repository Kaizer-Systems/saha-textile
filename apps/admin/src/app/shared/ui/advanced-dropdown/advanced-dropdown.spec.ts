import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { AdvancedDropdown } from './advanced-dropdown';
import { DropdownList } from './dropdown-list/dropdown-list';

import type { DropdownOption } from './dropdown-option';

/** A test row: a category with a name and its subcategories. */
type Row = DropdownOption & { name?: string; subcategories?: Row[] };

const options = () => [
	{ id: 1, name: 'Sarees', subcategories: [{ id: 2, name: 'Silk', subcategories: [] }] },
	{ id: 3, name: 'Dress', subcategories: [] },
	{ name: 'No id' },
];

const render = (inputs: Record<string, unknown> = {}) => {
	TestBed.resetTestingModule();
	TestBed.overrideComponent(AdvancedDropdown, {
		set: {
			imports: [],
			template: '<div #dropdownContainer><div class="dropdown-open"></div></div>',
		},
	});
	const fixture = TestBed.createComponent<AdvancedDropdown<Row>>(AdvancedDropdown);
	fixture.componentRef.setInput('options', options());
	fixture.componentRef.setInput('subArrayKey', 'subcategories');
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	const dropdown = fixture.componentInstance;
	dropdown.ngOnChanges();
	const seen: (string | number)[][] = [];
	dropdown.selectedItem.subscribe((value) => seen.push([...value]));
	return { fixture, dropdown, seen };
};

describe('AdvancedDropdown selection', () => {
	it('starts with nothing selected', () => {
		expect(render().dropdown.selectedIds).toEqual([]);
		expect(render({ selectedOption: null }).dropdown.selectedIds).toEqual([]);
	});

	it('shows catalogue categories, whose ids are words, as selected', () => {
		TestBed.resetTestingModule();
		TestBed.overrideComponent(AdvancedDropdown, {
			set: { imports: [], template: '<div #dropdownContainer><div class="dropdown-open"></div></div>' },
		});
		const fixture = TestBed.createComponent<AdvancedDropdown<Row>>(AdvancedDropdown);
		fixture.componentRef.setInput('options', [
			{ id: 'cat_1', name: 'Sarees', subcategories: [{ id: 'cat_2', name: 'Red & White', subcategories: [] }] },
		]);
		fixture.componentRef.setInput('subArrayKey', 'subcategories');
		fixture.componentRef.setInput('selectedOption', ['cat_2']);
		fixture.detectChanges();
		fixture.componentInstance.ngOnChanges();
		expect(fixture.componentInstance.selectedPills.map((pill) => pill.name)).toEqual(['Red & White']);
	});

	it('finds the selected options at any depth', () => {
		expect(render({ selectedOption: ['2', 3] }).dropdown.selectedIds).toEqual([2, 3]);
	});

	it('adds, and removes on a second press', () => {
		const { dropdown, seen } = render();
		const item = { id: 9, name: 'x' };
		dropdown.onSelect(item);
		expect(dropdown.selectedIds).toEqual([9]);
		dropdown.onSelect(item);
		expect(dropdown.selectedIds).toEqual([]);
		expect(seen).toEqual([[9], []]);
	});

	it('holds one item in single mode', () => {
		const { dropdown } = render({ selectSingle: true });
		dropdown.onSelect({ id: 1 });
		dropdown.onSelect({ id: 2 });
		expect(dropdown.selectedIds).toEqual([2]);
	});
});

describe('AdvancedDropdown with a saved choice', () => {
	const tree = () => [
		{ id: 'cat_1', name: 'Sarees', subcategories: [{ id: 'cat_2', name: 'Silk', subcategories: [] }] },
		{ id: 'cat_3', name: 'Dress', subcategories: [] },
	];

	/** The box as a page draws it: whoever listens is there from the start. */
	const draw = (selectedOption: string[], rows: Row[] = tree()) => {
		const drawn = render({ options: [], selectedOption });
		const load = (options: Row[]) => {
			drawn.fixture.componentRef.setInput('options', options);
			drawn.fixture.detectChanges();
			drawn.dropdown.ngOnChanges();
		};
		load(rows);
		return { ...drawn, load, names: () => drawn.dropdown.selectedPills.map((pill) => pill.name) };
	};

	it('keeps the order it was saved in: the first category of a product is its main one', () => {
		const { dropdown, names } = draw(['cat_3', 'cat_2', 'cat_1']);
		expect(dropdown.selectedIds).toEqual(['cat_3', 'cat_2', 'cat_1']);
		expect(names()).toEqual(['Dress', 'Silk', 'Sarees']);
	});

	it('says nothing while it opens, so a page keeps what it loaded', () => {
		expect(draw(['cat_2', 'cat_3']).seen).toEqual([]);
	});

	it('opens before its rows have arrived, and shows the saved choice once they have', () => {
		const { fixture, dropdown } = render({ options: undefined, selectedOption: ['cat_2'] });
		expect(dropdown.selectedIds).toEqual([]);
		fixture.componentRef.setInput('options', tree());
		fixture.detectChanges();
		dropdown.ngOnChanges();
		expect(dropdown.selectedPills.map((pill) => pill.name)).toEqual(['Silk']);
	});

	it('leaves out a saved row the list no longer has', () => {
		expect(draw(['cat_9', 'cat_3']).dropdown.selectedIds).toEqual(['cat_3']);
	});

	it('hands over a new list with each press, so a page can compare it with the one before', () => {
		const { dropdown } = draw(['cat_1']);
		const heard: unknown[] = [];
		dropdown.selectedItem.subscribe((ids) => heard.push(ids));
		dropdown.onSelect(tree()[1]!);
		dropdown.removeItem(dropdown.selectedPills[0]!);
		expect(heard).toEqual([['cat_1', 'cat_3'], ['cat_3']]);
	});

	it('takes a saved row off with one press, also when the list was read again since', () => {
		const { dropdown, seen } = draw(['cat_3', 'cat_1']);
		dropdown.onSelect(tree()[1]!);
		expect(seen).toEqual([['cat_1']]);
	});

	it('keeps what was picked when the list itself is read again', () => {
		const { dropdown, load, names } = draw(['cat_1']);
		dropdown.onSelect(tree()[1]!);
		load([
			{ id: 'cat_3', name: 'Dress materials' },
			{ id: 'cat_1', name: 'Sarees' },
		]);
		expect(names()).toEqual(['Sarees', 'Dress materials']);
	});

	it('follows its page when the page hands over another choice', () => {
		const { fixture, dropdown } = draw(['cat_1']);
		dropdown.onSelect(tree()[1]!);
		fixture.componentRef.setInput('selectedOption', []);
		fixture.detectChanges();
		dropdown.ngOnChanges();
		expect(dropdown.selectedIds).toEqual([]);
	});
});

describe('AdvancedDropdown search', () => {
	const named = () => [
		{ id: 1, name: 'Sarees', subcategories: [{ id: 2, name: 'Silk', subcategories: [] }] },
		{ id: 3, name: 'Dress', subcategories: [] },
	];

	it('matches an item or one of its children, and restores on clear', () => {
		const { dropdown } = render({ options: named() });
		dropdown.term.setValue('silk');
		expect(dropdown.optionsData.map((item) => item.id)).toEqual([1]);
		dropdown.term.setValue('dress');
		expect(dropdown.optionsData.map((item) => item.id)).toEqual([3]);
		dropdown.term.setValue('');
		expect(dropdown.optionsData).toHaveLength(2);
	});

	it('reads items without a child list', () => {
		const { dropdown } = render({ options: [{ id: 1, name: 'Plain' }], subArrayKey: 'none' });
		dropdown.term.setValue('plain');
		expect(dropdown.optionsData).toHaveLength(1);
	});
});

describe('AdvancedDropdown navigation', () => {
	it('opens at the bottom, or above', () => {
		const down = render();
		down.dropdown.toggleDropdown(new Event('click'));
		expect(down.dropdown.isOpen).toBe(true);
		const panel = (fixture: typeof down.fixture) =>
			(fixture.nativeElement as HTMLElement).querySelector('.dropdown-open') as HTMLElement;
		expect(panel(down.fixture).style.top).toBe('100%');
		const up = render({ position: 'top' });
		up.dropdown.toggleDropdown(new Event('click'));
		expect(panel(up.fixture).style.bottom).toBe('100%');
	});

	it('walks into a branch and back', () => {
		const { dropdown } = render();
		const branch = options()[0]!;
		dropdown.subItemClicked(branch);
		expect(dropdown.breadCrumbValues).toEqual([branch]);
		expect(dropdown.optionsData).toBe(branch.subcategories);
		dropdown.changeTo(branch);
		expect(dropdown.breadCrumbValues).toEqual([branch]);
		dropdown.clearOptions();
		expect(dropdown.breadCrumbValues).toEqual([]);
	});

	it('stays put on a leaf, and without a child key', () => {
		const { dropdown } = render();
		dropdown.subItemClicked({ id: 9, subcategories: [] });
		expect(dropdown.breadCrumbValues).toEqual([]);
		const flat = render({ subArrayKey: '' });
		flat.dropdown.changeTo({ id: 9 });
		expect(flat.dropdown.optionsData).toHaveLength(3);
	});

	it('closes on an outside click and removes a pill', () => {
		const { dropdown, seen } = render({ selectedOption: [3] });
		dropdown.isOpen = true;
		dropdown.clickOutside();
		expect(dropdown.isOpen).toBe(false);
		dropdown.removeItem(dropdown.selectedPills[0]);
		expect(dropdown.selectedIds).toEqual([]);
		expect(seen.at(-1)).toEqual([]);
	});
});

describe('DropdownList', () => {
	it('passes presses and arrow clicks up, and leaves the row as it is', () => {
		TestBed.resetTestingModule();
		TestBed.overrideComponent(DropdownList, { set: { imports: [], template: '' } });
		const list = TestBed.createComponent(DropdownList).componentInstance;
		const selected: unknown[] = [];
		const opened: unknown[] = [];
		list.selected.subscribe((value) => selected.push(value));
		list.subItemClicked.subscribe((value) => opened.push(value));
		const item = Object.freeze({ id: 1 });
		list.selected.emit(item);
		expect(selected).toEqual([item]);
		const event = new Event('click');
		list.onArrowClick(event, item);
		expect(opened).toEqual([item]);
	});
});
