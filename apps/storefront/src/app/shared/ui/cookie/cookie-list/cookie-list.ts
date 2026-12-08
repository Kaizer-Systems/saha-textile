import { Component } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { FUNCTIONAL_ITEMS, NECESSARY_ITEMS, type CookieItem } from '@core/consent/cookie-catalogue';

/**
 * The Privacy Policy's cookie table (cookie brief version 2, option 2A, owner 1 Dec 2026): every item the shop stores,
 * what it does, its category and how long it stays. It reads the same list as Cookie settings, so the two can never
 * disagree, and it follows each cookie version by itself. The page places it where its text has a "[cookie-list]" line.
 */
@Component({
	selector: 'app-cookie-list',
	templateUrl: './cookie-list.html',
	imports: [TranslocoModule],
})
export class CookieList {
	readonly rows: ReadonlyArray<CookieItem & { category: string }> = [
		...NECESSARY_ITEMS.map((item) => ({ ...item, category: 'cookie_necessary' })),
		...FUNCTIONAL_ITEMS.map((item) => ({ ...item, category: 'cookie_functional' })),
	];
}
