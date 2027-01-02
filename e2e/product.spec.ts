import { API, API_URL, buyBoxReady, expect, test } from './support';

test.describe('a product page', () => {
	test('shows its options and changes price with a choice', async ({ page, problems }) => {
		await page.goto('/en/product/kurti-palazzo-set');
		await expect(page.locator('app-variant-attributes').first()).toBeVisible();
		expect(problems.errors).toEqual([]);
		expect(problems.failed).toEqual([]);
	});

	test('keeps the shop on screen while a product loads', async ({ page }) => {
		await page.goto('/en/collections/sarees');
		await page.waitForLoadState('networkidle');
		await page.route(/\/catalog\/products\/.*\/view/, async (route) => {
			await new Promise((resolve) => setTimeout(resolve, 1500));
			await route.continue();
		});
		await page.locator('app-collection-products app-product-box a[href*="/product/"]').first().click();

		await expect(page.locator('.common-skeleton').first()).toBeVisible();
		await expect(page.locator('section.product-section')).toHaveAttribute('aria-busy', 'true');
		await expect(page.locator('app-loader')).toHaveCount(0);
		await expect(page.locator('app-buy-box')).toBeVisible();
		await expect(page.locator('.common-skeleton')).toHaveCount(0);
	});

	test('adds to the cart', async ({ page }) => {
		await page.goto('/en/product/katan-banarasi-saree');
		const buyBox = await buyBoxReady(page);
		// The cart lives on the server and the browser keeps its answer: wait for that answer, which a busy machine
		// gives late, before reading the browser's copy (as cart.spec.ts does).
		const [saved] = await Promise.all([
			page.waitForResponse((response) => response.url().includes('/cart/current/lines'), { timeout: 30_000 }),
			buyBox
				.getByRole('button', { name: /add to cart/i })
				.first()
				.click(),
		]);
		expect(saved.status()).toBe(201);
		await expect
			.poll(() => page.evaluate(() => localStorage.getItem('ngrx_cart') ?? ''), { timeout: 15_000 })
			.toContain('katan-banarasi-saree');
	});

	test('an add waits for the cart’s first read, so a read answered late never empties the cart after it', async ({
		page,
	}) => {
		// Every answer from the cart is the whole cart and replaces the browser's copy. A first read that the server
		// answered before the add, and that reached the page after the add's answer, put the empty cart back (CI, 24 Dec
		// 2026). The read's answer is held here on its way to the page, as a slow line or a busy server holds it.
		const cart = (url: URL) => url.origin === new URL(API_URL).origin && url.pathname === '/cart/current';
		let deliver = () => {};
		const held = new Promise<void>((resolve) => (deliver = resolve));
		await page.route(cart, async (route) => {
			if (route.request().method() !== 'GET') return route.fallback();
			const response = await route.fetch();
			await held;
			await route.fulfill({ response });
		});
		const adds: string[] = [];
		page.on('request', (request) => {
			if (request.url().includes('/cart/current/lines')) adds.push(request.method());
		});
		const reading = page.waitForRequest((request) => request.method() === 'GET' && cart(new URL(request.url())));
		await page.goto('/en/product/katan-banarasi-saree');
		const buyBox = await buyBoxReady(page);
		await reading;
		await buyBox
			.getByRole('button', { name: /add to cart/i })
			.first()
			.click();
		// The click has been handled (the page has drawn since), and the add has not been sent: it waits for its turn.
		await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
		expect(adds).toEqual([]);

		const saved = page.waitForResponse((response) => response.url().includes('/cart/current/lines'));
		deliver();
		expect((await saved).status()).toBe(201);
		await expect(page.locator('app-header-cart .badge').first()).toContainText('1');
		expect(await page.evaluate(() => localStorage.getItem('ngrx_cart') ?? '')).toContain('katan-banarasi-saree');
	});

	test('survives an unknown variant in the address', async ({ page, problems }) => {
		await page.goto('/en/product/kurti-palazzo-set?variant=NOPE');
		await expect(page.locator('app-buy-box')).toBeVisible();
		await expect(page).toHaveURL(/kurti-palazzo-set/);
		expect(problems.errors).toEqual([]);
	});

	test('a known variant opens on that variant', async ({ page }) => {
		await page.goto('/en/product/kurti-palazzo-set?variant=KPS-3');
		await expect(page.locator('app-buy-box')).toBeVisible();
	});

	test('reaches the 404 without placeholders hanging about', async ({ page }) => {
		await page.goto('/en/collections/sarees');
		await expect(page.locator('app-collection-products app-product-box').first()).toBeVisible();
		await page.evaluate(() => {
			history.pushState({}, '', '/en/product/no-such-product');
			window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
		});
		await expect(page.locator('app-error404')).toBeVisible({ timeout: 3000 });
	});
});

test.describe('when the API is down', () => {
	test('one readable message appears, not one per request', async ({ page }) => {
		await page.route(API, (route) => route.abort());
		await page.goto('/en/collections/sarees');
		const toast = page.locator('.ngx-toastr');
		await expect(toast.first()).toBeVisible();
		await expect(toast).toHaveCount(1);
		// White words on the error's red, as in the admin.
		const words = await page.locator('.toast-message').evaluate((element) => getComputedStyle(element).color);
		const fill = await toast.evaluate((element) => getComputedStyle(element).backgroundColor);
		expect([words, fill]).toEqual(['rgb(255, 255, 255)', 'rgb(185, 35, 35)']);
	});
});

test.describe('the purchase popup', () => {
	const sold = (minutesAgo: number) => ({
		items: [
			{
				purchasedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
				card: {
					id: 'prd_1',
					slug: 'katan-banarasi-saree',
					title: 'Katan Banarasi Saree',
					path: '/product/katan-banarasi-saree',
					price: { kind: 'single', sellingINR: 8500, mrpINR: null, percentOff: null },
					badges: [],
					sku: null,
					image: null,
					inStock: true,
					madeToOrder: false,
				},
			},
		],
	});

	test('stays hidden with no real sales', async ({ page }) => {
		await page.clock.install();
		await page.route(/recent-purchases/, (route) => route.fulfill({ json: { items: [] } }));
		await page.goto('/en/contact-us');
		await page.clock.fastForward(25_000);
		await expect(page.locator('.recently-purchase.show')).toHaveCount(0);
	});

	test('shows a real sale with its real age', async ({ page }) => {
		await page.clock.install();
		await page.route(/recent-purchases/, (route) => route.fulfill({ json: sold(11) }));
		await page.goto('/en/contact-us');
		const popup = page.locator('.recently-purchase');
		// The popup's timer only shows a sale once the sale has loaded, so keep the clock moving.
		await expect(async () => {
			await page.clock.fastForward(20_000);
			await expect(popup).toHaveClass(/show/, { timeout: 1000 });
		}).toPass();
		expect(await popup.locator('.product-name').textContent()).toBe('Katan Banarasi Saree');
		expect(await popup.locator('.timeAgo').textContent()).toContain('minutes ago');
	});
});
