import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The theme's calendar (`app-date-box`, date rules Part 9) as a person uses it: the box opens it, a day is picked in it,
 * and a day that can't be is grey there. Its menu lies on the page itself, also for a box in a pop-up.
 */

const INDIA_MS = 330 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];

/** India's day so many days from today: `2026-05-08`. */
export const indianDay = (ahead = 0): string =>
	new Date(Date.now() + INDIA_MS + ahead * DAY_MS).toISOString().slice(0, 10);

/** The day as the box and the calendar name it: "Fri, 8 May 2026". */
export function dayInWords(day: string): string {
	const at = new Date(`${day}T00:00:00.000Z`);
	return `${WEEKDAYS[at.getUTCDay()]}, ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/** What a box shows of a day, and of its time: a narrow one leaves the weekday out, never anything else. */
export const shownDay = (day: string, time?: string): RegExp => {
	const [weekday, rest] = dayInWords(day).split(', ');
	return new RegExp(`^(${weekday}, )?${rest}${time ? ` · ${time}` : ''}$`);
};

/** The box shows its whole text: nothing of it is cut at either end. */
export const expectWhole = async (box: Locator): Promise<void> => {
	const cut = () => box.evaluate((input: HTMLInputElement) => input.scrollWidth - input.clientWidth);
	await expect.poll(cut).toBeLessThanOrEqual(0);
};

/** Known by the line that says its limits, or why a pressed day can't be: one of the two always stands there. */
export const calendar = (page: Page): Locator =>
	page.locator('[ngbDropdownMenu].show', { has: page.locator('p[aria-live="polite"]') });

/** Opens the calendar of the box and waits for its limits. */
export async function openCalendar(page: Page, box: Locator): Promise<Locator> {
	await box.click();
	await expect(calendar(page).locator('b')).not.toBeEmpty();
	return calendar(page);
}

/** One day of the open calendar, its month brought in front first. */
export async function dayCell(page: Page, day: string): Promise<Locator> {
	const cell = calendar(page).locator(`.ngb-dp-day[aria-label^="${dayInWords(day)}"]`);
	const shown = await calendar(page).locator('.ngb-dp-day[aria-label]').first().getAttribute('aria-label');
	const first = /\d+ \w+ \d{4}/.exec(shown ?? '')?.[0];
	const back = Date.parse(`${day}T00:00:00.000Z`) < Date.parse(`${first} UTC`);
	for (let turned = 0; turned < 14 && !(await cell.count()); turned += 1) {
		await calendar(page).locator('.ngb-dp-arrow button')[back ? 'first' : 'last']().click();
	}
	return cell;
}

/** The rows that hold a time: one list of times, or an hour and a minute where the real minute is kept. */
const timeRows = (time: string, lists: number): string[] => {
	const [, hour, minute, half] = /^(\d+):(\d\d) (am|pm)$/.exec(time) ?? [];
	return lists === 2 ? [`${hour} ${half}`, `${minute}`] : [time];
};

/** Brings a far-off month in front by the calendar's own two lists: a birthday is a few clicks away, not hundreds. */
export async function turnTo(page: Page, day: string): Promise<void> {
	await calendar(page).getByRole('combobox', { name: 'Select year' }).selectOption(day.slice(0, 4));
	await calendar(page)
		.getByRole('combobox', { name: 'Select month' })
		.selectOption(String(Number(day.slice(5, 7))));
}

/** A month as its box and its list name it: "November 2026". */
export const monthInWords = (month: string): string =>
	new Date(`${month}-01T00:00:00.000Z`).toLocaleDateString('en-GB', {
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC',
	});

/** One month of the open list. */
export const monthRow = (page: Page, month: string): Locator =>
	calendar(page).locator('button.dropdown-item', { hasText: monthInWords(month) });

/** Picks a month in the box's list. */
export async function pickMonth(page: Page, box: Locator, month: string): Promise<void> {
	await openCalendar(page, box);
	await monthRow(page, month).click();
	await expect(box).toHaveValue(monthInWords(month));
	await expect(calendar(page)).toHaveCount(0);
}

/** Picks a day in the box's calendar, and a time where it has one ("4:15 pm"). */
export async function pickDay(page: Page, box: Locator, day: string, time?: string): Promise<void> {
	const picked = shownDay(day, time);
	await openCalendar(page, box);
	await (await dayCell(page, day)).locator('.custom-day').click();
	if (time) {
		const lists = calendar(page).locator('select2');
		await expect(lists.first()).toBeVisible();
		for (const [at, row] of timeRows(time, await lists.count()).entries()) {
			const list = lists.nth(at);
			await list.locator('.select2-selection').click();
			await page.locator('.select2-results__option', { hasText: new RegExp(`^\\s*${row}(?!\\d)`) }).click();
			await expect(list.locator('.select2-selection__rendered')).toContainText(row);
		}
		// The list hands its choice over just after the click: Esc in that same instant would shut it with the choice unsaid.
		await expect(box).toHaveValue(picked);
		await page.keyboard.press('Escape');
	}
	await expect(box).toHaveValue(picked);
	await expect(calendar(page)).toHaveCount(0);
}

/** What someone could change with the browser's own tools: the box made typable, and filled. */
export async function tamper(page: Page, selector: string, value: string): Promise<void> {
	await page.locator(selector).evaluate((box: HTMLInputElement, typed) => {
		box.removeAttribute('readonly');
		box.value = typed;
		box.dispatchEvent(new Event('input', { bubbles: true }));
		box.dispatchEvent(new Event('change', { bubbles: true }));
	}, value);
}
