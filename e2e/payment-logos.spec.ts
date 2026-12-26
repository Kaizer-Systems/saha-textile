import type { Page } from '@playwright/test';

import { API_URL, expect, test } from './support';

/**
 * The payment brands' logos at the bottom of every page, and nowhere else (docs/storefront/sharing-and-brand.md). The logos load only when they come near the screen, and one whose file is
 * missing is taken out; so a logo that has not begun to load must never be taken for a missing one. The pictures are
 * answered here, so the case needs no bucket, and which logos there are is asked of the API.
 */
interface Logo {
	name: string;
	srcset: string;
}

const LOGOS = 'footer app-payment-logos';
/** As wide as a real file at triple density, so a sharp phone screen still counts it as a picture with a width. */
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="108"></svg>';

const names = (logos: Logo[]) => logos.map((logo) => logo.name);
const files = (logo: Logo) => logo.srcset.split(', ').map((entry) => entry.split(' ')[0] as string);

async function logosOf(page: Page): Promise<Logo[]> {
	const brand = (await (await page.request.get(`${API_URL}/storefront/brand`)).json()) as { paymentLogos: Logo[] };
	expect(brand.paymentLogos.length).toBeGreaterThan(1);
	return brand.paymentLogos;
}

/** Answers every logo's file, except those of `gone`, and keeps what the page asked for. */
async function answerFiles(page: Page, gone?: Logo): Promise<string[]> {
	const asked: string[] = [];
	await page.route(/\/brand\/payment-logos\//, (route) => {
		const url = route.request().url();
		asked.push(url);
		return gone && files(gone).includes(url)
			? route.fulfill({ status: 403, body: '' })
			: route.fulfill({ contentType: 'image/svg+xml', body: PICTURE });
	});
	return asked;
}

/** The app has taken over the server's page, so it has looked for logos that failed before it started. */
async function started(page: Page): Promise<void> {
	await page.waitForLoadState('networkidle');
	await expect(page.locator(LOGOS)).not.toHaveAttribute('ngh', /.*/);
}

/**
 * Draws the page with its footer far below the screen. How long Home is depends on what the Page Builder's tests show on it
 * at that moment, and on a short one the logos are near the screen from the start.
 */
async function footerFarDown(page: Page): Promise<void> {
	await page.route(
		(url) => url.pathname === '/en/',
		async (route) => {
			const answer = await route.fetch();
			const html = await answer.text();
			await route.fulfill({
				response: answer,
				body: html.replace('</head>', '<style>footer { margin-top: 9000px !important; }</style></head>'),
			});
		},
	);
}

/** Goes to the footer and says which logos stand there with their picture loaded; a broken or waiting one spoils it. */
async function expectLogos(page: Page, expected: string[]): Promise<void> {
	await page.locator(LOGOS).scrollIntoViewIfNeeded();
	await expect
		.poll(() =>
			page
				.locator(`${LOGOS} img`)
				.evaluateAll((list) =>
					(list as HTMLImageElement[]).map((img) => (img.naturalWidth ? img.alt : `${img.alt} not loaded`)),
				),
		)
		.toEqual(expected);
}

test.describe('payment logos', () => {
	// The service worker's own requests pass by `page.route`.
	test.use({ serviceWorkers: 'block' });

	test('all stand in the footer of a long page, though none had begun to load when the app started', async ({
		page,
	}) => {
		const logos = await logosOf(page);
		const asked = await answerFiles(page);
		await footerFarDown(page);
		await page.goto('/en/');
		await started(page);
		expect(asked).toEqual([]);
		await expectLogos(page, names(logos));
	});

	test('a product page has them in its footer only, not under the delivery details', async ({ page }) => {
		const logos = await logosOf(page);
		await answerFiles(page);
		await page.goto('/en/product/kurti-palazzo-set');
		await started(page);
		await expectLogos(page, names(logos));
		await expect(page.locator('app-product-delivery-information')).toBeAttached();
		await expect(page.locator('app-payment-logos')).toHaveCount(1);
		await expect(page.locator('app-payment-option h4')).toHaveCount(0);
	});

	test('one whose file is missing is left out, also after a fresh load', async ({ page }) => {
		const [gone, ...rest] = await logosOf(page);
		await answerFiles(page, gone);
		await page.goto('/en/product/kurti-palazzo-set');
		for (const load of ['first', 'fresh']) {
			if (load === 'fresh') await page.reload();
			await started(page);
			await expectLogos(page, names(rest));
		}
	});

	test('are the same for every shopper: in rupees, in another currency, and on the page the server draws', async ({
		page,
	}) => {
		const logos = await logosOf(page);
		await answerFiles(page);
		const drawn = await (await page.request.get('/en/product/kurti-palazzo-set')).text();
		const footer = drawn.slice(drawn.lastIndexOf('<app-payment-logos'));
		expect(logos.filter((logo) => !footer.includes(`alt="${logo.name}"`))).toEqual([]);
		await page.goto('/en/product/kurti-palazzo-set');
		await started(page);
		await expectLogos(page, names(logos));
		await page.evaluate(() => localStorage.setItem('selectedCurrency', JSON.stringify({ code: 'USD' })));
		await page.reload();
		await started(page);
		await expectLogos(page, names(logos));
	});
});
