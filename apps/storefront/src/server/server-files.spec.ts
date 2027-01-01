import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LOCAL_ADMIN_ORIGIN, previewAdminOrigin } from './admin-origin';
import { serverApiUrl } from './api-url';
import locale from './middleware/locale';
import preview from './middleware/preview';
import searchVisibility from './middleware/search-visibility';
import seoFiles from './middleware/seo-files';
import webManifest from './middleware/web-manifest';
import { hiddenFromSearch } from './search-visibility';

const h3 = vi.hoisted(() => ({
	getCookie: vi.fn(() => undefined as string | undefined),
	getRequestURL: vi.fn(() => ({
		protocol: 'https:',
		origin: 'https://origin.test',
		href: 'https://origin.test/en/__preview/home',
	})),
	send: vi.fn(async () => undefined),
	sendRedirect: vi.fn(async () => undefined),
	setCookie: vi.fn(),
	setResponseHeaders: vi.fn(),
	setResponseStatus: vi.fn(),
}));

const address = vi.hoisted(() => ({
	legacyCatalogReady: vi.fn(() => true),
	refreshLegacyCatalog: vi.fn(async () => {}),
	storefrontAddress: vi.fn((): unknown => null),
}));

vi.mock('h3', () => ({ ...h3, defineEventHandler: (handler: unknown) => handler }));
vi.mock('../app/core/i18n/legacy-address', () => address);
vi.mock('../../public/environments/environment', () => ({ environment: { apiUrl: 'https://api.test' } }));

type Handler = (event: unknown) => Promise<unknown>;

const event = (path: string, overrides: Record<string, unknown> = {}, headers: Record<string, string> = {}) => ({
	method: 'GET',
	path,
	node: { req: { url: path, headers, ...overrides }, res: { statusCode: 200 } },
});

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(() => {
	vi.unstubAllGlobals();
	delete process.env['SAHA_TEXTILE_PUBLIC_CONFIG'];
	delete process.env['ADMIN_ORIGIN'];
	delete process.env['DEPLOY_ENV'];
});

describe('search visibility', () => {
	const run = (input: unknown) => (searchVisibility as unknown as (event: unknown) => unknown)(input);

	it('marks every answer noindex on staging and a development server, and nothing elsewhere', () => {
		for (const deployEnv of ['staging', 'development']) {
			process.env['DEPLOY_ENV'] = deployEnv;
			expect(hiddenFromSearch()).toBe(true);
			run(event('/en/product/x'));
			expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(expect.anything(), {
				'X-Robots-Tag': 'noindex, nofollow',
			});
		}
		h3.setResponseHeaders.mockClear();
		for (const deployEnv of ['production', 'local', undefined]) {
			if (deployEnv) process.env['DEPLOY_ENV'] = deployEnv;
			else delete process.env['DEPLOY_ENV'];
			expect(hiddenFromSearch()).toBe(false);
			run(event('/en/product/x'));
		}
		expect(h3.setResponseHeaders).not.toHaveBeenCalled();
	});

	it('reads no environment where there is no process', () => {
		vi.stubGlobal('process', undefined);
		try {
			expect(hiddenFromSearch()).toBe(false);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe('serverApiUrl', () => {
	it("reads the deployment's config, which Angular's start-up never applies here", () => {
		process.env['SAHA_TEXTILE_PUBLIC_CONFIG'] = JSON.stringify({ apiUrl: 'https://api.shop.test' });
		expect(serverApiUrl()).toBe('https://api.shop.test');
	});

	it('falls back to the local default when the config is missing, empty or broken', () => {
		expect(serverApiUrl()).toBe('https://api.test');
		for (const value of ['', '{"siteUrl":"https://shop.test"}', '{"apiUrl":5}', '{"apiUrl":""}', 'not json']) {
			process.env['SAHA_TEXTILE_PUBLIC_CONFIG'] = value;
			expect(serverApiUrl()).toBe('https://api.test');
		}
	});
});

describe('locale middleware', () => {
	const run = (input: unknown) => (locale as unknown as Handler)(input);

	it("loads redirects and live addresses from the deployment's API, not the built-in default", async () => {
		process.env['SAHA_TEXTILE_PUBLIC_CONFIG'] = JSON.stringify({ apiUrl: 'https://api.shop.test' });
		await run(event('/en/'));
		expect(address.refreshLegacyCatalog).toHaveBeenCalledWith('https://api.shop.test');
	});

	it('leaves anything but a page read alone', async () => {
		expect(await run({ ...event('/x'), method: 'POST' })).toBeUndefined();
		expect(address.refreshLegacyCatalog).not.toHaveBeenCalled();
	});

	it('passes through a page that needs no change', async () => {
		expect(await run(event('/en/'))).toBeUndefined();
		expect(address.storefrontAddress).toHaveBeenCalledWith('/en/', undefined);
	});

	it('reads the path the visitor asked for', async () => {
		await run({ ...event('/index.html', { originalUrl: '/asked' }), method: 'HEAD' });
		expect(address.storefrontAddress).toHaveBeenCalledWith('/asked', undefined);
		await run(event('/index.html', { originalUrl: 5 }));
		expect(address.storefrontAddress).toHaveBeenLastCalledWith('/index.html', undefined);
	});

	it('renders the gone page for a 410, in the language of the address', async () => {
		address.storefrontAddress.mockReturnValue({ status: 410 });
		const bengali = event('/bn/old', { originalUrl: '/bn/old' });
		expect(await run(bengali)).toBeUndefined();
		expect(bengali.node.res.statusCode).toBe(410);
		expect(bengali.node.req.url).toBe('/bn/gone');
		expect(bengali.node.req).toHaveProperty('originalUrl', '/bn/gone');
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(expect.anything(), {
			'Cache-Control': 'public, max-age=3600',
			'X-Robots-Tag': 'noindex',
		});
		const english = event('/old');
		await run(english);
		expect(english.node.req.url).toBe('/en/gone');
		expect(english.node.req).not.toHaveProperty('originalUrl');
	});

	it('renders the not-found page for a product that is not on the shop, and never caches it', async () => {
		address.storefrontAddress.mockReturnValue({ status: 404 });
		const request = event('/product/off-for-now', { originalUrl: '/product/off-for-now' });
		expect(await run(request)).toBeUndefined();
		expect(request.node.res.statusCode).toBe(404);
		expect(request.node.req.url).toBe('/en/404');
		expect(request.node.req).toHaveProperty('originalUrl', '/en/404');
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(expect.anything(), {
			'Cache-Control': 'no-store',
			'X-Robots-Tag': 'noindex',
		});
	});

	it('refuses to cache a 410 before the catalogue has loaded', async () => {
		address.storefrontAddress.mockReturnValue({ status: 410 });
		address.legacyCatalogReady.mockReturnValue(false);
		await run(event('/old'));
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ 'Cache-Control': 'no-store' }),
		);
		address.legacyCatalogReady.mockReturnValue(true);
	});

	it('redirects, keeping a 302 private', async () => {
		address.storefrontAddress.mockReturnValue({ status: 302, location: '/bn/' });
		expect(await run(event('/'))).toBe(true);
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(expect.anything(), {
			'Cache-Control': 'private, no-store',
			Vary: 'Cookie',
		});
		address.storefrontAddress.mockReturnValue({ status: 301, location: '/en/x' });
		h3.setResponseHeaders.mockClear();
		expect(await run(event('/x'))).toBe(true);
		expect(h3.setResponseHeaders).not.toHaveBeenCalled();
		expect(h3.sendRedirect).toHaveBeenLastCalledWith(expect.anything(), '/en/x', 301);
	});

	it('keeps a switched-off language’s 301 for an hour, so switching it back on brings its pages back', async () => {
		address.storefrontAddress.mockReturnValue({ status: 301, location: '/en/product/x', cacheSeconds: 3600 });
		h3.setResponseHeaders.mockClear();
		expect(await run(event('/bn/product/x'))).toBe(true);
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(expect.anything(), {
			'Cache-Control': 'public, max-age=3600',
		});
		expect(h3.sendRedirect).toHaveBeenLastCalledWith(expect.anything(), '/en/product/x', 301);
	});

	it('does nothing with an answer that has no address', async () => {
		address.storefrontAddress.mockReturnValue({ status: 301 });
		expect(await run(event('/x'))).toBeUndefined();
		expect(h3.sendRedirect).not.toHaveBeenCalled();
	});
});

describe('SEO files', () => {
	const run = (input: unknown) => (seoFiles as unknown as Handler)(input);

	it('ignores other methods and paths', async () => {
		expect(await run({ ...event('/robots.txt'), method: 'POST' })).toBeUndefined();
		expect(await run(event('/other?x=1'))).toBeUndefined();
	});

	it('serves robots with the host the visitor used', async () => {
		expect(await run(event('/robots.txt', {}, { host: 'shop.test' }))).toBe(true);
		expect(h3.send).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.stringContaining('Sitemap: https://shop.test/sitemap.xml'),
			expect.any(String),
		);
		await run(event('/robots.txt?x=1', {}, { 'x-forwarded-host': 'edge.test', host: 'shop.test' }));
		expect(h3.send).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.stringContaining('https://edge.test/'),
			expect.any(String),
		);
		await run({ ...event('/robots.txt', {}, { ':authority': 'h2.test' }), method: 'HEAD' });
		expect(h3.send).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.stringContaining('https://h2.test/'),
			expect.any(String),
		);
		await run(event('/robots.txt'));
		expect(h3.send).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.stringContaining('https://origin.test/'),
			expect.any(String),
		);
	});

	it('asks every crawler to stay out of staging and a development server', async () => {
		for (const deployEnv of ['staging', 'development']) {
			process.env['DEPLOY_ENV'] = deployEnv;
			expect(await run(event('/robots.txt', {}, { host: 'staging.test' }))).toBe(true);
			expect(h3.send).toHaveBeenLastCalledWith(
				expect.anything(),
				'User-agent: *\nDisallow: /\n',
				expect.any(String),
			);
		}
		process.env['DEPLOY_ENV'] = 'production';
		await run(event('/robots.txt', {}, { host: 'shop.test' }));
		expect(h3.send).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.stringContaining('Allow: /\n\nSitemap: https://shop.test/sitemap.xml'),
			expect.any(String),
		);
	});

	it('reads the path the visitor asked for', async () => {
		expect(await run(event('/index.html', { originalUrl: '/robots.txt' }))).toBe(true);
		expect(await run(event('/index.html', { originalUrl: 5 }))).toBeUndefined();
	});

	it('lists the live addresses', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ paths: ['/en/', '/en/product/red'] }))),
		);
		await run(event('/sitemap.xml', {}, { host: 'shop.test' }));
		const body = (h3.send.mock.calls.at(-1) as unknown as [unknown, string])[1];
		expect(body).toContain('<loc>https://shop.test/en/product/red</loc>');
	});

	it("asks the deployment's API, not the local default", async () => {
		process.env['SAHA_TEXTILE_PUBLIC_CONFIG'] = JSON.stringify({ apiUrl: 'https://api.shop.test' });
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ paths: ['/en/'], questions: [] }))),
		);
		await run(event('/sitemap.xml', {}, { host: 'shop.test' }));
		const called = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((call) => call[0]);
		expect(called).toEqual(
			expect.arrayContaining([
				'https://api.shop.test/catalog/sitemap?part=1',
				'https://api.shop.test/catalog/faq',
			]),
		);
		expect(called.every((url) => String(url).startsWith('https://api.shop.test/'))).toBe(true);
	});

	it('names the other-language version of each address, with English as the default', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(JSON.stringify({ paths: ['/bn/product/red', '/en/product/red', '/en/about'] })),
			),
		);
		await run(event('/sitemap.xml', {}, { host: 'shop.test' }));
		const body = (h3.send.mock.calls.at(-1) as unknown as [unknown, string])[1];
		const pair =
			'<xhtml:link rel="alternate" hreflang="en" href="https://shop.test/en/product/red"/>' +
			'<xhtml:link rel="alternate" hreflang="bn" href="https://shop.test/bn/product/red"/>' +
			'<xhtml:link rel="alternate" hreflang="x-default" href="https://shop.test/en/product/red"/>';
		expect(body).toContain(`<loc>https://shop.test/bn/product/red</loc>${pair}</url>`);
		expect(body).toContain(`<loc>https://shop.test/en/product/red</loc>${pair}</url>`);
		expect(body).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
	});

	const sitemapWith = (faq: () => Promise<Response>) =>
		vi.fn(async (url: string) =>
			url.endsWith('/catalog/faq')
				? faq()
				: new Response(JSON.stringify({ paths: ['/en/', '/en/contact-us', '/bn/blog/bn-only'] })),
		);
	const sitemapBody = () => (h3.send.mock.calls.at(-1) as unknown as [unknown, string])[1];

	it("adds the shop's own pages in every language, once each, leaving out an empty FAQ", async () => {
		vi.stubGlobal(
			'fetch',
			sitemapWith(async () => new Response('[]')),
		);
		await run(event('/sitemap.xml', {}, { host: 'shop.test' }));
		const body = sitemapBody();
		for (const page of [
			'/blogs',
			'/collections',
			'/contact-us',
			'/privacy-policy',
			'/terms-conditions',
			'/videos',
		]) {
			expect(body).toContain(`<loc>https://shop.test/en${page}</loc>`);
			expect(body).toContain(`<loc>https://shop.test/bn${page}</loc>`);
		}
		expect(body.split('<loc>https://shop.test/en/contact-us</loc>')).toHaveLength(2);
		expect(body).not.toContain('/faq');
		expect(body).not.toContain('/about-us');
		// A page in Bengali only names itself, with no English default to point at.
		expect(body).toContain(
			'<loc>https://shop.test/bn/blog/bn-only</loc><xhtml:link rel="alternate" hreflang="bn" href="https://shop.test/bn/blog/bn-only"/></url>',
		);
	});

	it('lists the FAQ once it has questions, and not when it cannot be read', async () => {
		vi.stubGlobal(
			'fetch',
			sitemapWith(async () => new Response('[{"id":"q1"}]')),
		);
		await run(event('/sitemap.xml', {}, { host: 'shop.test' }));
		expect(sitemapBody()).toContain('<loc>https://shop.test/bn/faq</loc>');
		vi.stubGlobal(
			'fetch',
			sitemapWith(async () => new Response('', { status: 500 })),
		);
		await run(event('/sitemap.xml', {}, { host: 'shop.test' }));
		expect(sitemapBody()).not.toContain('/faq');
		vi.stubGlobal(
			'fetch',
			sitemapWith(async () => {
				throw new Error('down');
			}),
		);
		await run(event('/sitemap.xml', {}, { host: 'shop.test' }));
		expect(sitemapBody()).not.toContain('/faq');
	});

	it.each([
		['refuses', async () => new Response('', { status: 500 })],
		['does not know the list', async () => new Response('', { status: 404 })],
		[
			'does not answer',
			async () => {
				throw new Error('down');
			},
		],
	])('answers 503 when the API %s', async (_how, answer) => {
		vi.stubGlobal('fetch', vi.fn(answer));
		const request = event('/sitemap.xml');
		await run(request);
		expect(request.node.res.statusCode).toBe(503);
		expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(expect.anything(), {
			'Cache-Control': 'no-store',
			'Retry-After': '60',
		});
	});

	/** An API whose addresses are in `parts` parts. */
	const longList = (parts: number) =>
		vi.fn(async (url: string) => {
			if (url.endsWith('/catalog/faq')) return new Response('[]');
			const part = Number(new URL(url).searchParams.get('part'));
			return part > parts
				? new Response('{}', { status: 404 })
				: new Response(JSON.stringify({ paths: [`/en/product/saree-${part}`], parts }));
		});

	it('names a file for each part of a list too long for one', async () => {
		vi.stubGlobal('fetch', longList(3));
		expect(await run(event('/sitemap.xml', {}, { host: 'shop.test' }))).toBe(true);
		expect(sitemapBody()).toBe(
			'<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
				[1, 2, 3].map((n) => `<sitemap><loc>https://shop.test/sitemap-part-${n}.xml</loc></sitemap>`).join('') +
				'</sitemapindex>',
		);
		expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(expect.anything(), {
			'Cache-Control': 'public, max-age=3600',
		});
	});

	it("lists each part in its own file, with the shop's own pages in the first", async () => {
		vi.stubGlobal('fetch', longList(3));
		expect(await run(event('/sitemap-part-1.xml', {}, { host: 'shop.test' }))).toBe(true);
		expect(sitemapBody()).toContain('<loc>https://shop.test/en/product/saree-1</loc>');
		expect(sitemapBody()).toContain('<loc>https://shop.test/bn/contact-us</loc>');
		await run(event('/sitemap-part-3.xml', {}, { host: 'shop.test' }));
		expect(sitemapBody()).toContain('<urlset');
		expect(sitemapBody().match(/<loc>[^<]+/g)).toEqual(['<loc>https://shop.test/en/product/saree-3']);
	});

	it('answers 404 for a part that is not there, uncached: it may come back', async () => {
		vi.stubGlobal('fetch', longList(3));
		const request = event('/sitemap-part-4.xml');
		expect(await run(request)).toBe(true);
		expect(request.node.res.statusCode).toBe(404);
		expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(expect.anything(), { 'Cache-Control': 'no-store' });
		expect(await run(event('/sitemap-part-0.xml'))).toBeUndefined();
	});
});

describe('web manifest middleware', () => {
	const run = (input: unknown) => (webManifest as unknown as Handler)(input);
	const sent = () => JSON.parse((h3.send.mock.calls as unknown[][])[0][1] as string) as Record<string, unknown>;
	const brand = {
		shopName: 'Sample Shop',
		icons: { '192': 'https://cdn.test/192.png', '512': 'https://cdn.test/512.png' },
	};

	it('leaves everything else alone', async () => {
		expect(await run({ ...event('/manifest.webmanifest'), method: 'POST' })).toBeUndefined();
		expect(await run(event('/en/'))).toBeUndefined();
		expect(h3.send).not.toHaveBeenCalled();
	});

	it('serves the Brand Kit in the language asked for', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: true, json: async () => brand })),
		);
		expect(await run(event('/manifest.webmanifest?lang=bn'))).toBe(true);
		expect(fetch).toHaveBeenCalledWith('https://api.test/storefront/brand', expect.anything());
		expect(sent()).toMatchObject({ name: 'Sample Shop', start_url: '/bn/' });

		process.env['SAHA_TEXTILE_PUBLIC_CONFIG'] = JSON.stringify({ apiUrl: 'https://api.shop.test' });
		await run(event('/manifest.webmanifest?lang=bn'));
		expect(fetch).toHaveBeenLastCalledWith('https://api.shop.test/storefront/brand', expect.anything());
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(expect.anything(), {
			'Cache-Control': 'public, max-age=300',
		});
		expect((h3.send.mock.calls as unknown[][])[0][2]).toBe('application/manifest+json; charset=utf-8');
	});

	it('reads the path the visitor asked for, and refuses an unknown language', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: true, json: async () => brand })),
		);
		// As on the development server: Vite's own middleware has rewritten the address, and the language is only here.
		const asked = (lang: string) => ({
			...event('/index.html', { originalUrl: `/manifest.webmanifest?lang=${lang}` }),
			method: 'HEAD',
		});
		expect(await run(asked('bn'))).toBe(true);
		expect(sent()).toMatchObject({ start_url: '/bn/' });
		h3.send.mockClear();
		expect(await run(asked('de'))).toBe(true);
		expect(sent()).toMatchObject({ start_url: '/en/' });
	});

	it('still answers, uncached, when the API fails or refuses', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: false })),
		);
		await run(event('/manifest.webmanifest'));
		expect(sent()).toMatchObject({ name: 'Saha Textile' });
		expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(expect.anything(), { 'Cache-Control': 'no-store' });

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new Error('down'))),
		);
		expect(await run(event('/manifest.webmanifest'))).toBe(true);
		expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(expect.anything(), { 'Cache-Control': 'no-store' });
	});
});

describe('preview middleware (Page Builder step 6)', () => {
	const run = (input: unknown) => (preview as unknown as Handler)(input);
	const code = 'c'.repeat(43);

	it('leaves every other address alone', async () => {
		for (const path of ['/en/', '/__preview/home', '/en/__preview/home/x', '/en/product/__preview']) {
			expect(await run(event(path))).toBeUndefined();
		}
		expect(h3.setResponseHeaders).not.toHaveBeenCalled();
	});

	it('swaps a code for a session cookie on this language’s preview path, then drops the code', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: true, json: async () => ({ token: 't'.repeat(43) }) })),
		);
		expect(await run(event(`/bn/__preview/home?code=${code}`))).toBe(true);
		expect(fetch).toHaveBeenCalledWith(
			'https://api.test/storefront/preview/exchange',
			expect.objectContaining({ body: JSON.stringify({ code }) }),
		);
		expect(h3.setCookie).toHaveBeenCalledWith(expect.anything(), 'st_preview', 't'.repeat(43), {
			path: '/bn/__preview',
			httpOnly: true,
			secure: true,
			sameSite: 'none',
			maxAge: 3600,
		});
		expect(h3.sendRedirect).toHaveBeenCalledWith(expect.anything(), '/bn/__preview/home', 302);
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				'X-Robots-Tag': 'noindex, nofollow',
				'Cache-Control': 'no-store',
				'Referrer-Policy': 'no-referrer',
				'Content-Security-Policy': `frame-ancestors ${LOCAL_ADMIN_ORIGIN}`,
			}),
		);
	});

	it('answers 404 to a refused code, and to a visit without a session', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: false })),
		);
		// Sent and handled, never thrown: the development server stops on what a middleware throws.
		expect(await run(event(`/en/__preview/home?code=${code}`))).toBe(true);
		expect(await run(event('/en/__preview/home'))).toBe(true);
		expect(fetch).toHaveBeenCalledOnce();
		expect(h3.setCookie).not.toHaveBeenCalled();
		expect(h3.setResponseStatus.mock.calls.map((call) => call.slice(1))).toEqual([
			[404, 'No such preview'],
			[404, 'No such preview'],
		]);
		// The words of the built server's own 404, which nobody may frame.
		const [, body, type] = h3.send.mock.lastCall as unknown as [unknown, string, string];
		expect(type).toBe('application/json');
		expect(JSON.parse(body)).toEqual({
			error: true,
			url: 'https://origin.test/en/__preview/home',
			statusCode: 404,
			statusMessage: 'No such preview',
			message: 'No such preview',
		});
		expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(expect.anything(), {
			'X-Content-Type-Options': 'nosniff',
			'X-Frame-Options': 'DENY',
			'Content-Security-Policy': "script-src 'none'; frame-ancestors 'none';",
		});
	});

	it('passes a visit with a session on to the page', async () => {
		h3.getCookie.mockReturnValue('t'.repeat(43));
		expect(await run(event('/en/__preview/home'))).toBeUndefined();
	});
});

describe('the admin origin that may frame the preview', () => {
	it('is the deployment’s ADMIN_ORIGIN when it is an origin', () => {
		process.env['ADMIN_ORIGIN'] = 'https://admin.shop.test';
		expect(previewAdminOrigin()).toBe('https://admin.shop.test');
	});

	it('frames nothing in a deployment without a valid one, and the local admin locally', () => {
		expect(previewAdminOrigin()).toBe(LOCAL_ADMIN_ORIGIN);
		process.env['DEPLOY_ENV'] = 'production';
		expect(previewAdminOrigin()).toBeNull();
		for (const value of ["https://admin.shop.test 'unsafe-inline'", 'https://admin.shop.test/path', '*', '']) {
			process.env['ADMIN_ORIGIN'] = value;
			expect(previewAdminOrigin()).toBeNull();
		}
	});
});
