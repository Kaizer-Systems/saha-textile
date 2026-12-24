import { expect, test } from '@playwright/test';

import { AdminApi } from './business-setup';
import { withDatabase } from './database';
import { SHOP } from './support';

/**
 * The Page Builder's preview link on the shop itself (step 6): a code opens the draft once, and only for the visitor
 * who opened it. A link that has ended is a plain 404, and the shop goes on: thrown from the server's middleware, that
 * 404 stopped the whole development server. The draft is a layout of this spec's own, never put live, so nothing here
 * touches Home.
 */
const LAYOUT = 'lay_e2e_preview';
const REVISION = 'rev_e2e_preview';
const HEADING = 'Seen in the preview only';

test.describe('The preview link', () => {
	test.beforeAll(async () => {
		const now = new Date();
		await withDatabase(async (db) => {
			await db.collection('pageLayouts').updateOne(
				{ _id: LAYOUT as never },
				{
					$set: {
						pageType: 'home',
						target: 'page',
						name: 'e2e preview',
						template: null,
						draftRevisionId: REVISION,
						lastLiveRevisionId: null,
						revisionCount: 1,
						reviewRequest: null,
						createdAt: now,
						updatedAt: now,
						updatedBy: null,
					},
				},
				{ upsert: true },
			);
			await db.collection('pageLayoutRevisions').updateOne(
				{ _id: REVISION as never },
				{
					$set: {
						layoutId: LAYOUT,
						number: 1,
						sections: [
							{
								schemaVersion: 1,
								hidden: false,
								screens: { phone: true, tablet: true, computer: true },
								languages: 'all',
								from: null,
								until: null,
								look: {
									spaceAbove: 'none',
									spaceBelow: 'm',
									width: 'page',
									align: 'start',
									background: 'none',
								},
								block: null,
								id: 'news',
								type: 'newsletter',
								title: { en: HEADING, bn: HEADING },
								subtitle: {},
							},
						],
						assetIds: [],
						createdAt: now,
						createdBy: null,
						wentLiveAt: null,
					},
				},
				{ upsert: true },
			);
		});
	});

	test.afterAll(() =>
		withDatabase(async (db) => {
			await db.collection('pageLayoutRevisions').deleteMany({ layoutId: LAYOUT });
			await db.collection('pageLayouts').deleteOne({ _id: LAYOUT as never });
		}),
	);

	test('a code opens the draft once; used again or made up it is a 404, and the shop goes on', async ({
		page,
		browser,
	}) => {
		const { code } = await new AdminApi(page.request).ok<{ code: string }>(
			'POST',
			`/admin/page-builder/layouts/${LAYOUT}/preview-code`,
			{},
		);
		const address = `${SHOP}/en/__preview/home`;

		// The person the code was made for: the draft, at an address that no longer holds the code.
		await page.goto(`${address}?code=${code}`);
		await expect(page).toHaveURL(address);
		await expect(page.getByText(HEADING)).toBeVisible();

		// Anyone else: with the used code, with one nobody made, and with none.
		const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
		try {
			const visitor = await other.newPage();
			for (const ended of [`${address}?code=${code}`, `${address}?code=${'x'.repeat(43)}`, address]) {
				const answer = await visitor.goto(ended);
				expect(answer?.status()).toBe(404);
				await expect(visitor.locator('body')).toContainText('No such preview');
				await expect(visitor.getByText(HEADING)).toHaveCount(0);
				const headers = answer?.headers() ?? {};
				expect(headers['x-robots-tag']).toBe('noindex, nofollow');
				expect(headers['cache-control']).toBe('no-store');
				expect(headers['content-security-policy']).toBe("script-src 'none'; frame-ancestors 'none';");
			}
			// The same server still draws a page, and the first person's draft.
			expect((await visitor.goto(`${SHOP}/en/`))?.status()).toBe(200);
			await expect(visitor.locator('app-header').first()).toBeVisible();
		} finally {
			await other.close();
		}
		await page.reload();
		await expect(page.getByText(HEADING)).toBeVisible();
	});
});
