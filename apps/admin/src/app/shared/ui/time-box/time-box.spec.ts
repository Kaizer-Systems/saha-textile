import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TimeBox } from './time-box';
import { pickRow, timeIn } from './time-box.testing';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

/** A time of day picked from the theme's own dropdown, never typed (date rules, rulings 30 and 31). */

@Component({
	selector: 'app-form',
	template: `
		<app-time-box
			boxId="at"
			[label]="label"
			[exact]="exact()"
			[after]="after()"
			[disabled]="off()"
			[(value)]="time"
		/>
	`,
	imports: [TimeBox],
})
class Form {
	readonly label = 'From';
	readonly time = signal('');
	readonly exact = signal(false);
	readonly after = signal('');
	readonly off = signal(false);
}

beforeEach(() => {
	vi.useFakeTimers();
	// jsdom lays nothing out, so it has no innerText; the theme's list looks for its row by it as it opens.
	Object.defineProperty(HTMLElement.prototype, 'innerText', {
		configurable: true,
		get(this: HTMLElement) {
			return this.textContent;
		},
	});
});
afterEach(() => {
	TestBed.resetTestingModule();
	vi.useRealTimers();
	Reflect.deleteProperty(HTMLElement.prototype, 'innerText');
});

function setup(with_: { time?: string; exact?: boolean; after?: string } = {}, language: 'en' | 'bn' = 'en') {
	TestBed.configureTestingModule({
		imports: [
			Form,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: language },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(Form);
	const form = fixture.componentInstance;
	form.time.set(with_.time ?? '');
	form.exact.set(with_.exact ?? false);
	form.after.set(with_.after ?? '');
	const page = fixture.nativeElement as HTMLElement;
	const draw = () => {
		vi.advanceTimersByTime(1);
		fixture.detectChanges();
	};
	draw();
	const find = (selector: string) => page.querySelector(selector) as HTMLElement;
	/** The rows of an open list, opened by a click as anyone does. */
	const rows = (list: string) => {
		if (!find(`${list} .select2-container--open`)) find(`${list} .selection`).click();
		draw();
		return [...page.querySelectorAll<HTMLElement>(`${list} li[role=option]`)];
	};
	const click = (list: string, text: string) => {
		rows(list)
			.find((row) => row.textContent?.trim() === text)
			?.click();
		draw();
	};
	const shown = (list: string) => find(`${list} .select2-selection__rendered`)?.textContent?.trim();
	return { form, page, draw, find, rows, click, shown };
}

describe('a time in steps of a quarter hour', () => {
	it('is picked from every quarter hour of the day, in the words of a clock, and holds nothing until then', () => {
		const { form, page, find, rows, click, shown } = setup();
		expect(page.querySelector('input[type=time]')).toBeNull();
		expect(find('#at .selection').title).toBe('From');
		const all = rows('#at').map((row) => row.textContent?.trim());
		expect([all.length, all[0], all[1], all[42], all.at(-1)]).toEqual([
			96,
			'12:00 am',
			'12:15 am',
			'10:30 am',
			'11:45 pm',
		]);
		expect(form.time()).toBe('');
		click('#at', '10:30 am');
		expect([form.time(), shown('#at'), timeIn(find('#at'))]).toEqual(['10:30', '10:30 am', '10:30']);
	});

	it('begins a step after the time it comes after', () => {
		const { form, rows, click } = setup({ after: '10:30' });
		expect(rows('#at')[0]?.textContent?.trim()).toBe('10:45 am');
		click('#at', '8:30 pm');
		expect(form.time()).toBe('20:30');
	});

	it('keeps a time typed long ago that is on no quarter hour, and one that is now too early, in their places', () => {
		const odd = setup({ time: '10:07' });
		expect(odd.shown('#at')).toBe('10:07 am');
		const at = odd.rows('#at').map((row) => row.textContent?.trim());
		expect(at.slice(39, 43)).toEqual(['9:45 am', '10:00 am', '10:07 am', '10:15 am']);
		TestBed.resetTestingModule();
		const early = setup({ time: '09:00', after: '10:30' });
		expect(early.shown('#at')).toBe('9:00 am');
		expect(
			early
				.rows('#at')
				.slice(0, 2)
				.map((row) => row.textContent?.trim()),
		).toEqual(['9:00 am', '10:45 am']);
	});

	it('takes no time that is not one of its own rows, whatever the page was made to say', () => {
		const { form, draw, find } = setup({ time: '11:00', after: '10:30' });
		for (const time of ['10:15', '10:52', '99:99', '', null]) pickRow(find('#at'), time);
		draw();
		expect(form.time()).toBe('11:00');
	});

	it('opens no list while it is off', () => {
		const { form, draw, find, page } = setup({ time: '11:00' });
		find('#at .selection').click();
		draw();
		expect(page.querySelector('.select2-container--open')).not.toBeNull();
		find('#at .selection').click();
		form.off.set(true);
		draw();
		find('#at .selection').click();
		draw();
		expect(page.querySelector('.select2-container--open')).toBeNull();
	});
});

describe('a time to the minute', () => {
	it('is the hour and the minute beside each other; the minute waits for its hour', () => {
		const { form, find, rows, click, shown } = setup({ exact: true });
		expect([find('#at .selection').title, find('#at_minute .selection').title]).toEqual([
			'From: hour',
			'From: minute',
		]);
		expect(shown('#at')).toBe('—');
		pickRow(find('#at_minute'), '42');
		expect(form.time()).toBe('');
		const hours = rows('#at').map((row) => row.textContent?.trim());
		expect([hours.length, hours[0], hours[1], hours[11], hours.at(-1)]).toEqual([
			25,
			'—',
			'12 am',
			'10 am',
			'11 pm',
		]);
		click('#at', '7 pm');
		expect([form.time(), timeIn(find('#at'))]).toEqual(['19:00', '19:00']);
		expect(rows('#at_minute')).toHaveLength(60);
		click('#at_minute', '42');
		expect([form.time(), shown('#at'), shown('#at_minute')]).toEqual(['19:42', '7 pm', '42']);
		// Another hour keeps the minute.
		click('#at', '6 pm');
		expect(form.time()).toBe('18:42');
	});

	it('is emptied by the first row, and takes no hour or minute there isn’t', () => {
		const { form, draw, find, click } = setup({ exact: true, time: '10:07' });
		pickRow(find('#at'), '24');
		pickRow(find('#at_minute'), '60');
		draw();
		expect(form.time()).toBe('10:07');
		click('#at', '—');
		expect([form.time(), timeIn(find('#at'))]).toEqual(['', ':']);
	});

	it('says its two lists in Bengali', () => {
		const { find } = setup({ exact: true }, 'bn');
		expect([find('#at .selection').title, find('#at_minute .selection').title]).toEqual([
			'From: ঘণ্টা',
			'From: মিনিট',
		]);
	});
});
