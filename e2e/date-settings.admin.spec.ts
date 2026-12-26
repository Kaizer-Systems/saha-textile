import { expect, test } from '@playwright/test';

import { addDays } from '../packages/core-domain/src/days/days';
import { AdminApi, ensureBooksFrom, ensureShopTakesUpi, type Json } from './business-setup';
import { withDatabase } from './database';
import { dayInWords, indianDay, pickDay, tamper } from './date-box';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * The company's own numbers of Settings › Date rules: how far a plan may be, and how old a spend a person may still
 * claim. The whole shop follows them at once, its gift card page too, so nothing else may run beside these cases: they
 * stand with the specs that run one at a time (`MONEY_SCREENS` in playwright.config.ts). Each puts the numbers back.
 */

const run = Date.now().toString(36);
/** Names take English letters only, so the run's tag is spelt in letters (3 → d). */
const tag = run.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] as string);
const PATH = '/admin/settings/date-rules';

interface Refusal {
	error: { issues: { code: string; path: (string | number)[]; params: Record<string, unknown> }[] };
}
interface Saved {
	settings: Record<string, unknown> & { horizonMonths: number; revision: number };
	law: { youngestAge: number };
}
const issueOf = ({ body }: { body: unknown }) => (body as Refusal).error.issues[0];

/** The numbers as they are saved, some of them changed. */
function numbersOf(settings: Saved['settings'], change: Record<string, unknown>): Record<string, unknown> {
	const { updatedAt: _at, updatedBy: _by, ...own } = settings;
	return { ...own, countRollDays: null, ...change };
}

test.use({ storageState: ADMIN_STATE });

test.describe('The company’s own numbers of the date rules', () => {
	test('the company sets its own numbers on Settings › Date rules, and the calendars follow them', async ({
		page,
	}) => {
		const api = new AdminApi(page.request);
		const lastDay = async () =>
			(await api.ok<{ last: { on: string } }>('GET', '/admin/date-rules/bounds?field=saleEvent.endsAt')).last.on;
		const before = await api.ok<Saved>('GET', PATH);
		const months = before.settings.horizonMonths;
		const ends = await lastDay();

		await page.goto(`${ADMIN}/setting/date-rules`);
		const horizon = page.locator('#date_set_horizonMonths');
		const save = page.locator('#date_rules_save');
		await expect(horizon).toHaveValue(String(months));
		// What the law and the books fix has a lock and no box.
		await expect(page.locator('#date_law_rows li')).toHaveCount(9);
		await expect(page.locator('#date_law_rows input')).toHaveCount(0);

		// Below the law's age: said at the box, and nothing can be saved.
		const age = page.locator('#date_set_youngestAge');
		await age.fill(String(before.law.youngestAge - 1));
		await expect(save).toBeDisabled();
		await age.fill(String(before.law.youngestAge));

		try {
			await horizon.fill(String(months + 6));
			await save.click();
			await expect.poll(async () => (await api.ok<Saved>('GET', PATH)).settings.horizonMonths).toBe(months + 6);
			await page.reload();
			await expect(horizon).toHaveValue(String(months + 6));
			expect((await lastDay()) > ends).toBe(true);

			// A script that saves over it, or goes below the law, is refused by name.
			const { updatedAt: _at, updatedBy: _by, ...own } = before.settings as Record<string, unknown>;
			const old = await api.try('PUT', PATH, { ...own, countRollDays: null });
			expect([old.status, issueOf(old)?.code]).toEqual([409, 'stale_revision']);
			const now = (await api.ok<Saved>('GET', PATH)).settings.revision;
			const young = { ...own, revision: now, countRollDays: null, youngestAge: before.law.youngestAge - 1 };
			const low = await api.try('PUT', PATH, young);
			expect([low.status, issueOf(low)?.code]).toEqual([400, 'age_below_law']);
		} finally {
			await horizon.fill(String(months));
			await save.click();
			await expect.poll(async () => (await api.ok<Saved>('GET', PATH)).settings.horizonMonths).toBe(months);
		}
	});

	test('a claim older than the claim limit is entered by a manager, with why it is late', async ({ page }) => {
		const api = new AdminApi(page.request);
		const claimant = `adm_e2e_claimant_${run}`;
		const name = `Rina ${tag}`;
		const spentOn = 'expenseClaim.spentOn';
		const reason = 'On leave after the accident';
		const now = new Date();
		// A location and the books, whose petty expenses are the heads of a claim. The books have run for longer than the limit
		// set below, or no day before it could be picked at all.
		await ensureShopTakesUpi(api);
		await ensureBooksFrom(api, `${addDays(`${indianDay().slice(0, 7)}-01`, -1).slice(0, 7)}-01`);
		const shop = (await api.ok<Saved>('GET', PATH)).settings;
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
			await api.ok('PUT', PATH, numbersOf(shop, { claimBackDays: 5 }));
			const asked = `/admin/date-rules/bounds?field=${spentOn}&about=${claimant}`;
			const { before } = (await api.ok('GET', asked))['needsReason'] as { before: string };
			expect(before).toBe(indianDay(-5));
			const older = addDays(before, -1);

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
			const { revision } = (await api.ok<Saved>('GET', PATH)).settings;
			await api.try('PUT', PATH, numbersOf(shop, { revision }));
			await withDatabase((db) => db.collection('adminUsers').deleteOne({ _id: claimant as never }));
		}
	});
});
