import { HttpContext } from '@angular/common/http';

import { ONCE_ITEM, ONCE_STEP } from './request-flags';

/*
 * What a page says of its saves when one press of its button sends more than one. A form that sends one save has nothing
 * to say: its key is seen to by `OnceKeyInterceptor`.
 */

/**
 * Several saves to one address, each a save of its own: a request to each of several stores, the addresses typed on a new
 * customer. `nameOf` names an item by what stays the same while the form is open (the store's id, the row's own key), never
 * by its place in the list. An item that failed is sent again under its name and is found if it had been saved after all;
 * the others are not sent again, or are found too when they are steps (`onceStep`).
 */
export function eachOnce<Item, Sent>(
	items: readonly Item[],
	nameOf: (item: Item) => string,
	save: (item: Item, context: HttpContext) => Sent,
): Sent[] {
	const names = items.map(nameOf);
	// Two items under one name would carry one key, and the second would be taken for the first sent again.
	if (new Set(names).size < names.length)
		throw new Error(`Two saves of one list are both named: ${names.join(', ')}`);
	return items.map((item, index) => save(item, onceFor(names[index] as string)));
}

/**
 * One save of a page that stays open over many of them: the folders of an upload, a .zip of the photos ticked just now. It
 * is named by what it is about, so the next one, sent after an answer got lost, is another save and not the first changed.
 */
export const onceFor = (name: string, context = new HttpContext()): HttpContext => context.set(ONCE_ITEM, name);

/**
 * One step of a save that goes on after it: a new customer, then the addresses typed with it. When a later step fails and
 * Save is pressed again, the page begins at the first one, which must then be found and not added a second time.
 */
export const onceStep = (context = new HttpContext()): HttpContext => context.set(ONCE_STEP, true);
