import { describe, expect, it } from 'vitest';

import { FUNCTIONAL_ITEMS, NECESSARY_ITEMS } from '@core/consent/cookie-catalogue';

import { CookieList } from './cookie-list';

describe('CookieList', () => {
	it('lists every item of Cookie settings with its category, necessary ones first', () => {
		const rows = new CookieList().rows;
		expect(rows.map((row) => row.name)).toEqual([...NECESSARY_ITEMS, ...FUNCTIONAL_ITEMS].map((item) => item.name));
		expect(rows.find((row) => row.name === 'selectedCurrency')?.category).toBe('cookie_necessary');
		expect(rows.find((row) => row.name === 'st_locale')).toMatchObject({
			category: 'cookie_functional',
			purpose: 'cookie_item_language',
			keptFor: 'cookie_kept_year',
		});
	});
});
