import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	isLiveStorefrontPath,
	legacyCatalogReady,
	refreshLegacyCatalog,
	resetLegacyCatalog,
	setLegacyRedirectRows,
	setLiveCatalog,
	storefrontAddress,
} from './legacy-address';
import { resetSupportedLocales, setRetiredLocales, setSupportedLocales } from './locale';

describe('storefrontAddress', () => {
	afterEach(() => {
		setLegacyRedirectRows([]);
		setLiveCatalog({ products: [], collections: [] });
	});

	it('sends a switched-off language’s pages to English before any saved redirect', () => {
		setSupportedLocales(['en']);
		setRetiredLocales(['bn']);
		setLegacyRedirectRows([{ sourcePath: '/bn/old', statusCode: 410 }]);
		expect(storefrontAddress('/bn/old', undefined)).toEqual({
			status: 301,
			location: '/en/old',
			cacheSeconds: 3600,
		});
		resetSupportedLocales();
		setSupportedLocales(['en', 'bn']);
	});

	it('opens a share link’s short address in the visitor’s language, never as an old address', () => {
		const code = 'k7Q2mX9vT3abcdefghijkl';
		expect(storefrontAddress(`/s/${code}`, undefined)).toEqual({ status: 302, location: `/en/s/${code}` });
		expect(storefrontAddress(`/s/${code}/?utm=x`, 'bn')).toEqual({ status: 302, location: `/bn/s/${code}?utm=x` });
		expect(storefrontAddress(`/s/${code}`, 'xx')).toEqual({ status: 302, location: `/en/s/${code}` });
		// Not a share code: the old-address rules still decide.
		expect(storefrontAddress('/s/ab', undefined)).toEqual({ status: 410 });
		expect(storefrontAddress(`/en/s/${code}`, 'bn')).toBeNull();
	});

	it('opens our payment link from the email and SMS in the visitor’s language, never as an old address', () => {
		const token = 'aB3_x-9QwErTyUiOpAsDfGhJkLzXcVbN';
		expect(storefrontAddress(`/pay/${token}`, undefined)).toEqual({ status: 302, location: `/en/pay/${token}` });
		expect(storefrontAddress(`/pay/${token}/`, 'bn')).toEqual({ status: 302, location: `/bn/pay/${token}` });
		expect(storefrontAddress('/pay/short', undefined)).toEqual({ status: 410 });
		expect(storefrontAddress(`/en/pay/${token}`, 'bn')).toBeNull();
	});

	it('sends / to the remembered locale', () => {
		expect(storefrontAddress('/', 'bn')).toEqual({ location: '/bn/', status: 302 });
	});

	it('prefixes a live product path and answers a dead category with 410', () => {
		setLiveCatalog({ products: ['silk'] });
		expect(storefrontAddress('/product/silk', undefined)).toEqual({
			status: 301,
			location: '/en/product/silk',
		});
		expect(storefrontAddress('/product/retired-saree', undefined)).toEqual({ status: 410 });
		expect(storefrontAddress('/product-category/silk', undefined)).toEqual({ status: 410 });
	});

	it('lets a cached row win and serves a Bengali page as itself', () => {
		setLegacyRedirectRows([
			{ sourcePath: '/product-category/silk', statusCode: 301, targetPath: '/en/collections/silk-sarees' },
		]);
		expect(storefrontAddress('/product-category/silk/', undefined)).toEqual({
			status: 301,
			location: '/en/collections/silk-sarees',
		});
		expect(storefrontAddress('/bn/cart', 'en')).toBeNull();
	});

	it('answers a locale-prefixed old category with 410 and leaves a new-site typo alone', () => {
		expect(storefrontAddress('/en/product-category/silk', undefined)).toEqual({ status: 410 });
		expect(storefrontAddress('/en/no-such-page', undefined)).toBeNull();
	});
});

describe('live paths and the catalogue refresh', () => {
	afterEach(() => {
		resetLegacyCatalog();
		vi.unstubAllGlobals();
	});

	const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

	it('knows the pages that exist', () => {
		setLiveCatalog({ collections: ['sarees'] });
		expect(isLiveStorefrontPath('/blog/a')).toBe(true);
		expect(isLiveStorefrontPath('/account/orders')).toBe(true);
		expect(isLiveStorefrontPath('/auth/login')).toBe(true);
		expect(isLiveStorefrontPath('/collections/sarees')).toBe(true);
		expect(isLiveStorefrontPath('/collections/')).toBe(false);
		expect(isLiveStorefrontPath('/collections/none')).toBe(false);
	});

	it('loads rows and live pages, keeping only well-formed ones', async () => {
		const fetcher = vi.fn(async (url: string) =>
			url.includes('legacy-redirects')
				? reply([
						{ sourcePath: '/old', statusCode: 301, targetPath: '/en/new' },
						{ sourcePath: '/gone', statusCode: 410 },
						{ sourcePath: '/temp', statusCode: 302, targetPath: 7 },
						{ sourcePath: '/bad', statusCode: 200 },
						{ statusCode: 301 },
						{ sourcePath: 7 },
						null,
						'text',
					])
				: reply({ products: ['silk', 7], collections: 'not a list' }),
		);
		vi.stubGlobal('fetch', fetcher);
		expect(legacyCatalogReady()).toBe(false);
		await refreshLegacyCatalog('https://api.test');
		expect(legacyCatalogReady()).toBe(true);
		expect(storefrontAddress('/old', undefined)).toEqual({ status: 301, location: '/en/new' });
		expect(isLiveStorefrontPath('/product/silk')).toBe(true);
		await refreshLegacyCatalog('https://api.test');
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it('copes with replies of the wrong shape', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => reply('nope')),
		);
		await refreshLegacyCatalog('https://api.test');
		expect(legacyCatalogReady()).toBe(true);
		resetLegacyCatalog();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => reply(null)),
		);
		await refreshLegacyCatalog('https://api.test');
		expect(legacyCatalogReady()).toBe(true);
	});

	it('keeps the last copy on a failure and backs off', async () => {
		const fetcher = vi.fn(async () => reply({}, 500));
		vi.stubGlobal('fetch', fetcher);
		await refreshLegacyCatalog('https://api.test');
		expect(legacyCatalogReady()).toBe(false);
		const calls = fetcher.mock.calls.length;
		await refreshLegacyCatalog('https://api.test');
		expect(fetcher.mock.calls.length).toBe(calls);
	});

	it('holds only the first request back; later retries run without making a visitor wait', async () => {
		vi.useFakeTimers();
		let answer: (value: Response) => void = () => {};
		const fetcher = vi.fn(async () => reply({}, 500));
		vi.stubGlobal('fetch', fetcher);
		await refreshLegacyCatalog('https://api.test');
		expect(legacyCatalogReady()).toBe(false);
		vi.advanceTimersByTime(2_000);
		fetcher.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
		let returned = false;
		const second = refreshLegacyCatalog('https://api.test').then(() => (returned = true));
		await Promise.resolve();
		await Promise.resolve();
		expect(returned).toBe(true);
		expect(fetcher).toHaveBeenCalledTimes(4);
		answer(reply([]));
		answer(reply({ products: [], collections: [] }));
		await second;
		vi.useRealTimers();
	});
});
