import { getDebugNode } from '@angular/core';

import { Select2, type Select2Option, Select2Utils, type Select2UpdateValue } from 'ng-select2-component';

/** The theme's dropdown that `list` (its `<select2>`) draws. */
const listOf = (list: Element | null | undefined) => {
	const found = list && getDebugNode(list)?.injector.get(Select2, null, { optional: true });
	if (!found)
		throw new Error(`no theme dropdown at ${list ? `<${list.tagName.toLowerCase()} id="${list.id}">` : list}`);
	return found;
};
const rowsOf = (list: Element | null | undefined): Select2Option[] =>
	(listOf(list).filteredData() ?? []).flatMap((row) => (Select2Utils.isGroup(row) ? row.options : [row]));

/** Whether a field is a theme dropdown, where a spec fills boxes of every kind. */
export const isList = (field: Element | null | undefined): field is HTMLElement => field?.tagName === 'SELECT2';

/** The name a screen reader says for a theme dropdown: its label's words, or its own title. */
export const nameOf = (list: Element | null | undefined) => {
	const box = list?.querySelector('[role=combobox]');
	const label = document.getElementById(box?.getAttribute('aria-labelledby') ?? '')?.textContent?.trim();
	return label || box?.getAttribute('title') || null;
};

/** The theme dropdowns of that name inside `root`, in the order they stand. */
export const listsNamed = (root: Element | null | undefined, name: string) =>
	[...(root?.querySelectorAll<HTMLElement>('select2') ?? [])].filter((list) => nameOf(list) === name);

/** What a theme dropdown offers, row by row: each row's value, its words, and whether it is greyed. */
export const optionsOf = (list: Element | null | undefined) =>
	rowsOf(list).map((row) => ({ value: row.value, textContent: row.label, disabled: !!row.disabled }));

/** The value of the row a theme dropdown shows as chosen; nothing while it shows none. */
export const chosenIn = (list: Element | null | undefined) =>
	[listOf(list).selectedOption].flat().map((row) => row?.value)[0];

/** Whether a theme dropdown is off. */
export const isOff = (list: Element | null | undefined) => listOf(list).disabled();

/** Picks a row in a theme dropdown, as a person does: it shows the row and tells its page. One it can't pick fails. */
export const choose = (list: Element | null | undefined, value: Select2UpdateValue) => {
	const box = listOf(list);
	const row = rowsOf(list).find((one) => one.value === value);
	if (isOff(list) || !row || row.disabled)
		throw new Error(`"${value}" can't be picked in ${list?.id}: ${rowsOf(list).map((one) => one.value)}`);
	box.select(row, false);
	const picked = [box.selectedOption].flat().filter((one) => one !== null);
	box.update.emit({
		component: box,
		value: box.multiple() ? picked.map((one) => one.value) : value,
		options: picked,
	});
};
