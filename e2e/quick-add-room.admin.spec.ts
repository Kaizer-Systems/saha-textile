import { expect, test } from '@playwright/test';

import { ADMIN } from './support';

/** The floating "+" stands clear of the page's last buttons once the page is scrolled to its end, at every size. */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');

const SIZES = [
	{ width: 1440, height: 900 },
	{ width: 820, height: 1180 },
	{ width: 390, height: 844 },
];

for (const path of ['/setting', '/purchase-orders/create', '/currency/create'])
	test(`the "+" leaves the last buttons of ${path} free`, async ({ page }) => {
		for (const size of SIZES) {
			await page.setViewportSize(size);
			await page.goto(`${ADMIN}${path}`);
			await page.waitForLoadState('networkidle');
			await expect(page.locator('#quick_add_toggle')).toBeVisible();
			const under = await page.evaluate(async () => {
				window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
				await new Promise((settled) => setTimeout(settled, 300));
				const plus = document.querySelector('#quick_add_toggle')!.getBoundingClientRect();
				return [...document.querySelectorAll('.page-body button, .page-body a.btn')]
					.filter((button) => {
						const at = button.getBoundingClientRect();
						return (
							at.width > 0 &&
							at.right > plus.left &&
							at.left < plus.right &&
							at.bottom > plus.top &&
							at.top < plus.bottom
						);
					})
					.map((button) => button.textContent?.trim());
			});
			expect(under, `${size.width} wide`).toEqual([]);
		}
	});
