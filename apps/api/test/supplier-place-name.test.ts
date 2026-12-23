import { describe, expect, it } from 'vitest';

import { placeName } from '../src/purchasing/suppliers.service';

/** Where a supplier is, in words (brief 26 revision 10, H1). */
describe('a supplier’s place in words', () => {
	it('names a State in India, a country abroad, and keeps a code it does not know', () => {
		expect(placeName('19', null)).toBe('West Bengal');
		expect(placeName('99', null)).toBe('99');
		expect(placeName('96', { countryCode: 'GB', currency: 'GBP' })).toBe('Outside India · United Kingdom');
		expect(placeName('96', { countryCode: 'ZZ', currency: 'USD' })).toBe('Outside India · Unknown Region');
	});
});
