import { expect, type Locator, type Page } from '@playwright/test';

import { dayInWords } from './date-box';

/**
 * The shop's own calendar and time list (`app-day-box`, `app-time-box`, date rules Part 9) as a shopper uses them, on an
 * English page unless a test reads the words itself.
 */

/** The day as the shop's box shows it: "Fri, 8 May 2026". */
export const shopDay = dayInWords;

/** The next quarter hour still to come in India: its day, and its time as the list writes it. */
export function nextQuarter(now: number): { day: string; time: string } {
	const quarter = 15 * 60_000;
	const at = new Date((Math.floor(now / quarter) + 1) * quarter + 330 * 60_000);
	const hour = at.getUTCHours();
	const minute = String(at.getUTCMinutes()).padStart(2, '0');
	return { day: at.toISOString().slice(0, 10), time: `${hour % 12 || 12}:${minute} ${hour < 12 ? 'am' : 'pm'}` };
}

/** The open calendar, its limits under it. */
export const shopCalendar = (page: Page): Locator => page.locator('.day-box-menu.show');

/** "8 May 2026" read out with its whole month, as the calendar names a day. */
const readOut = (day: string): string =>
	new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
		day: 'numeric',
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC',
	});

/** The days drawn. The first and last rows hold empty places too, named after days of other months. */
const drawn = (calendar: Locator, named = ''): Locator =>
	calendar.locator(`.ngb-dp-day${named}`, { has: calendar.page().locator('.day-box-day') });

const arrow = (calendar: Locator, way: 'first' | 'last'): Locator => calendar.locator('.ngb-dp-arrow button')[way]();

/**
 * The month before or after. A press is done once that month is drawn, a moment after the click: whoever reads the page
 * in between still finds the month before, and presses once too often.
 */
export async function turnMonth(calendar: Locator, way: 'first' | 'last' = 'last'): Promise<void> {
	const before = (await drawn(calendar).first().getAttribute('aria-label')) ?? '';
	await arrow(calendar, way).click();
	await expect(drawn(calendar).first()).not.toHaveAttribute('aria-label', before);
}

/** A day's cell, its month brought in front as far as the calendar goes. */
export async function turnToDay(calendar: Locator, day: string): Promise<Locator> {
	const cell = drawn(calendar, `[aria-label$=", ${readOut(day)}"]`);
	const shown = await drawn(calendar).first().getAttribute('aria-label');
	const back = Date.parse(`${day}T00:00:00Z`) < Date.parse(`${/\d+ \w+ \d{4}/.exec(shown ?? '')?.[0]} UTC`);
	const way = back ? 'first' : 'last';
	while (!(await cell.count()) && (await arrow(calendar, way).isEnabled())) await turnMonth(calendar, way);
	return cell;
}

export async function pickShopDay(page: Page, box: Locator, day: string): Promise<void> {
	await box.click();
	await (await turnToDay(shopCalendar(page), day)).click();
	await expect(shopCalendar(page)).toHaveCount(0);
	await expect(box).toHaveValue(shopDay(day));
}

/** Picks a time of the list: "10:30 am". */
export async function pickShopTime(page: Page, box: Locator, time: string): Promise<void> {
	await box.locator('.select2-selection').click();
	await page.locator('.select2-results__option', { hasText: new RegExp(`^\\s*${time}\\s*$`) }).click();
	await expect(box.locator('.select2-selection')).toContainText(time);
}
