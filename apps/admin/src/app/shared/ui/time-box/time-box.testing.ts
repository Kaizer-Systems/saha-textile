import { getDebugNode } from '@angular/core';

import { Select2, type Select2UpdateValue } from 'ng-select2-component';

const listOf = (list: Element | null | undefined) => getDebugNode(list as Element)?.injector.get(Select2) as Select2;

/** A row picked in the time list `list` (its `<select2>`), as the theme's dropdown says it; an unknown one is said too. */
export const pickRow = (list: Element | null | undefined, value: Select2UpdateValue) =>
	listOf(list).update.emit({ component: listOf(list), value, options: null });

/** The time a box shows: its row's value, or the hour and the minute where it has two lists. */
export const timeIn = (list: Element | null | undefined) => {
	const minute = list?.closest('app-time-box')?.querySelector(`#${list.id}_minute`);
	return minute ? `${listOf(list).value()}:${listOf(minute).value()}` : listOf(list).value();
};
