// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbDate, type NgbDropdown } from '@ng-bootstrap/ng-bootstrap';
import { NEVER, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';

import { SeasonPicker } from './season-picker';

import type { DateBoundsView, GiftCardSeason } from '@saha-textile/contracts';

/** "First in the shop" (picture gd-season): the range calendar, Every year, Clear and Done. */

/** Plans go twelve months ahead of 26 December 2026. */
const YEAR_AHEAD: Partial<DateBoundsView> = {
	meaning: 'validity',
	last: { on: '2027-12-26', why: 'beyond_horizon' },
};
const WORDS = { date_why_beyond_horizon: 'past the horizon', date_refused_beyond_horizon: '{{sent}} is too far ahead' };
const LIMITS = dayLimits('2026-12-26', YEAR_AHEAD).provider;

function render(value: GiftCardSeason | null = null, limits: object = LIMITS) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			SeasonPicker,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [limits as typeof LIMITS],
	});
	const fixture = TestBed.createComponent(SeasonPicker);
	fixture.componentRef.setInput('value', value);
	fixture.detectChanges();
	const picker = fixture.componentInstance;
	const emitted: (GiftCardSeason | null)[] = [];
	picker.changed.subscribe((season) => emitted.push(season));
	const dropdown = { close: vi.fn() } as unknown as NgbDropdown;
	return { fixture, picker, emitted, dropdown, el: fixture.nativeElement as HTMLElement };
}

const day = (year: number, month: number, date: number) => new NgbDate(year, month, date);

describe('the season picker', () => {
	it('shows the window kept, or asks for one', () => {
		expect(render().el.querySelector('#gd_season_anchor')?.textContent).toContain('gd_season_pick');
		const kept = render({ from: '2026-09-15', to: '2026-10-25', everyYear: true });
		expect(kept.picker.label()).toBe('gc_season_every_year');
		expect(kept.el.querySelector('#gd_season_anchor')?.textContent).toContain('gc_season_every_year');
	});

	it('opens on the window kept, else empty with Every year on', () => {
		const { picker } = render({ from: '2026-09-15', to: '2026-10-25', everyYear: false });
		picker.opened(false);
		expect(picker.fromDate()).toBeNull();
		picker.opened(true);
		expect(picker.fromDate()).toEqual(day(2026, 9, 15));
		expect(picker.toDate()).toEqual(day(2026, 10, 25));
		expect(picker.everyYear()).toBe(false);
		expect(picker.picking()).toBe('15 Sept 2026 → 25 Oct 2026');
		const empty = render().picker;
		empty.opened(true);
		expect(empty.fromDate()).toBeNull();
		expect(empty.everyYear()).toBe(true);
		expect(empty.picking()).toBe('');
	});

	it('picks the first day, then the last; a day before the first starts again', () => {
		const { picker } = render();
		picker.onDateSelection(day(2026, 9, 15));
		expect(picker.picking()).toBe('15 Sept 2026 → …');
		expect(picker.help()).toBe('gd_season_help_empty');
		picker.onDateSelection(day(2026, 9, 1));
		expect(picker.fromDate()).toEqual(day(2026, 9, 1));
		picker.onDateSelection(day(2026, 10, 25));
		expect(picker.toDate()).toEqual(day(2026, 10, 25));
		expect(picker.help()).toBe('gd_season_help');
		picker.onDateSelection(day(2026, 11, 1));
		expect(picker.fromDate()).toEqual(day(2026, 11, 1));
		expect(picker.toDate()).toBeNull();
	});

	it('shades the days between, and those under the pointer while picking', () => {
		const { picker } = render();
		expect(picker.isRange(day(2026, 9, 20))).toBe(false);
		picker.onDateSelection(day(2026, 9, 15));
		picker.hoveredDate.set(day(2026, 9, 25));
		expect(picker.isHovered(day(2026, 9, 20))).toBe(true);
		expect(picker.isHovered(day(2026, 9, 26))).toBe(false);
		expect(picker.isRange(day(2026, 9, 20))).toBe(true);
		expect(picker.isRange(day(2026, 9, 15))).toBe(true);
		picker.onDateSelection(day(2026, 10, 25));
		expect(picker.isHovered(day(2026, 9, 20))).toBe(false);
		expect(picker.isInside(day(2026, 10, 1))).toBe(true);
		expect(picker.isRange(day(2026, 10, 25))).toBe(true);
		expect(picker.isRange(day(2026, 11, 2))).toBe(false);
	});

	it('keeps a whole window with Every year on Done, ignores half of one, and clears', () => {
		const { picker, emitted, dropdown } = render();
		picker.opened(true);
		picker.onDateSelection(day(2026, 9, 15));
		picker.done(dropdown);
		expect(emitted).toEqual([]);
		picker.onDateSelection(day(2026, 10, 25));
		picker.everyYear.set(false);
		picker.done(dropdown);
		expect(emitted).toEqual([{ from: '2026-09-15', to: '2026-10-25', everyYear: false }]);
		picker.clear(dropdown);
		expect(emitted.at(-1)).toBeNull();
		expect(picker.fromDate()).toBeNull();
		expect(dropdown.close).toHaveBeenCalledTimes(3);
	});

	/** The menu as a person opens it, and the cell of a day in its calendar. */
	async function open(value: GiftCardSeason | null, limits?: object) {
		const made = render(value, limits);
		const settled = async () => (await made.fixture.whenStable(), made.fixture.detectChanges());
		(made.el.querySelector('#gd_season_anchor') as HTMLElement).click();
		await settled();
		const cell = (date: number) =>
			[...made.el.querySelectorAll('.custom-day')].find((one) => one.textContent?.trim() === String(date));
		const button = made.el.querySelector('#gd_season_done') as HTMLButtonElement;
		return { ...made, settled, cell, button, text: () => made.el.textContent ?? '' };
	}
	const december = { from: '2027-12-20', to: '2027-12-24', everyYear: false };

	it('greys the days past the planning horizon for a season of one year, and says why', async () => {
		const { picker, el, cell, button, settled, text } = await open(december);
		expect(text()).toContain('date_line_ending');
		expect(cell(26)?.classList).not.toContain('text-muted');
		expect(cell(27)?.classList).toContain('text-muted');
		expect(cell(27)?.parentElement?.title).toContain('past the horizon');
		(cell(20) as HTMLElement).click();
		await settled();
		expect(button.disabled).toBe(false);
		// The day pressed all the same, by a page changed by hand.
		picker.onDateSelection(day(2027, 12, 27));
		expect([picker.fromDate(), picker.toDate()]).toEqual([day(2027, 12, 20), null]);
		// One that comes back every year is made of days and months.
		picker.everyYear.set(true);
		await settled();
		expect(cell(27)?.classList).not.toContain('text-muted');
		expect(text()).not.toContain('date_line_ending');
		expect(el.querySelector('#gd_season_refused')).toBeNull();
	});

	it('takes no season of one year whose days lie too far ahead, however they got there', async () => {
		const { picker, el, button, dropdown, emitted, settled } = await open(null);
		picker.onDateSelection(day(2027, 12, 20));
		picker.onDateSelection(day(2028, 1, 10));
		await settled();
		expect(button.disabled).toBe(false);
		picker.everyYear.set(false);
		await settled();
		expect(el.querySelector('#gd_season_refused')?.textContent).toContain('is too far ahead');
		expect(button.disabled).toBe(true);
		// The button made to work again in the page's own HTML.
		button.disabled = false;
		button.click();
		picker.done(dropdown);
		expect(emitted).toEqual([]);
		expect(dropdown.close).not.toHaveBeenCalled();
	});

	it('leaves a season saved long ago as it is, and judges one that was for every year', async () => {
		const far = { from: '2062-10-01', to: '2062-10-30' };
		const kept = await open({ ...far, everyYear: false });
		expect(kept.button.disabled).toBe(false);
		const yearly = await open({ ...far, everyYear: true });
		expect(yearly.button.disabled).toBe(false);
		yearly.picker.everyYear.set(false);
		await yearly.settled();
		expect(yearly.button.disabled).toBe(true);
	});

	it('waits for the limits, and leaves the days to the API when they can’t be read', async () => {
		const bounds = (answer: unknown) => ({ provide: DateRulesGateway, useValue: { bounds: () => answer } });
		const waiting = await open(december, bounds(NEVER));
		expect(waiting.text()).toContain('date_line_reading');
		expect(waiting.button.disabled).toBe(true);
		const unread = await open(december, bounds(throwError(() => new Error('down'))));
		expect(unread.text()).toContain('date_line_unread');
		expect(unread.button.disabled).toBe(false);
	});
});
