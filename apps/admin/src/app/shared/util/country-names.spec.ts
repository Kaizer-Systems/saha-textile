import { describe, expect, it } from 'vitest';

import { countryName } from './country-names';

describe('countryName', () => {
	it('names a country in the page’s language', () => {
		expect(countryName('SM', 'en')).toBe('San Marino');
		expect(countryName('SM', 'bn')).toBe(new Intl.DisplayNames(['bn'], { type: 'region' }).of('SM'));
	});
});
