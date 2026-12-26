import { expect, test, type Locator, type Page } from '@playwright/test';

import { AdminApi, ensureShopTakesUpi } from './business-setup';
import { placeOrder } from './order-steps';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * Admin › Insights (Business Insights brief): the tabs, filter bar, cards, right-click menu, builder,
 * boards, pivot and Settings › Insights, in light and dark mode and on a phone. Figures depend on the
 * database, so each card is checked to draw a picture or say plainly why it cannot. The cases that work on a drawn
 * card sell one saree first.
 */

async function signIn(page: Page): Promise<void> {
	await page.goto(`${ADMIN}/insights/overview`);
	await page.waitForLoadState('networkidle');
	if (!page.url().includes('/auth/login')) return;
	const email = process.env['E2E_ADMIN_EMAIL'];
	const password = process.env['E2E_ADMIN_PASSWORD'];
	test.skip(!email || !password, 'needs the test administrator (E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD)');
	await page.locator('input[formcontrolname="identifier"]').fill(email as string);
	await page.locator('input[formcontrolname="password"]').fill(password as string);
	await page.locator('app-button button').first().click();
	await expect(page).toHaveURL(/\/dashboard/);
	await page.goto(`${ADMIN}/insights/overview`);
	await page.waitForLoadState('networkidle');
}

/** Every card on the page either draws (a canvas) or says why it does not; none fails to load. */
async function cardsSettle(page: Page): Promise<number> {
	await expect(page.locator('app-ins-card').first()).toBeVisible();
	await expect.poll(async () => page.locator('app-ins-card .ins-chart-loading').count(), { timeout: 20_000 }).toBe(0);
	await expect(page.getByText('These figures could not be loaded.')).toHaveCount(0);
	return page.locator('app-ins-card').count();
}

/**
 * The chart builder's Split by colour: a theme dropdown (select2), opened and chosen from like the other specs do. Its
 * own options only (ids `ins_split-option-…`): Second number's list, also holding "Nothing", stays in the page.
 */
async function splitBy(page: Page, label: string): Promise<void> {
	await page.locator('#ins_split .select2-selection').click();
	await page.locator('[id^="ins_split-option-"]', { hasText: new RegExp(`^\\s*${label}\\s*$`) }).click();
	await expect(page.locator('#ins_split .select2-selection')).toContainText(label);
}

test.describe('Business Insights', () => {
	test.beforeEach(async ({ page }) => {
		await signIn(page);
	});

	test('Overview: strip, six tiles, the filter bar held in the address, and its cards', async ({ page }) => {
		await expect(page.locator('#ins_filter_bar')).toBeVisible();
		await expect(page.locator('.ins-tile')).toHaveCount(6);
		await cardsSettle(page);
		await page.locator('#ins_preset_this_fy').click();
		await expect(page).toHaveURL(/preset=this_fy/);
		await expect(page.locator('#ins_preset_this_fy')).toHaveAttribute('aria-pressed', 'true');
		await page.locator('#ins_compare_previous').click();
		await expect(page).toHaveURL(/compare=previous/);
		// A copied address opens the same view.
		await page.reload();
		await expect(page.locator('#ins_preset_this_fy')).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('#ins_compare_previous')).toHaveAttribute('aria-pressed', 'true');
	});

	test('every tab and the Deep dive groups draw their cards', async ({ page }) => {
		for (const tab of ['sales', 'products', 'customers', 'money']) {
			await page.locator(`#ins_tab_${tab}`).click();
			await expect(page).toHaveURL(new RegExp(`/insights/${tab}`));
			expect(await cardsSettle(page)).toBeGreaterThan(0);
		}
		await page.locator('#ins_tab_deep').click();
		for (const group of ['A', 'B', 'C', 'D', 'E', 'F', 'G'])
			await expect(page.locator(`#ins_group_${group}`)).toBeVisible();
		expect(await cardsSettle(page)).toBe(33);
	});

	test('the chart builder recommends a chart and greys out the misleading ones', async ({ page }) => {
		await page.goto(`${ADMIN}/insights/builder`);
		await expect(page.locator('#ins_type_area')).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('#ins_type_donut')).toBeDisabled();
		await splitBy(page, 'Kind of saree');
		await expect(page.locator('#ins_type_stacked')).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('#ins_type_stacked .ins-star')).toBeVisible();
		await expect(page.locator('#ins_sentence')).toContainText('split by kind of saree');
		await page.locator('#ins_dim_kind').click();
		await splitBy(page, 'Nothing');
		await expect(page.locator('#ins_type_bar')).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('#ins_type_donut')).toBeEnabled();
	});

	test('a board is made, holds a chart, and is deleted', async ({ page }) => {
		await page.locator('#ins_tab_boards').click();
		await page.locator('#ins_board_new').click();
		await expect(page.locator('#ins_board_options')).toBeVisible();
		await page.locator('#ins_board_add').click();
		await page.locator('[id="ins_menu_widget:E5"]').click();
		await expect(page.locator('.ins-bw.cdk-drag')).toHaveCount(1);
		await page.locator('.ins-bw.cdk-drag button[id$="_xl"]').click();
		await expect(page.locator('.ins-bw.cdk-drag')).toHaveClass(/ins-bw-xl/);
		page.once('dialog', (dialog) => void dialog.accept());
		await page.locator('#ins_board_delete').click();
		await expect(page.locator('#ins_board_options')).toHaveCount(0);
	});

	test('Settings › Insights opens with its sections', async ({ page }) => {
		await page.goto(`${ADMIN}/setting/insights`);
		await expect(page.locator('#ins_settings_form')).toBeVisible();
		await expect(page.locator('#ins_role_colour')).toBeVisible();
		await expect(page.locator('#ins_kind_level')).toBeVisible();
	});

	test('a phone gets one row of filters and no sideways scroll', async ({ page }) => {
		await page.setViewportSize({ width: 375, height: 812 });
		await page.goto(`${ADMIN}/insights/overview`);
		await cardsSettle(page);
		await expect(page.locator('#ins_phone_dates')).toBeVisible();
		await expect(page.locator('#ins_preset_today')).toBeHidden();
		const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
		expect(sideways).toBe(false);
	});
});

test.describe('Business Insights, once something is sold', () => {
	// One worker takes them all, so the sale is made and counted once.
	test.describe.configure({ mode: 'default' });

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		const api = new AdminApi(context.request);
		await ensureShopTakesUpi(api);
		await placeOrder(api, {
			buyer: { kind: 'person', customerId: 'cus_seed_059' },
			savedAddressId: 'addr_seed_059',
			productId: 'prd_1026',
		});
		// Insights reads its daily summaries, which another case may have opened, and so written, a moment ago.
		await api.ok('POST', '/admin/insights/rebuild');
		await context.close();
	});

	test.beforeEach(async ({ page }) => {
		await signIn(page);
	});

	test('the keyboard layer opens the right-click menu, and the menu filters the whole page', async ({ page }) => {
		await page.locator('#ins_tab_sales').click();
		await cardsSettle(page);
		const card = page.locator('#ins_e3');
		await expect(card.locator('.ins-blank')).toHaveCount(0);
		const chart = card.locator('.ins-chart');
		await chart.focus();
		await chart.press('ArrowRight');
		await chart.press('Shift+F10');
		await expect(page.locator('.ins-ctx')).toBeVisible();
		await page.locator('#ins_menu_filter').click();
		await expect(page.locator('.ins-chip-filter')).toHaveCount(1);
		await expect(page).toHaveURL(/product=/);
		await page.locator('.ins-chip-filter button').click();
		await expect(page.locator('.ins-chip-filter')).toHaveCount(0);
	});

	test('a card turns into its table and goes full screen', async ({ page }) => {
		await cardsSettle(page);
		const card = page.locator('#ins_e2');
		await expect(card.locator('.ins-blank')).toHaveCount(0);
		await card.locator('#ins_table_toggle').click();
		await expect(card.locator('table.ins-table')).toBeVisible();
		await card.locator('#ins_full').click();
		await expect(card).toHaveClass(/ins-card-full/);
		await card.locator('#ins_full').click();
		await expect(card).not.toHaveClass(/ins-card-full/);
	});

	test('Reports: a pivot with heat colours, and kinds that open into types', async ({ page }) => {
		await page.locator('#ins_tab_reports').click();
		await expect(page.locator('#ins_pivot')).toBeVisible();
		await page.locator('#ins_pivot_plain').click();
		await page.locator('#ins_pivot_heat').click();
		const open = page.locator('button.ins-open').first();
		await open.click();
		await expect(open).toHaveAttribute('aria-expanded', 'true');
	});

	test('Best sellers plays month by month, kinds show their share of each month, What sells draws rings, and the builder names filters a source ignores', async ({
		page,
	}) => {
		await page.clock.install();
		await page.goto(`${ADMIN}/insights/sales?preset=this_fy`);
		await cardsSettle(page);
		const best = page.locator('#ins_e3');
		const [play, pause] = [best.locator('#ins_race_play'), best.locator('#ins_race_pause')];
		await expect(best.locator('.ins-blank')).toHaveCount(0);
		// The race steps once a second and stops on its last month: with the two months a test database holds that is a
		// second after Play, sooner than a busy machine presses Pause. So the page's clock stands still from here and
		// moves only as this moves it. The page draws by that clock too (what came in, the loading screen's end, what a
		// press changed), so each try at a press moves it a little.
		await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
		let moved = 0;
		const move = async (ms: number) => {
			await page.clock.runFor(ms);
			moved += ms;
		};
		const press = (button: Locator, brings: Locator) =>
			expect(async () => {
				await move(20);
				if (!(await brings.isVisible())) await button.click({ timeout: 1_000 });
				await move(20);
				await expect(brings).toBeVisible({ timeout: 250 });
			}).toPass();
		await press(play, pause);
		moved = 0;
		await press(pause, play);
		expect(moved, 'Pause stopped the race, which had not come to its own end').toBeLessThan(900);
		// Paused, it stays on its month however long that takes; played on, it reaches the last one and stops there.
		await move(5_000);
		await expect(best.locator('#ins_race_stop')).toBeVisible();
		await press(play, pause);
		await expect(async () => {
			await move(1_000);
			await expect(play).toBeVisible({ timeout: 250 });
		}).toPass();
		await page.clock.resume();
		await best.locator('#ins_race_stop').click();
		await expect(best.locator('#ins_race_stop')).toHaveCount(0);
		const months = page.locator('#ins_e15');
		await months.locator('#ins_e15_share').click();
		await expect(months.locator('#ins_e15_share')).toHaveAttribute('aria-pressed', 'true');
		await expect(months.locator('.ins-blank')).toHaveCount(0);
		await page.locator('#ins_tab_products').click();
		await cardsSettle(page);
		const kinds = page.locator('#ins_e5');
		await kinds.locator('#ins_more').click();
		await page.locator('#ins_menu_shape_sunburst').click();
		await expect(kinds.locator('.ins-blank')).toHaveCount(0);
		await page.goto(`${ADMIN}/insights/builder?state=WB`);
		await page.locator('#ins_source_stock').click();
		await expect(page.locator('#ins_builder_hint')).toContainText("Filters that don't apply here: State");
		await page.locator('#ins_source_returns').click();
		await expect(page.locator('#ins_builder_hint')).not.toContainText("don't apply");
	});
});
