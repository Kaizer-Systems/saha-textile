import { type EnvironmentProviders, provideEnvironmentInitializer } from '@angular/core';

import { Select2Utils } from 'ng-select2-component';

import { applyDisabledState } from './disabled-state';
import { applyOwnEscape } from './own-escape';
import { applyTypedLetters } from './typed-letters';

/**
 * How many options a theme dropdown (select2) needs before its search box appears by itself: the owner's answer to
 * the brief "Dropdowns, alerts and screen polish" (dd-threshold, 19 Dec 2026): "10 options, app-wide, a field may
 * override". The library's own default is 6.
 *
 * A field overrides it with its own `[minCountForSearch]`: `0` shows the search box always (customers, countries,
 * States, calling codes), a large number never.
 */
export const SEARCH_BOX_FROM = 10;

type SearchboxHidden = typeof Select2Utils.isSearchboxHidden;

/** The library's own rule, kept so the app-wide number only fills in when a field names none. */
let libraryRule: SearchboxHidden | null = null;

/**
 * Makes `from` the number every theme dropdown without its own `[minCountForSearch]` uses. ng-select2 reads its
 * default from a module constant with no setting, and asks `Select2Utils.isSearchboxHidden` each time its options
 * change; a field that names no number reaches it as `NaN` (its `numberAttribute` input) or `undefined`.
 */
export function applySearchThreshold(from: number = SEARCH_BOX_FROM): void {
	const rule = (libraryRule ??= Select2Utils.isSearchboxHidden.bind(Select2Utils));
	Select2Utils.isSearchboxHidden = (data, minCountForSearch) =>
		rule(data, minCountForSearch === undefined || Number.isNaN(minCountForSearch) ? from : minCountForSearch);
}

/**
 * One line in the app's providers, for every theme dropdown: the search box appears from `from` options, it keeps every
 * letter typed into it (`applyTypedLetters`: the library's text follows the box at each key, not only on keyup), Esc
 * shuts an open list without closing the pop-up around it (`applyOwnEscape`), and one its form disabled shows it
 * (`applyDisabledState`).
 */
export function provideSearchThreshold(from: number = SEARCH_BOX_FROM): EnvironmentProviders {
	return provideEnvironmentInitializer(() => {
		applySearchThreshold(from);
		applyTypedLetters();
		applyOwnEscape();
		applyDisabledState();
	});
}
