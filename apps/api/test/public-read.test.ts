import { describe, expect, it } from 'vitest';

import { isPublicRead } from '../src/common/public-read';

describe('which requests skip the shared rate limit', () => {
	it.each([
		['GET', '/catalog/home'],
		['GET', '/catalog/placements?path=sarees'],
		['HEAD', '/catalog/products/x/view'],
		['GET', '/storefront/banners'],
		['GET', '/storefront/youtube?limit=2'],
		// What the shop's page server reads for every page, all from its one address.
		['GET', '/storefront/brand'],
		['HEAD', '/storefront/brand'],
		['GET', '/currency'],
		['GET', '/currency?status=1'],
		['GET', '/storefront/pages/home/layout'],
		['HEAD', '/storefront/pages/home/layout?locale=bn'],
	])('%s %s is a public read', (method, url) => {
		expect(isPublicRead(method, url)).toBe(true);
	});

	it.each([
		['GET', '/catalog/search?q=silk'],
		['POST', '/catalog/questions'],
		['POST', '/catalog/products/x/stock-alerts'],
		['GET', '/auth/storefront/me'],
		['GET', '/cart/abc'],
		['GET', '/catalogue'],
		// Beside, under and spelled like the reads of every page.
		['POST', '/storefront/brand'],
		['GET', '/storefront/brand/'],
		['GET', '/storefront/brand/x'],
		['GET', '/storefront/brands'],
		['GET', '/storefront/%62rand'],
		['GET', '/admin/brand'],
		['GET', '/admin/storefront/brand'],
		['PUT', '/currency'],
		['GET', '/currency/'],
		['GET', '/currency/convert?amountINR=100&code=USD'],
		['GET', '/admin/currency'],
		// A page type that there isn't, and everything but the live layout itself.
		['GET', '/storefront/pages/about_us/layout'],
		['GET', '/storefront/pages/__proto__/layout'],
		['GET', '/storefront/pages//layout'],
		['GET', '/storefront/pages/home'],
		['GET', '/storefront/pages/home/layout/'],
		['GET', '/storefront/pages/home/layout/x'],
		['GET', '/storefront/pages/home/layouts'],
		['GET', '/storefront/pages/x/home/layout'],
		['GET', '/storefront/pages/x?y=/storefront/pages/home/layout'],
		['POST', '/storefront/pages/home/layout'],
		['GET', '/admin/storefront/pages/home/layout'],
		['GET', '/storefront/preview/layout?token=x&locale=en'],
		['POST', '/storefront/preview/exchange'],
		['GET', '/storefront/gift-cards/page'],
		['GET', '/storefront/wishlist'],
		['GET', '/storefront/account/addresses'],
		['GET', '/geo/countries'],
	])('%s %s stays limited', (method, url) => {
		expect(isPublicRead(method, url)).toBe(false);
	});
});
