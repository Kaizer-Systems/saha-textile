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

/**
 * Known by the line that says its limits, or why a pressed day can't be. A box for a from and an until whose days have
 * no limits has no line: its days say what it is.
 */
export const calendar = (page: Page): Locator =>
	page.locator('[ngbDropdownMenu].show', { has: page.locator('p[aria-live="polite"], ngb-datepicker') });

/**
 * Opens the calendar of the box and waits for its limits. A date that has none says none: its row for today comes with
 * them. A box for a from and an until without `limits` has neither, only its days.
 */
export async function openCalendar(page: Page, box: Locator, limits = true): Promise<Locator> {
	await box.click();
	if (!limits) {
		await expect(firstDrawn(page)).toBeVisible();
		return calendar(page);
	}
	const line = 'p[aria-live="polite"]';
	await expect(calendar(page).locator(`${line} b, button:has(~ ${line})`).first()).toBeVisible();
	return calendar(page);
}

/** The place of a day in the open calendar. The first and last rows hold empty ones too, named after days of other months. */
const placeOf = (page: Page, day: string): Locator =>
	calendar(page).locator(`.ngb-dp-day[aria-label^="${dayInWords(day)}"]`);
/** What stands in a place that is no empty one: the day's number. */
const number = (page: Page): Locator => page.locator('.custom-day');
const firstDrawn = (page: Page): Locator =>
	calendar(page)
		.locator('.ngb-dp-day', { has: number(page) })
		.first();

/** The first day of the month so many months on: `2027-01-01`. */
const monthOn = (day: string, ahead: number): string =>
	new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + ahead, 1)).toISOString().slice(0, 10);

/** The first day of the month that stands drawn, read off its own name: "Tue, 1 Dec 2026, After today". */
async function monthDrawn(page: Page): Promise<string> {
	const name = (await firstDrawn(page).getAttribute('aria-label')) ?? '';
	const [, month = '', year = ''] = /^\w+, 1 (\w+) (\d{4})/.exec(name) ?? [];
	expect(MONTHS, `the first day drawn is "${name}"`).toContain(month);
	return `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-01`;
}

/**
 * One day of the open calendar, its month brought in front first. A press is done once the next month is drawn, a moment
 * after the click: whoever reads the page in between still finds the month before, and presses once too often. A day
 * beyond the last month the calendar turns to has at most an empty place there, and that is shut.
 */
export async function dayCell(page: Page, day: string): Promise<Locator> {
	const wanted = monthOn(day, 0);
	let shown = await monthDrawn(page);
	while (shown !== wanted) {
		const back = wanted < shown;
		const arrow = calendar(page).locator('.ngb-dp-arrow button')[back ? 'first' : 'last']();
		if (await arrow.isDisabled()) return placeOf(page, day);
		shown = monthOn(shown, back ? -1 : 1);
		await arrow.click();
		await expect(placeOf(page, shown).filter({ has: number(page) })).toBeVisible();
	}
	return placeOf(page, day).filter({ has: number(page) });
}

/** The rows that hold a time: one list of times, or an hour and a minute where the real minute is kept. */
const timeRows = (time: string, lists: number): string[] => {
	const [, hour, minute, half] = /^(\d+):(\d\d) (am|pm)$/.exec(time) ?? [];
	return lists === 2 ? [`${hour} ${half}`, `${minute}`] : [time];
};

/** Brings a far-off month in front by the calendar's own two lists: a birthday is a few clicks away, not hundreds. */
export async function turnTo(page: Page, day: string): Promise<void> {
	const year = day.slice(0, 4);
	await calendar(page).getByRole('combobox', { name: 'Select year' }).selectOption(year);
	// The month's list goes by the year that is drawn.
	await expect(firstDrawn(page)).toHaveAttribute('aria-label', new RegExp(`^\\w+, 1 \\w+ ${year}`));
	await calendar(page)
		.getByRole('combobox', { name: 'Select month' })
		.selectOption(String(Number(day.slice(5, 7))));
	await expect(placeOf(page, monthOn(day, 0)).filter({ has: number(page) })).toBeVisible();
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

/** What a box for a from and an until shows: "1 May – 31 May 2026", with the year on the first day too where it is another. */
export const shownRange = (from: string, to: string): string => {
	const [first, last] = [from, to].map((day) => dayInWords(day).split(', ')[1] as string) as [string, string];
	return `${from.slice(0, 4) === to.slice(0, 4) ? first.slice(0, -5) : first} – ${last}`;
};

/** One of the two times beside the box ("4:15 pm"). */
export async function pickTimeBeside(page: Page, list: Locator, time: string): Promise<void> {
	await list.locator('.select2-selection').click();
	// The other time's list stays on the page once it was open: the row is looked for in this one's own.
	await list.locator('.select2-results__option', { hasText: new RegExp(`^\\s*${time}`) }).click();
	await expect(list.locator('.select2-selection__rendered')).toContainText(time);
}

/** Picks a first and a last day in one box: two clicks in its calendar, which then shuts. */
export async function pickRange(page: Page, box: Locator, from: string, to: string, limits = true): Promise<void> {
	await openCalendar(page, box, limits);
	await (await dayCell(page, from)).locator('.custom-day').click();
	await (await dayCell(page, to)).locator('.custom-day').click();
	await expect(calendar(page)).toHaveCount(0);
	await expect(box).toHaveText(shownRange(from, to));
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

/**
 * The same for a box for a from and an until, which is no input: a day that can't be is made to look like one that can
 * and pressed, and the box is made to say another range.
 */
export async function tamperRange(page: Page, box: Locator, shut: string | null, says: string): Promise<void> {
	const shown = ((await box.textContent()) ?? '').trim();
	if (shut) {
		await openCalendar(page, box);
		const place = await dayCell(page, shut);
		// On the last day of a month tomorrow is on the next page, which can't be opened: nothing there to press.
		if (await place.locator('.custom-day').count()) {
			await expect(place).toHaveClass(/disabled/);
			await place.evaluate((cell) => {
				for (const part of [cell, ...cell.querySelectorAll('*')]) {
					part.classList.remove('disabled', 'pe-none', 'text-muted');
					part.removeAttribute('aria-disabled');
				}
			});
			await place.locator('.custom-day').click();
		}
		await page.keyboard.press('Escape');
		await expect(calendar(page)).toHaveCount(0);
		await expect(box).toHaveText(shown);
	}
	await box.evaluate((link, typed) => {
		const texts = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
		while (texts.nextNode()) if (texts.currentNode.nodeValue?.trim()) texts.currentNode.nodeValue = typed;
	}, says);
	await expect(box).toHaveText(says);
	// Days of two different years are the longest words it can have: they go on a second line before they are cut.
	expect(await box.evaluate((link) => link.scrollWidth - link.clientWidth)).toBeLessThanOrEqual(0);
}
