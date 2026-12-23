import type { Page } from '@playwright/test';

import { cards, expect, test } from './support';

/**
 * The Brand Kit's loader over slow page changes (page-change brief rev 3, owner 2 Dec 2026). It is never in the page
 * the server sends, so crawlers, Google and page tests always read the full page; never on a first load; nothing for
 * a quick tap; and over the page from half a second when a tap waits longer, gone once the next page is there.
 */

const SHOPPER =
	'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const GOOGLEBOT =
	'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

interface Moment {
	at: number;
	what: 'tap' | 'added' | 'shown' | 'fading' | 'removed';
}

/** Records, from inside the page, each tap and when the cover comes, fades in, fades out and goes. */
async function watchCover(page: Page): Promise<() => Promise<Moment[]>> {
	await page.addInitScript(() => {
		const log: Moment[] = [];
		(window as unknown as { coverLog: Moment[] }).coverLog = log;
		const isCover = (node: Node): node is Element =>
			node instanceof Element && (node.getAttribute('class') ?? '').includes('loader-veil');
		const holds = (node: Node) =>
			isCover(node) || (node instanceof Element && !!node.querySelector('.loader-veil'));
		// Only a change of what shows counts: Angular may write the same class again without changing anything.
		const showing = new WeakMap<Element, boolean>();
		new MutationObserver((records) => {
			const at = performance.now();
			for (const record of records) {
				if (record.type === 'attributes' && isCover(record.target)) {
					const now = record.target.classList.contains('show');
					if (now !== (showing.get(record.target) ?? false)) log.push({ at, what: now ? 'shown' : 'fading' });
					showing.set(record.target, now);
				}
				record.addedNodes.forEach((node) => holds(node) && log.push({ at, what: 'added' }));
				record.removedNodes.forEach((node) => holds(node) && log.push({ at, what: 'removed' }));
			}
		}).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
		addEventListener('pointerdown', () => log.push({ at: performance.now(), what: 'tap' }), true);
	});
	return () => page.evaluate(() => (window as unknown as { coverLog: Moment[] }).coverLog);
}

/** The time of each moment after the last tap, rounded. */
const sinceTap = (log: Moment[]) => {
	const tap = log.filter((moment) => moment.what === 'tap').at(-1)?.at ?? 0;
	return log
		.filter((moment) => moment.at >= tap && moment.what !== 'tap')
		.map((moment) => ({ ...moment, at: Math.round(moment.at - tap) }));
};

test.describe('page-change cover', () => {
	test('is never in the page the server sends, for a shopper or for Google', async ({ request }) => {
		const pages = await Promise.all(
			[SHOPPER, GOOGLEBOT].map(async (agent) => {
				const answer = await request.get('/en/', { headers: { 'user-agent': agent } });
				expect(answer.status()).toBe(200);
				return answer.text();
			}),
		);
		for (const html of pages) {
			// The full page: the header and the page's own content, drawn by the server.
			expect(html).toContain('<header');
			expect(html).toMatch(/<h1[^>]*>/);
			expect(html).not.toMatch(/class="[^"]*loader-veil/);
			expect(html).not.toMatch(/<img[^>]*class="brand-loader"/);
		}
		// The same page for both: same title, same main heading.
		const title = (html: string) => /<title>([^<]*)<\/title>/.exec(html)?.[1];
		const heading = (html: string) => /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1];
		expect(title(pages[1] ?? '')).toBe(title(pages[0] ?? ''));
		expect(heading(pages[1] ?? '')).toBe(heading(pages[0] ?? ''));
	});

	test('shows nothing and downloads no loader file on a first load, even on a slow phone line', async ({
		page,
		problems,
	}) => {
		test.setTimeout(120_000);
		const cover = await watchCover(page);
		const files: string[] = [];
		page.on('request', (request) => {
			if (request.url().includes('/brand/loaders/')) files.push(request.url());
		});
		const line = await page.context().newCDPSession(page);
		await line.send('Network.enable');
		await line.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 150,
			downloadThroughput: 204_800,
			uploadThroughput: 96_000,
		});
		await page.goto('/en/', { waitUntil: 'load', timeout: 100_000 });
		await page.waitForTimeout(1500);
		expect(await cover()).toEqual([]);
		expect(files).toEqual([]);
		expect(problems.errors).toEqual([]);
	});

	test('shows nothing for a quick tap', async ({ page }) => {
		const cover = await watchCover(page);
		await page.goto('/en/collections/sarees');
		await expect(cards(page).first()).toBeVisible();
		await cards(page).first().locator('a[href*="/product/"]').first().click();
		await page.waitForURL(/\/product\//);
		await page.waitForTimeout(1000);
		expect(sinceTap(await cover())).toEqual([]);
	});

	test('covers a slow tap from half a second until the next page is there, once, then leaves', async ({ page }) => {
		test.setTimeout(90_000);
		const cover = await watchCover(page);
		await page.goto('/en/collections/sarees');
		await expect(cards(page).first()).toBeVisible();
		await page.waitForLoadState('networkidle');
		// Every request now waits 2 s: the saree's page code arrives late, as on a very slow line.
		const line = await page.context().newCDPSession(page);
		await line.send('Network.enable');
		await line.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 2000,
			downloadThroughput: 400_000,
			uploadThroughput: 100_000,
		});
		await cards(page).first().locator('a[href*="/product/"]').first().click();
		await expect(page.locator('.loader-wrapper.loader-veil')).toBeVisible({ timeout: 5000 });
		await page.waitForURL(/\/product\//, { timeout: 60_000 });
		await expect(page.locator('.loader-wrapper.loader-veil')).toHaveCount(0, { timeout: 5000 });

		const moments = sinceTap(await cover());
		const added = moments.filter((moment) => moment.what === 'added');
		const removed = moments.filter((moment) => moment.what === 'removed');
		// Once: no flicker between the cover coming and going.
		expect(added).toHaveLength(1);
		expect(removed).toHaveLength(1);
		// Not before half a second; well before the page.
		expect(added[0]?.at ?? 0).toBeGreaterThanOrEqual(480);
		expect(added[0]?.at ?? 0).toBeLessThan(1500);
		// It faded in, then out, and stayed at least 0.4 s.
		expect(moments.map((moment) => moment.what)).toEqual(['added', 'shown', 'fading', 'removed']);
		expect((removed[0]?.at ?? 0) - (added[0]?.at ?? 0)).toBeGreaterThanOrEqual(400);
	});
});
