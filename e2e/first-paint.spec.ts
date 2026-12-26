import type { Page } from '@playwright/test';

import { API, expect, signedIn, test } from './support';

/**
 * What a page shows before the browser takes it over is laid out as it will stay: a row of slides is one row, the
 * products' placeholders are as tall as the products, and a page for signed-in shoppers never shows Log In to one.
 */

/** The width a slider's row has once the browser has started it. */
const AWAKE = /width: \d+(\.\d+)?px/;

/** A shopper no other spec signs in as. */
const SHOPPER = 'manish.sharma.025@example.com';

/**
 * Each slider on the page: on how many lines its slides in view stand, how tall it is, and where they are. The theme's
 * headings and paragraphs ease into their size over 0.3 seconds, so it is read once they have it.
 */
const sliders = (page: Page) =>
	page.locator('app-about-us .owl-carousel').evaluateAll(async (carousels) => {
		const easing = document.getAnimations().filter((animation) => animation instanceof CSSTransition);
		await Promise.allSettled(easing.map((animation) => animation.finished));
		return carousels.map((carousel) => {
			const box = carousel.getBoundingClientRect();
			const slides = [...carousel.querySelectorAll('.owl-item')]
				.map((slide) => slide.getBoundingClientRect())
				.filter((at) => at.width > 1 && at.right > box.left + 1 && at.left < box.right - 1);
			return {
				lines: new Set(slides.map((at) => Math.round(at.top))).size,
				height: Math.round(box.height),
				slides: slides.map((at) => Math.round(at.left - box.left)),
			};
		});
	});

test('About us draws each slider as the one row it will be', async ({ page, browser, problems }) => {
	// The page as the server sent it: no script runs.
	const asleep = await browser.newContext({
		javaScriptEnabled: false,
		ignoreHTTPSErrors: true,
		viewport: page.viewportSize(),
	});
	const drawn = await asleep.newPage();
	await drawn.goto('/en/about-us');
	const before = await sliders(drawn);
	await asleep.close();
	expect(before).toHaveLength(4);
	expect(before.map((row) => row.lines)).toEqual([1, 1, 1, 1]);

	await page.goto('/en/about-us');
	await expect(page.locator('app-about-us .owl-stage').last()).toHaveAttribute('style', AWAKE);
	// Awake, each has the same slides in the same places, to the pixel or one beside it.
	const awake = await sliders(page);
	for (const [index, row] of before.entries()) {
		expect(Math.abs(row.height - awake[index]!.height)).toBeLessThanOrEqual(2);
		expect(row.slides).toHaveLength(awake[index]!.slides.length);
		for (const [at, left] of row.slides.entries())
			expect(Math.abs(left - awake[index]!.slides[at]!)).toBeLessThanOrEqual(2);
	}
	expect(problems.errors).toEqual([]);
});

test('Home’s placeholders take the room the products will take', async ({ page, problems }) => {
	// Coming from another page the browser asks for the products itself; they are held back here.
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route(
		(url) => API.test(url.href) && /home/.test(url.pathname),
		async (route) => {
			await held;
			await route.continue();
		},
	);
	await page.goto('/en/about-us');
	await expect(page.locator('app-about-us .owl-stage').last()).toHaveAttribute('style', AWAKE);
	await page.locator('app-breadcrumb a').first().click();
	const row = page.locator('app-theme-product').first();
	await expect(row.locator('app-skeleton-product-box').first()).toBeVisible();
	const waiting = await row.evaluate((el) => {
		const boxes = [...el.querySelectorAll('app-skeleton-product-box')].map((box) => box.getBoundingClientRect());
		return {
			lines: new Set(boxes.map((box) => Math.round(box.top))).size,
			height: el.getBoundingClientRect().height,
		};
	});
	expect(waiting.lines).toBe(1);

	release();
	await expect(row.locator('app-product-box').first()).toBeVisible();
	await expect(row.locator('.owl-stage')).toHaveAttribute('style', AWAKE);
	const shown = await row.evaluate((el) => el.getBoundingClientRect().height);
	expect(Math.abs(shown - waiting.height)).toBeLessThanOrEqual(2);
	expect(problems.errors).toEqual([]);
});

test.describe('a page for signed-in shoppers', () => {
	/** Every time the sign-in form stands on the page, from its first paint on. */
	const watch = (page: Page) =>
		page.addInitScript(() => {
			const seen = window as unknown as { formSeen?: boolean };
			const look = () => {
				if (document.querySelector('app-login form')) seen.formSeen = true;
			};
			new MutationObserver(look).observe(document, { childList: true, subtree: true });
		});
	const formSeen = (page: Page) => page.evaluate(() => !!(window as unknown as { formSeen?: boolean }).formSeen);

	test('never shows Log In to one', { tag: '@desktop-only' }, async ({ page, problems }) => {
		await signedIn(page, SHOPPER);
		await watch(page);
		for (const [path, there] of [
			['/en/checkout', 'app-checkout'],
			['/en/account/dashboard', 'app-account'],
		] as const) {
			await page.goto(path);
			await expect(page.locator(there)).toBeVisible();
			await expect(page.locator('app-login')).toHaveCount(0);
			expect(await formSeen(page), path).toBe(false);
		}
		expect(problems.errors).toEqual([]);
	});

	test('shows the loader in the room the page keeps for it, at every width', async ({ page, browser }) => {
		const asleep = await browser.newContext({
			javaScriptEnabled: false,
			ignoreHTTPSErrors: true,
			viewport: page.viewportSize(),
		});
		const drawn = await asleep.newPage();
		await drawn.goto('/en/checkout');
		const kept = (await drawn.locator('app-login .custom-box-loader').boundingBox())!;
		const loader = (await drawn.locator('app-login app-loader h3').boundingBox())!;
		await asleep.close();
		expect(loader.y).toBeGreaterThan(kept.y);
		expect(loader.y + loader.height).toBeLessThanOrEqual(kept.y + kept.height);
	});

	test('shows a guest the loader, then the sign-in form alone', async ({ page, problems, request }) => {
		const html = await (await request.get('/en/checkout')).text();
		expect(html).toContain('custom-loader-wrapper');
		expect(html).not.toContain('log-in-box');
		await page.goto('/en/checkout');
		await expect(page.locator('app-login form')).toBeVisible();
		await expect(page.locator('app-login app-loader')).toHaveCount(0);
		// The sign-in page asked for by its own address is drawn whole, as it always was.
		expect(await (await request.get('/en/auth/login')).text()).toContain('log-in-box');
		expect(problems.errors).toEqual([]);
	});
});
