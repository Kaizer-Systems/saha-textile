// The calendar's own words are marked for $localize, which the shop loads in main.ts.
import '@angular/localize/init';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbDatepickerI18n } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, describe, expect, it } from 'vitest';

import { ACTIVE_LOCALE } from '@core/i18n/active-locale';

import { CalendarWords } from './calendar-words';
import { DayBox } from './day-box';

/** The shop's day (date rules, 26 Dec 2026): picked from its calendar, never typed. */
@Component({
	selector: 'app-day-box-host',
	imports: [DayBox],
	template: `
		<app-day-box
			boxId="gc_day"
			[first]="first()"
			[last]="last()"
			[ahead]="ahead()"
			[(value)]="day"
		/>
	`,
})
class Host {
	readonly day = signal('2026-12-27');
	readonly first = signal('2026-12-26');
	readonly last = signal('2027-02-10');
	readonly ahead = signal<number | null>(null);
}

const words = {
	day_pick: 'Pick a day',
	day_limits: 'You can pick a day from {{from}} to {{to}}.',
	day_limits_ahead: 'You can pick a day from {{from}} to {{to}}, up to {{days}} days ahead.',
};
let drawn: HTMLElement | null = null;

const render = async (locale = 'en', day?: string) => {
	TestBed.configureTestingModule({
		imports: [
			Host,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [{ provide: ACTIVE_LOCALE, useValue: locale }],
	});
	const fixture = TestBed.createComponent(Host);
	if (day !== undefined) fixture.componentInstance.day.set(day);
	drawn = fixture.nativeElement as HTMLElement;
	// The focus only moves inside a page.
	document.body.append(drawn);
	const settle = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await settle();
	const root = drawn;
	const box = root.querySelector('input') as HTMLInputElement;
	const cell = (n: number) =>
		[...root.querySelectorAll<HTMLElement>('.ngb-dp-day')].find((one) => one.textContent?.trim() === String(n));
	const press = (key: string) => {
		const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
		box.dispatchEvent(event);
		return event.defaultPrevented;
	};
	return { page: fixture.componentInstance, root, box, cell, press, settle };
};

afterEach(() => drawn?.remove());

describe('the shop’s day box', () => {
	it('shows its day in words, and draws no calendar until it is opened', async () => {
		const { root, box } = await render();
		expect(box.value).toBe('Sun, 27 Dec 2026');
		expect([box.id, box.readOnly]).toEqual(['gc_day', true]);
		expect(root.querySelector('ngb-datepicker')).toBeNull();
	});

	it('opens on the day’s month, says the limits, and takes the day pressed', async () => {
		const { page, root, box, cell, settle } = await render();
		box.click();
		await settle();
		expect(root.querySelector('.ngb-dp-month-name')?.textContent).toContain('December 2026');
		expect(root.textContent).toContain('You can pick a day from Sat, 26 Dec 2026 to Wed, 10 Feb 2027.');
		expect(cell(27)?.querySelector('.day-box-day')?.classList).toContain('on');
		// The day before the first can't be: it is grey, and pressing it changes nothing.
		expect(cell(25)?.querySelector('.day-box-day')?.classList).toContain('off');
		cell(25)?.click();
		await settle();
		expect(page.day()).toBe('2026-12-27');
		cell(31)?.click();
		await settle();
		expect(page.day()).toBe('2026-12-31');
		expect(box.value).toBe('Thu, 31 Dec 2026');
		expect(root.querySelector('ngb-datepicker')).toBeNull();
		expect(document.activeElement).toBe(box);
	});

	it('says how many days ahead the last one is, where that is what limits it', async () => {
		const { page, root, box, settle } = await render();
		page.last.set('2027-03-26');
		page.ahead.set(90);
		box.click();
		await settle();
		expect(root.textContent).toContain(
			'You can pick a day from Sat, 26 Dec 2026 to Fri, 26 Mar 2027, up to 90 days ahead.',
		);
	});

	it('is empty before a day is picked, and opens on the first month that has one', async () => {
		const { root, box, settle } = await render('en', '');
		expect([box.value, box.placeholder]).toEqual(['', 'Pick a day']);
		box.click();
		await settle();
		expect(root.querySelector('.ngb-dp-month-name')?.textContent).toContain('December 2026');
		expect(root.querySelector('.day-box-day.on')).toBeNull();
	});

	it('opens from the keyboard with the focus on its day; other keys do nothing', async () => {
		const { root, press, settle } = await render();
		expect(press('5')).toBe(false);
		await settle();
		expect(root.querySelector('ngb-datepicker')).toBeNull();
		for (const key of ['ArrowDown', 'Enter', ' ']) {
			expect(press(key)).toBe(true);
			await settle();
			expect(document.activeElement?.textContent?.trim()).toBe('27');
			press('Escape');
			root.querySelector('input')?.click();
			document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
			await settle();
			expect(root.querySelector('ngb-datepicker')).toBeNull();
		}
	});

	it('stays shut when it was shut again before its calendar was drawn', async () => {
		const { root, press, settle } = await render();
		press('Enter');
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		await settle();
		expect(root.querySelector('ngb-datepicker')).toBeNull();
	});

	it('takes nothing typed into it, also with its lock taken off in the page', async () => {
		const { page, box, settle } = await render();
		box.readOnly = false;
		box.value = '2062-12-26';
		for (const name of ['input', 'change', 'blur']) box.dispatchEvent(new Event(name, { bubbles: true }));
		await settle();
		expect(page.day()).toBe('2026-12-27');
	});

	it('writes Bengali months and weekdays with English digits on a বাংলা page', async () => {
		const { box } = await render('bn');
		expect(box.value).toBe('রবি, 27 ডিসেম্বর, 2026');
	});
});

describe('the calendar’s words', () => {
	const wordsIn = (locale: string): CalendarWords => {
		TestBed.configureTestingModule({
			providers: [
				CalendarWords,
				{ provide: NgbDatepickerI18n, useExisting: CalendarWords },
				{ provide: ACTIVE_LOCALE, useValue: locale },
			],
		});
		return TestBed.inject(CalendarWords);
	};

	it('names weekdays, months and a day read out', () => {
		const english = wordsIn('en');
		expect([english.getWeekdayLabel(1), english.getWeekdayLabel(7)]).toEqual(['Mon', 'Sun']);
		expect([english.getMonthShortName(12), english.getMonthFullName(2)]).toEqual(['Dec', 'February']);
		expect(english.getDayAriaLabel({ year: 2026, month: 12, day: 27 })).toBe('Sunday, 27 December 2026');
	});

	it('names them in Bengali too', () => {
		const bengali = wordsIn('bn');
		expect([bengali.getWeekdayLabel(1), bengali.getMonthFullName(12)]).toEqual(['সোম', 'ডিসেম্বর']);
		expect(bengali.getDayAriaLabel({ year: 2026, month: 12, day: 27 })).toBe('রবিবার, 27 ডিসেম্বর, 2026');
	});
});
