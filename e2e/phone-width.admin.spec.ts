import { expect, test, type Page } from '@playwright/test';

import { menu } from '../apps/admin/src/app/shared/data/menu';

import { pastTheScreen } from './phone-width';
import { ADMIN, API_URL } from './support';
import { wordKeysOn } from './word-keys';

/**
 * The admin on a phone: no page draws anything past the screen's edge, where nobody could reach it. Every page of the
 * admin's own menu is opened, so a page added later is covered by being in the menu; then the top bar with every kind
 * of location pill, and the lists' filter rows with very long names in them.
 */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');
test.use({ viewport: { width: 390, height: 844 }, contextOptions: { reducedMotion: 'reduce' } });

type MenuItem = (typeof menu)[number];
const pathsOf = (items: readonly MenuItem[]): string[] =>
	items.flatMap((item) => [...(item.path ? [item.path] : []), ...pathsOf(item.children ?? [])]);

/** The menu's pages, and one of each kind that is opened from a list or from the account menu. */
const PAGES = [
	...new Set([
		...pathsOf(menu),
		'/account',
		'/payroll/attendance?view=calendar',
		'/payroll/attendance/leave',
		'/product/edit/prd_1001',
		'/category/edit/cat_sarees',
		'/setting/image-profiles/create',
		'/page/edit/privacy-policy',
	]),
];

/** Opens a page and waits for what it shows: its reads answered and its lists' loaders gone. */
async function openPage(page: Page, path: string): Promise<void> {
	await page.goto(`${ADMIN}${path}`, { waitUntil: 'networkidle' });
	await expect(page.locator('.table-loader')).toHaveCount(0);
	// The page itself, and not the sign-in screen or an empty frame, which would fit any screen.
	expect(new URL(page.url()).pathname.startsWith(new URL(path, ADMIN).pathname)).toBe(true);
	await expect(page.locator('.page-body')).toContainText(/\p{L}/u);
}

test.describe('Every admin page keeps to a phone’s screen', () => {
	for (const path of PAGES) {
		test(path, async ({ page }) => {
			await openPage(page, path);
			expect(await pastTheScreen(page)).toEqual([]);
			expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
			// Its words are there too: none is left as its key.
			expect(await wordKeysOn(page)).toEqual([]);
		});
	}
});

test.describe('The top bar on a phone', () => {
	const place = (id: string, name: string, shortCode: string) => ({ id, name, shortCode });
	// Six letters are the longest short code the form takes, and W its widest letter.
	const longest = place('loc_longest', 'Warehouse on Barrackpore Trunk Road', 'WWWWWW');
	const other = place('loc_other', 'Gariahat', 'GARIA');
	const chip = { allLocations: false, choices: [longest, other], elsewhere: [], lookOnly: [], homeLocationId: null };
	const pills = {
		'a pill that switches': { ...chip, current: longest, maySwitch: true, maySeeAll: true },
		'every location': { ...chip, current: null, allLocations: true, maySwitch: true, maySeeAll: true },
		'a pill that only looks': {
			...chip,
			current: longest,
			choices: [other],
			lookOnly: [longest],
			maySwitch: true,
			maySeeAll: false,
		},
		'a fixed pill': { ...chip, current: longest, choices: [longest], maySwitch: false, maySeeAll: false },
	};

	const looks = ['en', 'bn'].flatMap((language) => ['light', 'dark'].map((theme) => ({ language, theme })));

	for (const [kind, answer] of Object.entries(pills)) {
		for (const { language, theme } of looks) {
			test(`${kind} leaves every icon and the profile menu on the screen (${language}, ${theme})`, async ({
				page,
			}) => {
				// The pill draws the server's answer for the person signed in: here, each answer it can give.
				await page.route(`${API_URL}/admin/me/location`, async (route) => {
					const response = await route.fetch();
					await route.fulfill({ response, json: { ...(await response.json()), ...answer } });
				});
				await page.addInitScript(
					([code, mode]) => {
						localStorage.setItem('language', JSON.stringify({ code }));
						localStorage.setItem('st_admin_theme', String(mode));
					},
					[language, theme],
				);
				await page.goto(`${ADMIN}/tag`, { waitUntil: 'networkidle' });
				await expect(page.locator('html')).toHaveAttribute('lang', language);
				await expect(page.locator('body')).toHaveClass(theme === 'dark' ? /dark-only/ : /^(?!.*dark-only)/);
				for (const width of [360, 375, 390]) {
					const at = `${width} wide`;
					await page.setViewportSize({ width, height: 844 });
					const pill = page.locator('#location_chip_compact');
					await expect(pill, at).toBeVisible();
					expect(await pastTheScreen(page), at).toEqual([]);

					// Nothing gives way by lying over its neighbour: each piece ends where the next begins.
					const pieces = await page.locator('.toggle-sidebar a, .nav-menus > li').evaluateAll((all) =>
						all
							.map((one) => one.getBoundingClientRect())
							.filter((box) => box.width > 0)
							.map((box) => [Math.round(box.left), Math.round(box.right)]),
					);
					for (const [index, [left]] of pieces.slice(1).entries())
						expect(left, `${at}: piece ${index + 2} of the top bar`).toBeGreaterThanOrEqual(
							pieces[index]?.[1] ?? 0,
						);

					// A code cut short is still named in full by the pill's title.
					if (answer.current)
						await expect(page.locator('app-location-chip button[title]:visible').first()).toHaveAttribute(
							'title',
							new RegExp(answer.current.name),
						);

					const profile = page.locator('app-profile .profile-media');
					await profile.click();
					await expect(page.locator('app-profile .profile-dropdown')).toBeVisible();
					expect(await pastTheScreen(page), `${at}, with the profile menu open`).toEqual([]);
					await profile.click();
				}
			});
		}
	}

	test('an uploaded seal keeps its place and its size beside the longest pill', async ({ page }) => {
		const seal = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="40"/></svg>')}`;
		await page.route(`${API_URL}/admin/me/location`, async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, json: { ...(await response.json()), ...pills['a fixed pill'] } });
		});
		await page.route(/\/brand(\?|$)/, async (route) => {
			const response = await route.fetch();
			const brand = await response.json();
			await route.fulfill({
				response,
				json: { ...brand, admin: { ...brand.admin, seal: { url: seal, srcset: '' } } },
			});
		});
		await page.goto(`${ADMIN}/tag`, { waitUntil: 'networkidle' });
		for (const width of [360, 375, 390]) {
			await page.setViewportSize({ width, height: 844 });
			await expect(page.locator('#location_chip_compact')).toBeVisible();
			const box = await page.locator('.toggle-sidebar img').boundingBox();
			expect([box?.width, box?.height], `the seal at ${width}`).toEqual([40, 40]);
			expect(await pastTheScreen(page), `${width} wide`).toEqual([]);
		}
	});
});

for (const path of ['/stock', '/stock/held', '/admin-user', '/cash/petty', '/cash/sheets', '/order'])
	test(`the filters of ${path} keep to their card on a phone, however long the names in them are`, async ({
		page,
	}) => {
		const long = ' on Barrackpore Trunk Road beside the old jute mill, second floor';
		// Every name the server answers with is made long, so each dropdown has a long choice to give way to.
		await page.route(`${API_URL}/admin/**`, async (route) => {
			const response = await route.fetch();
			if (!response.headers()['content-type']?.includes('json')) return route.fulfill({ response });
			const body = (await response.text()).replace(/("(?:name|label)":"[^"\\]+)"/g, `$1${long}"`);
			return route.fulfill({ response, body });
		});
		await openPage(page, path);
		const card = page.locator('.card-body', { has: page.locator('select, select2') }).first();
		await expect(card).toBeVisible();
		const past = await card.evaluate((box) => {
			const edge = box.getBoundingClientRect().right + 1;
			return [...box.querySelectorAll('select, select2')]
				.filter((one) => one.getBoundingClientRect().right > edge)
				.map((one) => one.id || one.className);
		});
		// The page may still be asking; an answer that comes as the page closes is nobody's fault.
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		expect(past, 'filters past their card').toEqual([]);
	});
