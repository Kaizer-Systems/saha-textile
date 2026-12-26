import type { APIRequestContext, Page } from '@playwright/test';

import { readsHome } from './home-lock';
import { expect, needsShopBuild, test } from './support';

/**
 * Home's HTML once its critical CSS is inlined, or '' after three minutes; it answers as soon as Home is inlined. Right
 * after a start the shop warms its own pages (Home, categories, sarees): a visitor's page goes to the worker first but
 * may wait for the run already in progress. While the browser tests load the machine, one Home run took 28 s and the
 * next 44 s, and Home was inlined 85 s after the first visit (5 Dec 2026), so the old 30 s fell short in CI.
 */
async function inlinedHome(request: APIRequestContext, path: string): Promise<{ state: string; html: string }> {
	let state = '';
	for (let tries = 0; tries < 180; tries++) {
		const answer = await request.get(path);
		state = answer.headers()['x-st-critical'] ?? '';
		if (state === 'inlined') return { state, html: await answer.text() };
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	return { state, html: '' };
}

/**
 * Opens a page until the answer the browser itself got carries the critical CSS; that answer's state. Each shop copy
 * keeps its own answers: one copy works the CSS out, and another takes it from the shared store on a later visit of
 * its own. So one copy answering "inlined" says nothing about the copy the next visit reaches: with two copies CI's
 * `request` was answered inlined by one, and the page that followed was sent as drawn by the other (24 Dec 2026). The
 * same three minutes as `inlinedHome`, and it too goes on as soon as the page is inlined.
 */
async function openInlined(page: Page, path: string): Promise<string> {
	let state = '';
	for (let tries = 0; tries < 180; tries++) {
		const answer = await page.goto(path);
		state = answer?.headers()['x-st-critical'] ?? '';
		if (state === 'inlined') break;
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	return state;
}

/**
 * Critical CSS (speed baseline, option A): Home's first visit after a start is sent as drawn while the server works
 * out its critical CSS off the request path; later visits carry it inlined, and the full stylesheets no longer block
 * the first paint. The page must look the same either way.
 */
test.describe('critical CSS on Home', () => {
	// Home is loaded twice and compared, so nothing may change it in between.
	readsHome();

	test('is worked out once, then inlined, with the stylesheets loading without blocking', async ({
		page,
		request,
	}) => {
		await needsShopBuild(request, 'a development server works out no critical CSS');
		test.setTimeout(240_000);
		expect(await openInlined(page, '/en/')).toBe('inlined');
		await expect(page.locator('style[data-st-critical]')).toHaveCount(1);
		// The first paint draws with the faces whose file the page preloads (Public Sans' English letters, the shop's
		// icons) and the measured Public Sans fallback (a font on the device). No other face is declared early, so the
		// critical CSS never starts a font download of its own; those arrive with the full stylesheets.
		const critical = (await page.locator('style[data-st-critical]').textContent()) ?? '';
		expect(critical).toContain('/assets/fonts/text/public-sans-normal-100-900-latin.woff2');
		expect(critical).toMatch(/@font-face\s*\{[^}]*font-family:\s*["']?remixicon/);
		expect(critical).toMatch(/\/assets\/fonts\/remixicon\/remixicon-shop\.woff\?v=[0-9a-f]+/);
		expect(critical).not.toContain('remixicon.woff2');
		expect(critical).toMatch(
			/@font-face\s*\{[^}]*font-family:\s*["']?Public Sans Fallback["']?;[^}]*src:\s*local\(/,
		);
		expect(critical).not.toMatch(/noto-sans-bengali|italic-100-900|latin-ext\.woff2|\.\.\/fonts\//);
		// Each local stylesheet was sent as media="print" and switched to all once loaded: none is left unapplied.
		await page.waitForLoadState('load');
		const unapplied = await page.evaluate(
			() =>
				[...document.head.querySelectorAll('link[rel="stylesheet"]')].filter((link) => {
					const href = link.getAttribute('href') ?? '';
					return (
						href.startsWith('/') &&
						link.closest('noscript') === null &&
						link.getAttribute('media') === 'print'
					);
				}).length,
		);
		expect(unapplied).toBe(0);
		// Browsers without JavaScript still get the stylesheets (noscript holds them as markup while scripts run).
		expect(await page.evaluate(() => document.head.innerHTML)).toMatch(
			/<noscript><link rel="stylesheet"[^>]*href="\/assets\//,
		);
		// Once loaded, the full stylesheet applies: the page is styled as before (the header keeps its layout).
		await expect(page.locator('header')).toBeVisible();
		await expect(page.locator('h1')).toHaveCount(1);
	});

	test('in বাংলা too, the critical CSS starts no font download of its own', async ({ request }) => {
		await needsShopBuild(request, 'a development server works out no critical CSS');
		test.setTimeout(240_000);
		const { html } = await inlinedHome(request, '/bn/');
		const critical = /<style data-st-critical>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
		expect(critical).toContain('Public Sans Fallback');
		// বাংলা pages preload their Bengali text font (17 Nov), so the critical CSS keeps its face; every font file it
		// names is one the page already preloads, so it starts no download of its own.
		const preloaded = new Set(
			[...html.matchAll(/<link rel="preload" href="([^"]+)" as="font"/g)].map((match) => match[1]),
		);
		const named = [...critical.matchAll(/url\(['"]?(\/assets\/fonts\/text\/[^'")?]+)/g)].map((match) => match[1]);
		expect(named).toContain('/assets/fonts/text/noto-sans-bengali-normal-400-600-bengali.woff2');
		for (const file of named) expect(preloaded).toContain(file);
	});

	test("the measured fallback takes Public Sans' room, so text keeps its place while the font loads", async ({
		page,
	}) => {
		// Text boxes on Home's first screen: header words and section titles, in page order. The placeholders of a product
		// row take more room than its products, so which titles stand on the first screen is settled once those are in.
		const boxes = async () => {
			await expect(page.locator('app-skeleton-product-box')).toHaveCount(0);
			return page.evaluate(() =>
				[...document.querySelectorAll('header a, header span, header button, h2')]
					.filter((element) => {
						const box = element.getBoundingClientRect();
						const text = (element.textContent ?? '').trim();
						return (
							box.width > 0 && box.top < innerHeight && text.length > 2 && element.children.length === 0
						);
					})
					.map((element) => {
						const box = element.getBoundingClientRect();
						return {
							text: (element.textContent ?? '').trim().slice(0, 30),
							width: box.width,
							height: box.height,
						};
					}),
			);
		};
		let blocked = 0;
		await page.route('**/assets/fonts/text/public-sans-*', (route) => {
			blocked++;
			return route.abort();
		});
		await page.goto('/en/');
		await page.waitForLoadState('load');
		await page.evaluate(() => document.fonts.ready);
		const fallback = await boxes();
		expect(blocked).toBeGreaterThan(0);

		await page.unroute('**/assets/fonts/text/public-sans-*');
		await page.goto('/en/');
		await page.waitForLoadState('load');
		await page.evaluate(() => document.fonts.ready);
		const real = await boxes();

		expect(real.map((box) => box.text)).toEqual(fallback.map((box) => box.text));
		expect(real.length).toBeGreaterThan(3);
		const total = (list: { width: number }[]) => list.reduce((sum, box) => sum + box.width, 0);
		console.log(
			`fallback vs Public Sans: total width ${total(fallback).toFixed(1)} vs ${total(real).toFixed(1)}; ` +
				real
					.map((box, index) => `${box.text}: ${fallback[index]?.width.toFixed(1)}/${box.width.toFixed(1)}`)
					.join(', '),
		);
		// Same line boxes (ascent, descent and line gap match), and the words take about the same width in all.
		real.forEach((box, index) =>
			expect(Math.abs(box.height - (fallback[index]?.height ?? 0))).toBeLessThanOrEqual(1),
		);
		expect(Math.abs(total(fallback) / total(real) - 1)).toBeLessThan(0.03);
	});

	test("Home's icons come from the shop's small icon file, and every one draws", async ({ page }) => {
		const fonts: string[] = [];
		page.on('request', (request) => {
			if (request.url().includes('/assets/fonts/remixicon/')) fonts.push(new URL(request.url()).pathname);
		});
		await page.goto('/en/', { waitUntil: 'networkidle' });
		await page.evaluate(() => document.fonts.ready);
		expect(fonts).toContain('/assets/fonts/remixicon/remixicon-shop.woff');
		// The full font (every other icon) is never needed on Home.
		expect(fonts).not.toContain('/assets/fonts/remixicon/remixicon.woff2');
		const icons = await page.evaluate(() => {
			const shown = [...document.querySelectorAll('[class^="ri-"], [class*=" ri-"]')].filter(
				(element) => element.getBoundingClientRect().width > 0,
			);
			return shown.map((element) => {
				const before = getComputedStyle(element, '::before');
				return {
					content: before.content,
					family: before.fontFamily,
					width: element.getBoundingClientRect().width,
				};
			});
		});
		expect(icons.length).toBeGreaterThan(5);
		for (const icon of icons) {
			expect(icon.family).toContain('remixicon');
			expect(icon.content).not.toBe('none');
			expect(icon.width).toBeGreaterThan(0);
		}
	});

	test('leaves pages that take no part as they are', async ({ request }) => {
		const answer = await request.get('/en/collections');
		expect(answer.headers()['x-st-critical']).toBeUndefined();
	});
});
