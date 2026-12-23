import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	isLiveStorefrontPath,
	legacyCatalogReady,
	refreshLegacyCatalog,
	resetLegacyCatalog,
	setLiveCatalog,
} from './legacy-address';

describe('isLiveStorefrontPath (edges)', () => {
	afterEach(() => {
		resetLegacyCatalog();
		vi.unstubAllGlobals();
	});

	it('knows every fixed page by its exact address only', () => {
		for (const path of ['/about-us', '/cart', '/checkout', '/wishlist', '/compare', '/videos', '/search']) {
			expect(isLiveStorefrontPath(path)).toBe(true);
		}
		expect(isLiveStorefrontPath('/cart/extra')).toBe(false);
		expect(isLiveStorefrontPath('/about')).toBe(false);
		expect(isLiveStorefrontPath('/')).toBe(false);
	});

	it('treats a product as live only when its slug is a real product, ignoring anything after it', () => {
		setLiveCatalog({ products: ['red-silk-saree'] });
		expect(isLiveStorefrontPath('/product/red-silk-saree')).toBe(true);
		expect(isLiveStorefrontPath('/product/red-silk-saree/reviews')).toBe(true);
		expect(isLiveStorefrontPath('/product/')).toBe(false);
		expect(isLiveStorefrontPath('/product/blue-silk-saree')).toBe(false);
	});

	it('updates one list without wiping the other', () => {
		setLiveCatalog({ products: ['a'], collections: ['sarees'] });
		setLiveCatalog({ products: ['b'] });
		expect(isLiveStorefrontPath('/product/a')).toBe(false);
		expect(isLiveStorefrontPath('/product/b')).toBe(true);
		expect(isLiveStorefrontPath('/collections/sarees')).toBe(true);
		setLiveCatalog({ collections: ['kurtis'] });
		expect(isLiveStorefrontPath('/product/b')).toBe(true);
		expect(isLiveStorefrontPath('/collections/sarees')).toBe(false);
		expect(isLiveStorefrontPath('/collections/kurtis')).toBe(true);
	});

	it('matches a nested collection path as a whole', () => {
		setLiveCatalog({ collections: ['sarees/silk'] });
		expect(isLiveStorefrontPath('/collections/sarees/silk')).toBe(true);
		expect(isLiveStorefrontPath('/collections/sarees')).toBe(false);
	});

	it('stays not ready when the API answers an error on the first load', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('nope', { status: 503 })),
		);
		await refreshLegacyCatalog('http://api.test');
		expect(legacyCatalogReady()).toBe(false);
	});

	it('forgets everything on reset', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) =>
				url.endsWith('/live-paths')
					? new Response(JSON.stringify({ products: ['p1'], collections: ['c1'] }), { status: 200 })
					: new Response(JSON.stringify([]), { status: 200 }),
			),
		);
		await refreshLegacyCatalog('http://api.test');
		expect(legacyCatalogReady()).toBe(true);
		expect(isLiveStorefrontPath('/product/p1')).toBe(true);
		resetLegacyCatalog();
		expect(legacyCatalogReady()).toBe(false);
		expect(isLiveStorefrontPath('/product/p1')).toBe(false);
		expect(isLiveStorefrontPath('/collections/c1')).toBe(false);
	});
});
