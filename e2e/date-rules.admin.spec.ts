import { expect, type Locator, test } from '@playwright/test';

import { AdminApi, ensureBooksTakeLastMonth, ensureShopMakesTaxInvoices, giveHsnAndCost } from './business-setup';
import { withDatabase } from './database';
import {
	calendar,
	dayCell,
	dayInWords,
	indianDay,
	openCalendar,
	pickDay,
	pickRange,
	pickTimeBeside,
	shownRange,
	tamper,
	tamperRange,
} from './date-box';
import { moveOrder, packFromNotes, placeOrder } from './order-steps';
import { ADMIN, ADMIN_STATE, openDropdown } from './support';

/**
 * The date rules (Part 9) on two real screens, each from its page to the API: Order › Update status, where a day is
 * something that happened, and Sales › Sale event, where it is a plan. On both, a day that can't be is grey in the
 * calendar, nothing can be typed, changing the page's own HTML changes nothing, and a script is refused the same way.
 */

const run = Date.now().toString(36);
/** A buyer and two products no other spec uses. */
const BUYER = { customerId: 'cus_seed_061', address: 'addr_seed_061' };
const SOLD = 'prd_1301';
const ON_SALE = 'prd_1302';

/** Every refusal leaves the API in one envelope; the first of its issues is the day's own. */
interface Refusal {
	error: { issues: { code: string; path: (string | number)[]; params: Record<string, unknown> }[] };
}
const issueOf = ({ body }: { body: unknown }) => (body as Refusal).error.issues[0];

test.describe('Date rules', () => {
	test.describe.configure({ mode: 'serial' });

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			const api = new AdminApi(context.request);
			await ensureShopMakesTaxInvoices(api);
			// A parcel left yesterday, and the order is three days old: also on the first of a month.
			await ensureBooksTakeLastMonth(api);
		} finally {
			await context.close();
		}
	});

	test('a parcel leaves and comes on a day from the order’s own to today, and on no other', async ({ page }) => {
		test.setTimeout(180_000);
		const api = new AdminApi(page.request);
		await giveHsnAndCost([SOLD], `dates_${run}`);
		const orderId = await placeOrder(api, {
			buyer: { kind: 'person', customerId: BUYER.customerId },
			savedAddressId: BUYER.address,
			productId: SOLD,
		});
		await moveOrder(api, orderId, 'processing');
		await packFromNotes(api, orderId);
		// Placed three days ago, so there are days to choose from (test data in this database only).
		const placedOn = indianDay(-3);
		await withDatabase((db) =>
			db
				.collection('orders')
				.updateOne({ _id: orderId as never }, { $set: { createdAt: new Date(`${placedOn}T06:30:00.000Z`) } }),
		);

		await page.goto(`${ADMIN}/order/details/${orderId}`);
		const popup = page.locator('.modal-content');
		const step = async (status: string) => {
			await page.getByRole('button', { name: /Update status/i }).click();
			await openDropdown(popup.locator('#order_status_to'));
			await page.locator('.select2-results__option', { hasText: new RegExp(`^\\s*${status}`) }).click();
		};
		await step('Shipped');
		await page.locator('#ship_courier').fill('DTDC');
		await page.locator('#ship_tracking').fill('D47512398');
		const shipped = page.locator('#ship_on');
		await expect(shipped).toHaveValue(dayInWords(indianDay()));

		// Grey: tomorrow, and the day before the order. A press on a grey day says why, and picks nothing.
		await openCalendar(page, shipped);
		let greyPressed = 0;
		for (const [day, why] of [
			[indianDay(-4), /before/i],
			[indianDay(1), /today/i],
		] as const) {
			const shut = await dayCell(page, day);
			await expect(shut).toHaveClass(/disabled/);
			await expect(shut).toHaveAttribute('aria-label', why);
			// On the last day of a month tomorrow is on the next page, which can't be opened: its place stands empty, with
			// nothing to press. So does the day before the order when that was placed on the first.
			if (!(await shut.locator('.custom-day').count())) continue;
			greyPressed += 1;
			await shut.click({ force: true });
			// The day's own reason stands in the calendar's line, in place of the limits.
			const reason = await shut.locator('[title]').getAttribute('title');
			expect(reason).toMatch(why);
			await expect(calendar(page).locator('p[aria-live="polite"]')).toHaveText(reason as string);
			await expect(shipped).toHaveValue(dayInWords(indianDay()));
		}
		// The order is three days old, so one of the two always stands in a month that opens.
		expect(greyPressed).toBeGreaterThan(0);
		// Esc shuts the calendar and leaves the pop-up open.
		await page.keyboard.press('Escape');
		await expect(calendar(page)).toHaveCount(0);
		await expect(popup).toBeVisible();

		// The keyboard alone: Down goes into the calendar, the arrows move there, Enter picks and comes back to the box.
		const focused = calendar(page).locator('.ngb-dp-day:focus');
		for (const [from, arrow, to] of [
			[0, 'ArrowLeft', -1],
			[-1, 'ArrowRight', 0],
		] as const) {
			await shipped.press('ArrowDown');
			await expect(focused).toHaveAttribute('aria-label', new RegExp(`^${dayInWords(indianDay(from))}`));
			await page.keyboard.press(arrow);
			// The day beside it may be on the next page.
			await expect(focused).toHaveAttribute('aria-label', new RegExp(`^${dayInWords(indianDay(to))}`));
			await page.keyboard.press('Enter');
			await expect(calendar(page)).toHaveCount(0);
			await expect(shipped).toHaveValue(dayInWords(indianDay(to)));
			await expect(popup.locator('app-date-box button:focus')).toHaveCount(1);
		}
		// Esc inside the calendar shuts only the calendar. Tab goes through it and back to the pop-up, never behind it.
		await shipped.press('ArrowDown');
		await expect(focused).toHaveCount(1);
		await page.keyboard.press('Escape');
		await expect(calendar(page)).toHaveCount(0);
		await expect(popup).toBeVisible();
		await shipped.press('ArrowDown');
		await expect(focused).toHaveCount(1);
		for (let pressed = 0; pressed < 12; pressed += 1) {
			await page.keyboard.press('Tab');
			const inside = await page.evaluate(
				() => !!document.activeElement?.closest('.modal-content, [ngbDropdownMenu]'),
			);
			expect(inside, `Tab ${pressed + 1} stays in the pop-up or its calendar`).toBe(true);
		}
		await expect(calendar(page)).toHaveCount(0);

		// Neither the keyboard nor a changed page puts another day in what is sent.
		await shipped.pressSequentially('01012030');
		await expect(shipped).toHaveValue(dayInWords(indianDay()));
		await tamper(page, '#ship_on', indianDay(400));
		const yesterday = indianDay(-1);
		await pickDay(page, shipped, yesterday);
		await tamper(page, '#ship_on', indianDay(400));

		// A script that skips the page is refused by the same rule, with the days that work.
		const { order } = await api.ok<{ order: { revision: number } }>('GET', `/admin/orders/${orderId}`);
		const parcel = {
			mode: 'manual',
			courierName: 'DTDC',
			trackingNumber: 'D47512398',
			trackingUrl: null,
			extraDeliveryINR: 0,
		};
		const script = await api.try('POST', `/admin/orders/${orderId}/status`, {
			to: 'shipped',
			revision: order.revision,
			shipped: { ...parcel, shippedOn: indianDay(1) },
		});
		expect(script.status).toBe(400);
		expect(issueOf(script)).toMatchObject({
			code: 'shipped_on_after_today',
			params: { sent: indianDay(1), first: placedOn, last: indianDay() },
		});

		await popup.locator('.modal-footer .btn', { hasText: /Mark as Shipped/i }).click();
		await expect(popup).toHaveCount(0);
		const parcels = async () =>
			(
				await api.ok<{ shipments: { shippedOn: string; deliveredOn: string | null }[] }>(
					'GET',
					`/admin/orders/${orderId}`,
				)
			).shipments;
		expect((await parcels())[0]?.shippedOn).toBe(yesterday);

		// Delivered: from the day it left, not from the order's.
		await step('Delivered');
		const delivered = page.locator('#delivered_on');
		await openCalendar(page, delivered);
		await expect(await dayCell(page, indianDay(-2))).toHaveClass(/disabled/);
		await page.keyboard.press('Escape');
		await pickDay(page, delivered, yesterday);
		await popup.locator('.modal-footer .btn', { hasText: /Mark as Delivered/i }).click();
		await expect(popup).toHaveCount(0);
		expect((await parcels())[0]?.deliveredOn).toBe(yesterday);
	});

	test('a sale starts from now on and ends within the planning horizon', async ({ page }) => {
		test.setTimeout(120_000);
		const api = new AdminApi(page.request);
		const form = {
			name: `Date rules ${run}`,
			title: { en: 'Winter Sale', bn: 'শীতের সেল' },
			message: { en: '<p>Up to 10% off</p>', bn: '<p>১০% পর্যন্ত ছাড়</p>' },
			linkHref: null,
			showPopup: false,
			sale: {
				categories: [],
				products: [{ productId: ON_SALE, rule: { kind: 'percent', value: 10 } }],
				includeSets: false,
			},
		};
		// A draft holds any time: this one lies in the past.
		const { id } = await api.ok<{ id: string }>('POST', '/admin/events', {
			type: 'sale',
			...form,
			startsAt: `${indianDay(-3)}T05:30:00.000Z`,
			endsAt: `${indianDay(-2)}T05:30:00.000Z`,
		});
		try {
			const early = await api.ok<{ published: boolean; problems: { code: string }[] }>(
				'POST',
				`/admin/events/${id}/publish`,
			);
			expect([early.published, early.problems.map(({ code }) => code)]).toEqual([
				false,
				['start_passed', 'end_passed'],
			]);

			await page.goto(`${ADMIN}/event/edit/${id}`);
			const [days, starts, ends] = ['#event_days', '#event_days_from_time', '#event_days_to_time'].map((id) =>
				page.locator(id),
			) as [Locator, Locator, Locator];
			await expect(days).toHaveText(shownRange(indianDay(-3), indianDay(-2)));
			await expect(starts.locator('.select2-selection__rendered')).toContainText('11:00 am');
			await openCalendar(page, days);
			await expect(await dayCell(page, indianDay(-1))).toHaveClass(/disabled/);
			await page.keyboard.press('Escape');
			// Other days keep the times: the start stays at eleven.
			await pickRange(page, days, indianDay(1), indianDay(3));
			await pickTimeBeside(page, ends, '4:15 pm');
			// A shut day pressed on a changed page, and a box made to say other days: neither is what is saved.
			await tamperRange(page, days, indianDay(-1), shownRange(indianDay(700), indianDay(900)));
			// Save, then Publish from Review.
			await page.locator('#event_btn').click();
			await expect
				.poll(async () => {
					const kept = await api.ok<{ startsAt: string; endsAt: string }>('GET', `/admin/events/${id}`);
					return [kept.startsAt, kept.endsAt];
				})
				.toEqual([`${indianDay(1)}T05:30:00.000Z`, `${indianDay(3)}T10:45:00.000Z`]);
			const published = await api.ok<{ published: boolean; problems: unknown[] }>(
				'POST',
				`/admin/events/${id}/publish`,
			);
			expect(published).toMatchObject({ published: true, problems: [] });

			// Published: a script that moves its end past the horizon, or its start into the past, is refused by name.
			const saved = await api.ok<{ revision: number; startsAt: string; endsAt: string }>(
				'GET',
				`/admin/events/${id}`,
			);
			const move = (times: Partial<typeof saved>) =>
				api.try('POST', `/admin/events/${id}`, { ...form, ...saved, ...times });
			const far = await move({ endsAt: `${indianDay(900)}T05:30:00.000Z` });
			expect([far.status, issueOf(far)?.code]).toEqual([400, 'date_beyond_horizon']);
			const past = await move({ startsAt: `${indianDay(-1)}T05:30:00.000Z` });
			expect([past.status, issueOf(past)?.code]).toEqual([400, 'date_before_now']);
			expect((await move({})).status).toBeLessThan(300);
		} finally {
			await api.try('POST', `/admin/events/${id}/cancel`);
		}
	});
});
