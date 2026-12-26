import { expect, test } from '@playwright/test';

import { AdminApi, ensureShopDetails, ensureShopTakesUpi, gstinFor, type Json } from './business-setup';
import { withDatabase } from './database';
import { calendar, dayCell, dayInWords, indianDay, openCalendar, pickDay, tamper, turnTo } from './date-box';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * The date rules (Part 9) on the shop's own plans and rules: a promotional gift card's last day, a season of one year,
 * a holiday in the payroll rules, a location's hours, a claim made late, and the year of a tax declaration. Each is
 * picked on its screen, changed by hand in the page, and sent by a script, which is refused by name.
 */

const run = Date.now().toString(36);
/** Names take English letters only, so the run's tag is spelt in letters (3 → d). */
const tag = run.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] as string);
/** The furthest day a typed year could once reach. */
const FAR = '2062-08-15';

interface Refusal {
	error: { issues: { code: string; path: (string | number)[]; params: Record<string, unknown> }[] };
}
const listOf = (rows: Json[] | { items: Json[] }): Json[] => (Array.isArray(rows) ? rows : rows.items);
const issueOf = ({ body }: { body: unknown }) => (body as Refusal).error.issues[0];

test.use({ storageState: ADMIN_STATE });

test.describe('The days of cards, seasons and payroll rules', () => {
	test('a promotional card works from today on, on the day picked and no other', async ({ page }) => {
		const api = new AdminApi(page.request);
		await page.goto(`${ADMIN}/gift-cards`);
		await page.locator('#gc_issue_promo').click();
		const popup = page.locator('.modal-content');
		const issue = popup.locator('#gc_promo_issue');
		const lastDay = popup.locator('#gc_promo_last_day');
		await popup.locator('#gc_promo_reason').fill(`Sorry for the late parcel ${tag}`);
		await popup.locator('#gc_promo_to_code').check();
		// No day is chosen for anybody: the card waits for one, and a day written into the page is none.
		await expect(lastDay).toHaveValue('');
		await tamper(page, '#gc_promo_last_day', FAR);
		await expect(issue).toBeDisabled();

		await openCalendar(page, lastDay);
		// Nothing lies before today: the calendar turns no further back than this month.
		await expect(calendar(page).locator('.ngb-dp-arrow button').first()).toBeDisabled();
		await page.keyboard.press('Escape');
		const picked = indianDay(30);
		await pickDay(page, lastDay, picked);
		await tamper(page, '#gc_promo_last_day', FAR);
		const answered = page.waitForResponse((r) => r.url().endsWith('/admin/gift-cards/promotional'));
		await issue.click();
		expect(((await (await answered).json()) as { card: Json }).card).toMatchObject({ expiresOn: picked });
		await expect(popup.locator('#gc_promo_code')).toBeVisible();

		const script = await api.try('POST', '/admin/gift-cards/promotional', {
			amountINR: 100,
			reason: 'A day gone by',
			expiresOn: indianDay(-1),
		});
		expect([script.status, issueOf(script)]).toMatchObject([
			400,
			{ code: 'gift_card_expiry_past', path: ['expiresOn'], params: { first: indianDay() } },
		]);
	});

	test('an occasion’s season of one year ends within the planning horizon', async ({ page }) => {
		const api = new AdminApi(page.request);
		const name = `Boishakh ${tag}`;
		await page.goto(`${ADMIN}/product/gift-card/occasions`);
		await page.locator('#gh_add_occasion').click();
		const popup = page.locator('.modal-content');
		await popup.locator('#gh_occasion_name').fill(name);
		await popup.locator('#gd_season_anchor').click();
		await popup.locator('.switch', { has: page.locator('#gd_season_every_year') }).click();
		await expect(popup.locator('#gd_season_every_year')).not.toBeChecked();
		// The 10th and the 12th of the month in front, both in one season.
		const cells = popup.locator('.ngb-dp-day:not(.hidden) .custom-day');
		await cells.getByText('10', { exact: true }).click();
		await cells.getByText('12', { exact: true }).click();
		await popup.locator('#gd_season_done').click();
		await popup.locator('#gh_occasion_save').click();
		await expect(popup).toHaveCount(0);

		const listed = await api.ok<{ occasions: Json[] }>('GET', '/admin/gift-card-designs');
		const saved = listed.occasions.find((one) => (one['name'] as { en: string }).en === name) as Json;
		const month = indianDay().slice(0, 7);
		expect(saved['season']).toEqual({ from: `${month}-10`, to: `${month}-12`, everyYear: false });

		const season = { from: indianDay(), to: FAR, everyYear: false };
		const occasion = { name: { en: `${name} far` }, kind: 'any_time', live: false };
		const script = await api.try('POST', '/admin/gift-card-designs/occasions', { ...occasion, season });
		expect([script.status, issueOf(script)]).toMatchObject([
			400,
			{ code: 'date_beyond_horizon', path: ['season', 'to'], params: { sent: FAR } },
		]);
	});

	test('a holiday in the payroll rules lies between their first day and the end of next year', async ({ page }) => {
		const api = new AdminApi(page.request);
		const nextYear = Number(indianDay().slice(0, 4)) + 1;
		await page.goto(`${ADMIN}/setting/payroll-rules`);
		await page.locator('#rules_add').click();
		const popup = page.locator('.modal-content');
		await expect(popup.locator('#pr_from')).toHaveValue(dayInWords(indianDay()));
		await popup.locator('#pr_section_holidays').click();
		const boxes = popup.locator('input[id^="pr_holiday_day_"]');
		const before = await boxes.count();
		await popup.locator('#pr_holiday_add').click();
		const day = popup.locator(`#pr_holiday_day_${before}`);
		await expect(day).toHaveValue(dayInWords(indianDay()));
		await openCalendar(page, day);
		const years = calendar(page).getByRole('combobox', { name: 'Select year' }).locator('option');
		await expect(years.last()).toHaveText(String(nextYear));
		await turnTo(page, `${nextYear}-12-31`);
		await (await dayCell(page, `${nextYear}-12-31`)).locator('.custom-day').click();
		await expect(day).toHaveValue(dayInWords(`${nextYear}-12-31`));
		await tamper(page, `#pr_holiday_day_${before}`, FAR);
		await popup.locator(`#pr_holiday_name_${before}`).fill('Year end');
		// What the page sends says which day it holds. It never reaches the API: a new version would date the payroll of
		// every other spec.
		let sent: Json | null = null;
		await page.route('**/admin/payroll/rules', (route) => {
			if (route.request().method() !== 'POST') return route.fallback();
			sent = route.request().postDataJSON() as Json;
			return route.abort();
		});
		await popup.locator('.modal-footer .btn-theme').click();
		await expect.poll(() => sent).not.toBeNull();
		const [state] = (sent as unknown as Json)['states'] as Json[];
		expect((state?.['holidays'] as Json[]).slice(before)).toMatchObject([
			{ day: `${nextYear}-12-31`, name: 'Year end' },
		]);

		const versions = await api.ok<Json[]>('GET', '/admin/payroll/rules');
		const { id: _id, builtIn: _own, createdBy: _by, createdAt: _at, ...rules } = versions.at(-1) as Json;
		const states = rules['states'] as Json[];
		const at = ((states[0] as Json)['holidays'] as Json[] | undefined)?.length ?? 0;
		const script = await api.try('POST', '/admin/payroll/rules', {
			...rules,
			from: indianDay(),
			note: 'A holiday far ahead',
			states: states.map((state, index) =>
				index
					? state
					: { ...state, holidays: [...((state['holidays'] as Json[]) ?? []), { day: FAR, name: 'Far' }] },
			),
		});
		expect([script.status, issueOf(script)]).toMatchObject([
			400,
			{
				code: 'date_beyond_next_year',
				path: ['states', '0', 'holidays', String(at), 'day'],
				params: { first: indianDay(), last: `${nextYear}-12-31` },
			},
		]);
		expect(await api.ok<Json[]>('GET', '/admin/payroll/rules')).toHaveLength(versions.length);
	});

	test('a location’s hours are picked in quarter hours, and a day closes after it opens', async ({ page }) => {
		const api = new AdminApi(page.request);
		const hours = [{ day: 1, open: true, from: '10:00', to: '20:00' }];
		const place = {
			name: `Hours ${tag}`,
			shortCode: `H${run.slice(-5).toUpperCase()}`,
			warehouse: true,
			store: false,
			office: false,
			stateCode: '19',
			address: '11/1A, K.B. Bose Road',
			city: 'Barasat',
			pin: '700124',
			// Added switched off, so nothing in the shop changes: a second active location puts everyone on All locations,
			// where each payment taken at the same moment, or later, asks at which of them it is.
			active: false,
		};
		const made = await api.ok('POST', '/admin/locations', { ...place, hours });
		const saved = async () => {
			const all = listOf(await api.ok<Json[]>('GET', '/admin/locations'));
			return all.find((one) => one['id'] === made['id']) as Json;
		};
		await page.goto(`${ADMIN}/setting/locations/${String(made['id'])}`);
		await page.locator('#location_tab_hours').click();
		const list = (id: string) => page.locator(`select2#${id}`);
		// The rows of one list: those of the other stand in the page as well.
		const rows = (id: string) => page.locator(`[id^="${id}-option-"]`);
		const row = (id: string, time: string) => rows(id).filter({ hasText: new RegExp(`^\\s*${time}\\s*$`) });
		await list('location_from_1').locator('.select2-selection').click();
		await row('location_from_1', '10:30 am').click();
		await expect(list('location_from_1')).toContainText('10:30 am');
		// To begins a quarter of an hour after From. What the page's HTML is made to say is not what is picked.
		await list('location_to_1').locator('.select2-selection').click();
		await expect(rows('location_to_1').first()).toHaveText(/^\s*10:45 am\s*$/);
		await row('location_to_1', '8:30 pm').evaluate((shown) => {
			shown.textContent = '3:07 am';
		});
		await row('location_to_1', '3:07 am').click();
		await expect(list('location_to_1')).toContainText('8:30 pm');
		await page.locator('#location_save').click();
		const picked = [{ day: 1, open: true, from: '10:30', to: '20:30' }];
		await expect.poll(async () => (await saved())['hours']).toEqual(picked);

		const script = await api.try('PUT', `/admin/locations/${String(made['id'])}`, {
			...place,
			hours: [{ day: 1, open: true, from: '20:30', to: '10:30' }],
			expectedUpdatedAt: (await saved())['updatedAt'],
		});
		expect(script.status).toBe(400);
		expect(JSON.stringify(script.body)).toContain('location_problem:closes_too_early');
		expect(await saved()).toMatchObject({ active: false, hours: picked });
	});

	test('a claim older than the claim limit is entered by a manager, with why it is late', async ({ page }) => {
		const api = new AdminApi(page.request);
		const claimant = `adm_e2e_claimant_${run}`;
		const name = `Rina ${tag}`;
		const spentOn = 'expenseClaim.spentOn';
		const reason = 'On leave after the accident';
		const now = new Date();
		// A location and the books, whose petty expenses are the heads of a claim.
		await ensureShopTakesUpi(api);
		// Somebody to claim for, with no way to sign in.
		await withDatabase((db) =>
			db.collection('adminUsers').insertOne({
				_id: claimant as never,
				email: `${claimant}@saha-textile.test`,
				emailVerified: true,
				username: null,
				displayName: name,
				phone: null,
				role: 'admin',
				status: 'active',
				preferredLoginMethod: 'password',
				permissions: [],
				tokenVersion: 0,
				permissionsVersion: 0,
				failedLoginAttempts: 0,
				lastLoginAt: null,
				createdAt: now,
				updatedAt: now,
			}),
		);
		try {
			const asked = `/admin/date-rules/bounds?field=${spentOn}&about=${claimant}`;
			const { before } = (await api.ok('GET', asked))['needsReason'] as { before: string };
			const older = new Date(Date.parse(`${before}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);

			await page.goto(`${ADMIN}/cash/claims`);
			await page.locator('#claim_new').click();
			const popup = page.locator('.modal-content');
			await popup.locator('#claim_staff').selectOption({ label: name });
			await popup.locator('#claim_head').selectOption({ index: 1 });
			await popup.locator('#claim_amount').fill('120');
			await popup.locator('#claim_what_for').fill(`Auto to Barasat ${tag}`);
			const send = popup.locator('#claim_save');
			await pickDay(page, popup.locator('#claim_spent_on'), before);
			await expect(popup.locator('#claim_late_reason')).toHaveCount(0);
			await expect(send).toBeEnabled();
			await pickDay(page, popup.locator('#claim_spent_on'), older);
			await expect(popup.locator('#claim_late_help')).toContainText(dayInWords(before).split(', ')[1] as string);
			await expect(send).toBeDisabled();
			// The lock taken off in the page, and another day written into the box: nothing is sent.
			let sent = 0;
			page.on(
				'request',
				(r) => (sent += r.method() === 'POST' && r.url().endsWith('/admin/cash/claims') ? 1 : 0),
			);
			await tamper(page, '#claim_spent_on', indianDay());
			await send.evaluate((button: HTMLButtonElement) => {
				button.disabled = false;
				button.click();
			});
			await expect(popup.locator('#claim_late_reason')).toBeVisible();
			expect(sent).toBe(0);
			await popup.locator('#claim_late_reason').fill(reason);
			const answered = page.waitForResponse((r) => r.url().endsWith('/admin/cash/claims') && r.status() < 400);
			await send.click();
			const claim = (await (await answered).json()) as Json;
			expect(claim).toMatchObject({ staffName: name, spentOn: older, lateReason: reason });
			await expect(page.locator('#claim_late')).toHaveText(reason);

			// A script: for somebody else with no reason, and for oneself whatever the reason.
			const write = {
				locationId: claim['locationId'],
				headLedgerId: claim['headLedgerId'],
				amountPaise: 12_000,
				whatFor: `Auto to Barasat ${tag}`,
				spentOn: older,
			};
			const silent = await api.try('POST', '/admin/cash/claims', { ...write, staffUserId: claimant });
			expect(silent.status).toBe(400);
			expect(JSON.stringify(silent.body)).toContain('claim_late_reason_required');
			const own = await api.try('POST', '/admin/cash/claims', { ...write, lateReason: reason });
			expect([own.status, issueOf(own)]).toMatchObject([
				400,
				{ code: 'date_past_claim_limit', path: ['spentOn'], params: { first: before } },
			]);
			await api.ok('POST', `/admin/cash/claims/${String(claim['id'])}/decide`, {
				decision: 'reject',
				reason: 'Made by a test',
				version: claim['version'],
			});
		} finally {
			await withDatabase((db) => db.collection('adminUsers').deleteOne({ _id: claimant as never }));
		}
	});

	test('a script can’t declare tax for a year far ahead, nor for one long over', async ({ page }) => {
		const api = new AdminApi(page.request);
		await ensureShopDetails(api, gstinFor('19', 'AAPFS'));
		const [place] = listOf(await api.ok<Json[]>('GET', '/admin/locations'));
		const people = async () => listOf(await api.ok<Json[]>('GET', '/admin/payroll/employees')).length;
		const before = await people();
		for (const [year, code] of [
			['2062-63', 'date_beyond_next_year'],
			['2019-20', 'date_before_now'],
			['2026-99', 'date_not_a_day'],
		] as const) {
			const script = await api.try('POST', '/admin/payroll/employees', {
				name: `Nobody ${tag}`,
				locationId: place?.['id'],
				joinedOn: indianDay(-30),
				structure: { basic: 12_000 },
				taxDeclarations: [{ year, regime: 'new' }],
			});
			expect([year, script.status, issueOf(script)]).toMatchObject([
				year,
				400,
				{ code, path: ['taxDeclarations', '0', 'year'] },
			]);
		}
		expect(await people()).toBe(before);
	});
});
