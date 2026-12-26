import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { Calendar, weeksOf } from './calendar';
import { TimeList } from './time-list';

const NO_LIMITS = { first: null, last: null };

function calendar(inputs: Record<string, unknown> = {}) {
	TestBed.resetTestingModule();
	const fixture = TestBed.createComponent(Calendar);
	const all = { days: [], limits: NO_LIMITS, today: '2026-12-26', ...inputs };
	for (const [name, value] of Object.entries(all)) fixture.componentRef.setInput(name, value);
	const picked: string[] = [];
	const told: string[] = [];
	fixture.componentInstance.picked.subscribe((day) => picked.push(day));
	fixture.componentInstance.told.subscribe((why) => why && told.push(why));
	const page = fixture.nativeElement as HTMLElement;
	document.body.append(page);
	fixture.detectChanges();
	const button = (name: string) =>
		[...page.querySelectorAll('button')].find(
			(b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
		) as HTMLButtonElement;
	const click = (name: string) => {
		button(name).click();
		fixture.detectChanges();
	};
	const key = async (name: string, shiftKey = false) => {
		const on = page.querySelector('[data-day][tabindex="0"]') as HTMLElement;
		const e = new KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true });
		on.dispatchEvent(e);
		fixture.detectChanges();
		await Promise.resolve();
		return { at: (document.activeElement as HTMLElement).dataset['day'], used: e.defaultPrevented };
	};
	const heads = () => [...page.querySelectorAll('.tabsr button')].map((b) => b.textContent?.trim()).join(' ');
	return { fixture, page, picked, told, button, click, key, heads };
}

describe('the console’s calendar', () => {
	afterEach(() => {
		document.body.replaceChildren();
		vi.unstubAllEnvs();
	});

	it.each(['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe'])(
		'lays out the same weeks on a computer in %s',
		(zone) => {
			vi.stubEnv('TZ', zone);
			const december = weeksOf('2026-12');
			expect(december).toHaveLength(5);
			expect(december[0]).toEqual([
				null,
				'2026-12-01',
				'2026-12-02',
				'2026-12-03',
				'2026-12-04',
				'2026-12-05',
				'2026-12-06',
			]);
			expect(december[4]).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', null, null, null]);
			expect(weeksOf('2028-02').flat().filter(Boolean)).toHaveLength(29);
			// February 2027 fills four weeks to the day.
			expect(weeksOf('2027-02')).toHaveLength(4);
		},
	);

	it('moves by the day, the week, the month and the year from the keyboard, and picks', async () => {
		const { key, page, picked, heads } = calendar();
		expect(await key('ArrowRight')).toEqual({ at: '2026-12-27', used: true });
		expect((await key('ArrowLeft')).at).toBe('2026-12-26');
		expect((await key('ArrowDown')).at).toBe('2027-01-02');
		expect(heads()).toBe('January 2027');
		expect((await key('ArrowUp')).at).toBe('2026-12-26');
		expect((await key('Home')).at).toBe('2026-12-21');
		expect((await key('End')).at).toBe('2026-12-27');
		expect((await key('PageDown')).at).toBe('2027-01-27');
		expect((await key('PageUp')).at).toBe('2026-12-27');
		expect((await key('PageDown', true)).at).toBe('2027-12-27');
		expect((await key('PageUp', true)).at).toBe('2026-12-27');
		expect((await key('Tab')).used).toBe(false);
		(page.querySelector('[data-day="2026-12-27"]') as HTMLElement).click();
		expect(picked).toEqual(['2026-12-27']);
	});

	it('goes no further than the months that hold a day to choose, and says why', async () => {
		const { key, told, button, page, picked } = calendar({ limits: { first: '2026-12-26', last: '2026-12-31' } });
		expect(button('Earlier month').disabled).toBe(true);
		expect(button('Later month').disabled).toBe(true);
		await key('PageDown');
		expect(told).toEqual(['Tue, 26 Jan 2027: Not after Thu, 31 Dec 2026.']);
		// A grey day takes the focus, so that the keyboard hears why too.
		expect((await key('ArrowLeft')).at).toBe('2026-12-25');
		const grey = page.querySelector('[data-day="2026-12-25"]') as HTMLElement;
		expect(grey.dataset['tip']).toBe('Not before Sat, 26 Dec 2026.');
		grey.click();
		expect(told[1]).toBe('Fri, 25 Dec 2026: Not before Sat, 26 Dec 2026.');
		expect(picked).toEqual([]);
	});

	it('turns its months and opens the month and the year list', () => {
		const { click, heads, button, page } = calendar({ days: ['2028-02-29'], months: 2 });
		expect(heads()).toBe('February 2028');
		expect(page.textContent).toContain('March 2028');
		click('Later month');
		expect(heads()).toBe('March 2028');
		click('Earlier month');
		click('February');
		expect(button('February').getAttribute('aria-expanded')).toBe('true');
		click('Nov');
		expect(heads()).toBe('November 2028');
		click('2028');
		expect(button('2021').disabled).toBe(false);
		click('Later years');
		expect(button('2033')).toBeDefined();
		click('Earlier years');
		click('2027');
		expect(heads()).toBe('November 2027');
		// Pressed twice a list closes again.
		click('November');
		click('November');
		expect(page.querySelectorAll('[role="grid"]')).toHaveLength(2);
	});

	it('greys the months and years without a day to choose, and lands on the nearest that has one', () => {
		const { click, button, heads } = calendar({ limits: { first: '2026-11-15', last: '2027-02-10' } });
		click('December');
		expect(button('Oct').disabled).toBe(true);
		expect(button('Nov').disabled).toBe(false);
		click('2026');
		expect(button('2025').disabled).toBe(true);
		expect(button('2028').disabled).toBe(true);
		expect(button('Earlier years').disabled).toBe(true);
		expect(button('Later years').disabled).toBe(true);
		click('2027');
		expect(heads()).toBe('February 2027');
	});

	it('shows two months that hold days to choose where it can', () => {
		const shown = (limits: unknown) => {
			const { page } = calendar({ limits, months: 2 });
			return [...page.querySelectorAll('.mn')].map((m) => m.textContent);
		};
		expect(shown(NO_LIMITS)).toEqual(['December 2026', 'January 2027']);
		expect(shown({ first: null, last: '2026-12-26' })).toEqual(['November 2026', 'December 2026']);
		expect(shown({ first: '2026-12-26', last: '2026-12-31' })).toEqual(['December 2026', 'January 2027']);
	});

	it('stands on the last day offered when today lies after it', () => {
		const { page } = calendar({ limits: { first: null, last: '2026-12-20' } });
		expect((page.querySelector('[data-day][tabindex="0"]') as HTMLElement).dataset['day']).toBe('2026-12-20');
	});

	it('stands on the first day offered when today lies before it', () => {
		const { page } = calendar({ limits: { first: '2027-01-04', last: null } });
		expect((page.querySelector('[data-day][tabindex="0"]') as HTMLElement).dataset['day']).toBe('2027-01-04');
	});
});

describe('the console’s time list', () => {
	afterEach(() => document.body.replaceChildren());

	function list(inputs: Record<string, unknown>) {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(TimeList);
		for (const [name, value] of Object.entries({ id: 'x', label: 'From', ...inputs }))
			fixture.componentRef.setInput(name, value);
		fixture.componentInstance.picked.subscribe((time) => fixture.componentRef.setInput('value', time));
		fixture.detectChanges();
		const rows = fixture.nativeElement.querySelector('.rows') as HTMLElement;
		const key = (name: string) => {
			const e = new KeyboardEvent('keydown', { key: name, cancelable: true });
			rows.dispatchEvent(e);
			fixture.detectChanges();
			return e.defaultPrevented ? rows.querySelector('.on')?.id : null;
		};
		return { rows, key };
	}

	it('holds a day’s quarter hours, and moves by a row, an hour and to the ends', () => {
		const { rows, key } = list({ value: '10:00' });
		expect(rows.children).toHaveLength(96);
		expect(rows.getAttribute('aria-activedescendant')).toBe('x-10:00');
		expect(key('ArrowDown')).toBe('x-10:15');
		expect(key('ArrowUp')).toBe('x-10:00');
		expect(key('PageDown')).toBe('x-11:00');
		expect(key('PageUp')).toBe('x-10:00');
		expect(key('Home')).toBe('x-00:00');
		expect(key('ArrowUp')).toBe('x-00:00');
		expect(key('End')).toBe('x-23:45');
		expect(key('ArrowDown')).toBe('x-23:45');
		expect(key('Enter')).toBeNull();
	});

	it('closes a list of ends with the end of the day', () => {
		const { rows, key } = list({ value: '23:45', ends: true });
		expect(rows.children[0]?.textContent?.trim()).toBe('00:15');
		expect(rows.lastElementChild?.textContent).toContain('day’s end');
		expect(key('ArrowDown')).toBe('x-24:00');
	});

	it('shows a time that is not one of its rows as none chosen', () => {
		const { rows } = list({ value: '10:07' });
		expect(rows.querySelector('.on')).toBeNull();
	});
});
