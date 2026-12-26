import { pastTheScreen } from './phone-width';
import { expect, test } from './support';

/**
 * The shop on a phone: no page draws anything past the screen's edge, where a shopper could not reach it. The admin's
 * pages have the same check in `phone-width.admin.spec.ts`.
 */

test.use({ viewport: { width: 390, height: 844 } });

const PAGES = [
	'/en/',
	'/bn/',
	'/en/collections',
	'/en/collections/sarees',
	'/bn/collections/sarees',
	'/en/product/katan-banarasi-saree',
	'/bn/product/katan-banarasi-saree',
	'/en/search?search=silk',
	'/en/cart',
	'/en/wishlist',
	'/en/compare',
	'/en/blogs',
	'/en/videos',
	'/en/gift-cards',
	'/en/offers',
	'/en/faq',
	'/en/contact-us',
	'/en/about-us',
	'/en/shipping-policy',
	'/en/privacy-policy',
	'/en/auth/login',
	'/en/auth/register',
];

test.describe('Every main shop page keeps to a phone’s screen', () => {
	for (const path of PAGES) {
		test(`${path} @phone-only`, async ({ page }) => {
			const answer = await page.goto(path, { waitUntil: 'networkidle' });
			expect(answer?.status()).toBe(200);
			await expect(page.locator('.common-skeleton')).toHaveCount(0);
			expect(await pastTheScreen(page)).toEqual([]);
			expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
		});
	}
});
