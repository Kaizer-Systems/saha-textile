import { readsHome } from './home-lock';
import { buyBoxReady, expect, test } from './support';

/**
 * The header after its code split (search, cart and account load their code when needed; search itself is covered by
 * search.spec.ts) and the বাংলা text font (preloaded on বাংলা pages so nothing moves when it arrives), 17 Nov.
 */
test.describe('the header and the page fonts', () => {
	// The বাংলা page is Home, measured as a fresh test database has it.
	readsHome();

	test('the cart count follows the cart without touching the header', async ({ page }) => {
		await page.goto('/en/product/katan-banarasi-saree');
		// A click before Angular has taken over the buy box was lost under a full parallel run.
		const add = (await buyBoxReady(page)).locator('button', { hasText: /add to cart/i }).first();
		// Wait for the cart's own answer, as checkout.spec.ts does, so a refusal says why (CI, 24 Nov).
		const [saved] = await Promise.all([
			page.waitForResponse((response) => response.url().includes('/cart/current/lines')),
			add.click(),
		]);
		expect(saved.status(), `the cart answered ${saved.status()}: ${await saved.text()}`).toBe(201);
		await expect(page.locator('app-header-cart .badge').first()).toContainText('1');
	});

	// The bar at the top is fixed to the screen once the page has scrolled 150 px. It used to leave the page then, so all
	// that stood under the header jumped up by its height, under the finger of a shopper filling in a form (CI, 24 Dec).
	test('nothing under the header moves as its bar is fixed to the screen, and as it is let go', async ({ page }) => {
		await page.goto('/en/auth/register');
		await expect(page.locator('app-minimal-header')).not.toHaveAttribute('ngh', /.*/);
		const under = page.locator('.breadcrumb-section');
		const place = () => under.evaluate((element) => element.getBoundingClientRect().top + window.scrollY);
		const scrollTo = (top: number) => page.evaluate((to) => window.scrollTo({ top: to, behavior: 'instant' }), top);
		const before = await place();
		await scrollTo(400);
		await expect(page.locator('header.active')).toHaveCount(1);
		expect(await place()).toBeCloseTo(before, 0);
		await scrollTo(0);
		await expect(page.locator('header.active')).toHaveCount(0);
		expect(await place()).toBeCloseTo(before, 0);
	});

	const bengali = '/assets/fonts/text/noto-sans-bengali-normal-400-600-bengali.woff2';

	test('বাংলা pages preload their Bengali text font; English pages do not', async ({ page }) => {
		const bn = await (await page.request.get('/bn/')).text();
		const en = await (await page.request.get('/en/')).text();
		expect(bn).toMatch(new RegExp(`<link rel="preload" href="${bengali}" as="font"`));
		expect(en).not.toContain(`href="${bengali}" as="font"`);
	});

	// Measured with the বাংলা font in hand when the page is first drawn. When the font is still on its way then, the
	// first drawing uses the device's font, and the shop's later stylesheet, which declares the face again, swaps the
	// font in and the words move (CI, 24 Nov); the owner accepted that, as বাংলা is kept to keep the shop multi-language
	// rather than for heavy use ("relax this test so that it passes", 24 Nov). The browser holds the first drawing for
	// a preloaded font only for a moment, and on a busy machine even the cached file took longer (57 ms on CI, 24 Dec:
	// the words moved). So the page measured here is held until its font is in: its head gets one more stylesheet, a
	// stand-in that answers when the font has arrived, and a page is not drawn before the stylesheets in its head.
	test('nothing moves on a বাংলা page while it loads, with its font in hand at the first drawing', async ({
		page,
	}) => {
		await page.addInitScript(() => {
			const record = window as unknown as { shift: number; moved: string[] };
			record.shift = 0;
			record.moved = [];
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries() as Array<
					PerformanceEntry & {
						value: number;
						hadRecentInput: boolean;
						sources?: Array<{
							node?: Node | null;
							previousRect: DOMRectReadOnly;
							currentRect: DOMRectReadOnly;
						}>;
					}
				>) {
					if (entry.hadRecentInput) continue;
					record.shift += entry.value;
					// Which elements moved, and from where to where: CI keeps no screenshots.
					for (const source of entry.sources ?? []) {
						const node = source.node as Element | null | undefined;
						const name = node
							? `${node.nodeName.toLowerCase()}.${String(node.className ?? '')
									.trim()
									.replace(/\s+/g, '.')}`
							: '?';
						const rect = (r: DOMRectReadOnly) =>
							`${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}×${Math.round(r.height)}`;
						record.moved.push(
							`@${Math.round(entry.startTime)}ms ${entry.value.toFixed(4)} ${name} ${rect(source.previousRect)} → ${rect(source.currentRect)}`,
						);
					}
				}
			}).observe({ type: 'layout-shift', buffered: true });
		});
		const fontIn = page.waitForEvent('requestfinished', (request) => request.url().endsWith(bengali));
		await page.route('**/e2e-font-in-hand.css', async (route) => {
			await fontIn;
			await route.fulfill({ contentType: 'text/css', body: '' });
		});
		await page.route(
			(url) => url.pathname === '/bn/',
			async (route) => {
				const response = await route.fetch();
				const html = await response.text();
				expect(html).toContain('</head>');
				await route.fulfill({
					response,
					body: html.replace('</head>', '<link rel="stylesheet" href="/e2e-font-in-hand.css"></head>'),
				});
			},
		);
		await page.goto('/bn/');
		await page.waitForLoadState('networkidle');
		await page.waitForTimeout(1500);
		const { shift, moved, timing } = await page.evaluate(() => {
			const record = window as unknown as { shift: number; moved: string[] };
			// When the বাংলা file arrived against the first paint, and how its faces ended: CI keeps no screenshots.
			const ms = (value: number | undefined) => (value === undefined ? '?' : `${Math.round(value)}ms`);
			const paints = performance.getEntriesByType('paint').map((entry) => `${entry.name} ${ms(entry.startTime)}`);
			const font = performance
				.getEntriesByType('resource')
				.filter((entry) => entry.name.includes('noto-sans-bengali'))
				.map((entry) => {
					const resource = entry as PerformanceResourceTiming;
					return `${resource.name.split('/').pop()} ${ms(resource.startTime)}–${ms(resource.responseEnd)}`;
				});
			const faces = [...document.fonts]
				.filter((face) => face.family.includes('Bengali'))
				.map((face) => `${face.weight}/${face.display}/${face.status}`);
			return {
				shift: record.shift,
				moved: record.moved,
				timing: `${paints.join(', ')} | font ${font.join(', ') || 'not fetched'} | faces ${faces.join(' ')}`,
			};
		});
		expect(shift, `moved: ${moved.join(' ; ') || 'nothing'} || ${timing}`).toBeLessThan(0.001);
	});
});
