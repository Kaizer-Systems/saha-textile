import { expect, test } from './support';

/**
 * The product page's first screen, buy bar and set page (docs/storefront/product-page.md), on the stack's own
 * products: `kurti-palazzo-set` has options, `wedding-saree-complete-set` is a set.
 */
test.describe('the buy bar', () => {
	test('shows only while the page’s own buttons are out of view, with the chosen options as chips that open their list', async ({
		page,
		problems,
	}) => {
		// One set of buttons at a time, on laptops and phones alike (bundle builder brief HX-1, approved 2026-11-22).
		await page.goto('/en/product/kurti-palazzo-set');
		const buttons = page.locator('app-buy-box .st-cta-row').first();
		await buttons.scrollIntoViewIfNeeded();
		await page.evaluate(() => window.scrollBy(0, -80));
		await expect(page.locator('body')).not.toHaveClass(/stickyCart/);
		await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
		await expect(page.locator('body')).toHaveClass(/stickyCart/);
		const bar = page.locator('app-buy-bar .st-bar');
		await expect(bar).toBeVisible();
		const chip = bar.locator('.st-bar-chip').first();
		await expect(chip).toBeVisible();
		await chip.click();
		await expect(page.locator('.st-bar-list .st-bar-choice').first()).toBeVisible();
		expect(problems.errors).toEqual([]);
	});

	test('waits while the cookie box asks, and shows as soon as it is answered', async ({ page, problems }) => {
		// A first visit: the cookie box sits where the bar would, so the bar waits for the answer (buy bar brief 1A,
		// owner 2 Dec 2026), and then follows its usual rule without needing a scroll.
		await page.context().clearCookies();
		await page.goto('/en/product/kurti-palazzo-set');
		const answer = page.locator('#cookie_necessary_btn');
		await expect(answer).toBeVisible();
		await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
		await page.waitForTimeout(300);
		await expect(page.locator('body')).not.toHaveClass(/stickyCart/);
		await answer.click();
		await expect(answer).toBeHidden();
		await expect(page.locator('body')).toHaveClass(/stickyCart/);
		await expect(page.locator('app-buy-bar .st-bar')).toBeVisible();
		expect(problems.errors).toEqual([]);
	});
});

test.describe('a set page', () => {
	// Phones have no right column.
	test('shows the set summary in the right column on a laptop', { tag: '@desktop-only' }, async ({ page }) => {
		await page.goto('/en/product/wedding-saree-complete-set');
		const summary = page.locator('app-set-summary');
		await expect(summary).toBeVisible();
		await expect(summary).toContainText('Set summary');
		await expect(summary).toContainText('Bought separately');
		await expect(summary).toContainText('Set price');
		await expect(page.locator('app-trending-products')).toHaveCount(0);
		await expect(page.locator('app-buy-box .st-piece-rows .st-piece').first()).toBeVisible();
	});

	// The bar’s Configure set is the phone’s way in.
	test(
		'configures the set in a sheet whose footer shows the set price, and keeps the choices on close',
		{ tag: '@phone-only' },
		async ({ page }) => {
			await page.goto('/en/product/wedding-saree-complete-set');
			await page.locator('#bar-configure-set').click();
			const footer = page.locator('.modal .st-sheet-footer');
			await expect(footer).toContainText('Set price');
			// Sets are buyable (bundle builder brief, approved 2026-11-22): the demo set's pieces are fixed, so it can go in now.
			await expect(footer.locator('button', { hasText: /add set to cart/i })).toBeEnabled();
			await expect(page.locator('.modal')).not.toContainText('This set cannot be bought yet.');
			await page.keyboard.press('Escape');
			await expect(page.locator('.modal')).toHaveCount(0);
			await expect(page.locator('app-buy-bar .st-bar-set')).toBeVisible();
		},
	);
});

test.describe('You May Also Like', () => {
	// Fewer than six picked in the admin are topped up to six, and six is how many a computer shows side by side, so the
	// row fits there and scrolls on a phone. The server draws it without knowing the width (server-slides.directive.ts).
	test('is one row of the server’s own cards, before and after it wakes', async ({ page, problems, isMobile }) => {
		if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
		const shown = isMobile ? 2 : 6;
		await page.goto('/en/product/bridal-ikkat-saree');
		const row = page.locator('app-you-may-also-like .owl-carousel');
		/** The slides in view: whose card each holds, on how many lines, and how many are the ones the server drew. */
		const inView = (mark: boolean) =>
			row.evaluate((carousel, marking) => {
				const box = carousel.getBoundingClientRect();
				const slides = [...carousel.querySelectorAll<HTMLElement & { fromServer?: string }>('.owl-item')]
					.map((slide) => ({ slide, at: slide.getBoundingClientRect() }))
					.filter(({ at }) => at.width > 1 && at.right > box.left + 1 && at.left < box.right - 1);
				const cards = slides.map(({ slide }) => slide.querySelector('a')?.getAttribute('href') ?? '');
				if (marking) slides.forEach(({ slide }, index) => (slide.fromServer = cards[index]));
				return {
					cards,
					lines: new Set(slides.map(({ at }) => Math.round(at.top))).size,
					kept: slides.filter(({ slide }, index) => slide.fromServer === cards[index]).length,
					height: Math.round(box.height),
				};
			}, mark);

		// Asleep below the first screen: the server's slides, laid out by the row's first-paint rules.
		const asleep = await inView(true);
		expect(asleep.lines).toBe(1);
		expect(new Set(asleep.cards).size).toBe(shown);
		expect(asleep.cards).toHaveLength(shown);

		await row.scrollIntoViewIfNeeded();
		await expect(row.locator('.owl-stage')).toHaveAttribute('style', /width: \d+(\.\d+)?px/);
		// The same cards, each still in the slide the server drew it in, and nothing below the row has moved.
		await expect.poll(() => inView(false)).toEqual({ ...asleep, kept: shown });
		expect(problems.errors).toEqual([]);
	});
});
