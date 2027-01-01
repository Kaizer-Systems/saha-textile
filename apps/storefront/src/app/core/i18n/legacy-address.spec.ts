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

	it('prefixes a live product path, does not find another, and answers a dead category with 410', () => {
		setLiveCatalog({ products: ['silk'] });
		expect(storefrontAddress('/product/silk', undefined)).toEqual({
			status: 301,
			location: '/en/product/silk',
		});
		// Off the shop for now, or never there: not found, as `/en/product/retired-saree` answers by itself.
		expect(storefrontAddress('/product/retired-saree', undefined)).toEqual({ status: 404 });
		expect(storefrontAddress('/en/product/retired-saree', undefined)).toBeNull();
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

	it('sends back the tags it holds and keeps its lists when the API says they have not changed', async () => {
		resetLegacyCatalog();
		const seen: Array<[string, string | undefined]> = [];
		const answers: Record<string, () => Response> = {
			redirects: () =>
				new Response(JSON.stringify([{ sourcePath: '/old', statusCode: 410 }]), {
					headers: { etag: '"r1"' },
				}),
			live: () =>
				new Response(JSON.stringify({ products: ['silk'], collections: [] }), { headers: { etag: '"l1"' } }),
		};
		vi.useFakeTimers();
		const fetcher = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
			const list = url.includes('legacy-redirects') ? 'redirects' : 'live';
			seen.push([list, init?.headers?.['if-none-match']]);
			return answers[list]!();
		});
		vi.stubGlobal('fetch', fetcher);
		await refreshLegacyCatalog('https://api.test');
		expect(seen).toEqual([
			['redirects', undefined],
			['live', undefined],
		]);
		// Unchanged: 304s, and the copy keeps both lists.
		answers['redirects'] = () => new Response(null, { status: 304 });
		answers['live'] = () => new Response(null, { status: 304 });
		vi.advanceTimersByTime(15_000);
		await refreshLegacyCatalog('https://api.test');
		await vi.advanceTimersByTimeAsync(0);
		expect(seen.slice(2)).toEqual([
			['redirects', '"r1"'],
			['live', '"l1"'],
		]);
		expect(storefrontAddress('/old', undefined)).toEqual({ status: 410 });
		expect(isLiveStorefrontPath('/product/silk')).toBe(true);
		// One list changes: only it is replaced, and its new tag goes back next time; a list without a tag sends none.
		answers['live'] = () => new Response(JSON.stringify({ products: ['cotton'], collections: [] }));
		vi.advanceTimersByTime(15_000);
		await refreshLegacyCatalog('https://api.test');
		await vi.advanceTimersByTimeAsync(0);
		expect([isLiveStorefrontPath('/product/silk'), isLiveStorefrontPath('/product/cotton')]).toEqual([false, true]);
		expect(storefrontAddress('/old', undefined)).toEqual({ status: 410 });
		vi.advanceTimersByTime(15_000);
		await refreshLegacyCatalog('https://api.test');
		await vi.advanceTimersByTimeAsync(0);
		expect(seen.slice(6)).toEqual([
			['redirects', '"r1"'],
			['live', undefined],
		]);
		vi.useRealTimers();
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

	it('before its first good load, lets every request try again at once, and waits for the try', async () => {
		// The shop started before the API (5 Dec 2026): its early tries failed. The next request must not answer from
		// empty tables (every old address a 410) while a backoff runs out.
		const fetcher = vi.fn<(url: string) => Promise<Response>>(async () => reply({}, 500));
		vi.stubGlobal('fetch', fetcher);
		await refreshLegacyCatalog('https://api.test');
		await refreshLegacyCatalog('https://api.test');
		expect(fetcher).toHaveBeenCalledTimes(4);
		expect(legacyCatalogReady()).toBe(false);
		fetcher.mockImplementation(async (url: string) =>
			url.includes('legacy-redirects')
				? reply([{ sourcePath: '/old', statusCode: 301, targetPath: '/en/new' }])
				: reply({ products: [], collections: [] }),
		);
		await refreshLegacyCatalog('https://api.test');
		expect(legacyCatalogReady()).toBe(true);
		expect(storefrontAddress('/old', undefined)).toEqual({ status: 301, location: '/en/new' });
	});

	it('before its first good load, makes requests that come together share one try', async () => {
		const waiting: Array<[string, (value: Response) => void]> = [];
		const fetcher = vi.fn((url: string) => new Promise<Response>((resolve) => waiting.push([url, resolve])));
		vi.stubGlobal('fetch', fetcher);
		let returned = 0;
		const first = refreshLegacyCatalog('https://api.test').then(() => (returned += 1));
		const second = refreshLegacyCatalog('https://api.test').then(() => (returned += 1));
		await Promise.resolve();
		expect([returned, fetcher.mock.calls.length]).toEqual([0, 2]);
		for (const [url, resolve] of waiting)
			resolve(url.includes('legacy-redirects') ? reply([]) : reply({ products: [], collections: [] }));
		await Promise.all([first, second]);
		expect([returned, legacyCatalogReady()]).toEqual([2, true]);
	});

	it('before its first good load, lets a request go after a second while a slow load carries on', async () => {
		// An API that answers late (the slow-API browser test, 5 Dec 2026): no request waits out the load's 3 s.
		vi.useFakeTimers();
		const waiting: Array<[string, (value: Response) => void]> = [];
		const fetcher = vi.fn((url: string) => new Promise<Response>((resolve) => waiting.push([url, resolve])));
		vi.stubGlobal('fetch', fetcher);
		let returned = false;
		const first = refreshLegacyCatalog('https://api.test').then(() => (returned = true));
		await vi.advanceTimersByTimeAsync(999);
		expect(returned).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await first;
		expect([returned, legacyCatalogReady()]).toEqual([true, false]);
		// The next request joins the load still in flight instead of starting another, and it lands for everyone.
		const second = refreshLegacyCatalog('https://api.test');
		expect(fetcher).toHaveBeenCalledTimes(2);
		for (const [url, resolve] of waiting)
			resolve(url.includes('legacy-redirects') ? reply([]) : reply({ products: ['silk'], collections: [] }));
		await second;
		expect([legacyCatalogReady(), isLiveStorefrontPath('/product/silk')]).toEqual([true, true]);
		vi.useRealTimers();
	});

	it('once loaded, keeps the copy on a failure, backs off, and never makes a visitor wait for a refresh', async () => {
		vi.useFakeTimers();
		const fetcher = vi.fn(async () => reply({ products: ['silk'], collections: [] }));
		vi.stubGlobal('fetch', fetcher);
		await refreshLegacyCatalog('https://api.test');
		expect(fetcher).toHaveBeenCalledTimes(2);
		// Fresh for 15 s: no load at all.
		await refreshLegacyCatalog('https://api.test');
		expect(fetcher).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(15_000);
		fetcher.mockImplementation(async () => reply({}, 500));
		await refreshLegacyCatalog('https://api.test');
		await vi.advanceTimersByTimeAsync(0);
		expect(fetcher).toHaveBeenCalledTimes(4);
		expect([legacyCatalogReady(), isLiveStorefrontPath('/product/silk')]).toEqual([true, true]);
		// Within the backoff (1 s after a first failure) nothing is asked again; after it, a refresh starts and the
		// request that started it does not wait for it.
		await refreshLegacyCatalog('https://api.test');
		expect(fetcher).toHaveBeenCalledTimes(4);
		vi.advanceTimersByTime(1_000);
		let answer: (value: Response) => void = () => {};
		fetcher.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
		let returned = false;
		const third = refreshLegacyCatalog('https://api.test').then(() => (returned = true));
		await Promise.resolve();
		await Promise.resolve();
		expect([returned, fetcher.mock.calls.length]).toEqual([true, 6]);
		answer(reply([]));
		await third;
		vi.useRealTimers();
	});
});
