// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { ApplicationRef, Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { By } from '@angular/platform-browser';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbDatepicker, NgbDropdown, NgbDropdownMenu, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2 } from 'ng-select2-component';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { setDateLanguage } from '@core/i18n/date-language';

import { DateBox, type DateRowNote } from './date-box';
import { DateBoxI18n, dayShown } from './date-box-i18n';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

import type { DateBoundsView, DateFieldId, DateGrain, DateLimit } from '@saha-textile/contracts';

/**
 * No field of today's list is a month or a year; the accounts' and payroll's own will be. One is lent the grain, so the
 * box is tried with it.
 */
const lent = vi.hoisted((): { grain: DateGrain | null } => ({ grain: null }));
vi.mock('@saha-textile/core-domain/date-rules', async (original) => {
	const real = await original<typeof import('@saha-textile/core-domain/date-rules')>();
	return {
		...real,
		dateFieldOf: (id: DateFieldId) => ({ ...real.dateFieldOf(id), ...(lent.grain ? { grain: lent.grain } : {}) }),
	};
});

/** Friday 8 May 2026, 10:25 in India. */
const NOW = new Date('2026-05-08T04:55:00.000Z');

/** What the API answers for "Shipped on" of an order placed on Monday 4 May. */
const shippedOn = (over: Partial<DateBoundsView> = {}): DateBoundsView => ({
	field: 'order.shippedOn',
	meaning: 'event',
	grain: 'day',
	first: { on: '2026-05-04', why: 'before_event', event: 'order' },
	last: { on: '2026-05-08', why: 'after_today' },
	shut: [],
	posts: [],
	asOf: NOW.toISOString(),
	today: '2026-05-08',
	horizonMonths: 12,
	staffBackDays: null,
	opensOn: '2026-05-08',
	...over,
});
const planned = (over: Partial<DateBoundsView> = {}): DateBoundsView =>
	shippedOn({
		field: 'saleEvent.startsAt',
		meaning: 'plan',
		grain: 'moment',
		first: { on: NOW.toISOString(), why: 'before_now', stillFrom: '2026-05-08T03:55:00.000Z' },
		last: { on: '2027-05-08T18:29:59.999Z', why: 'beyond_horizon' },
		...over,
	});

let answers: Subject<DateBoundsView>[];
let asked: unknown[];

beforeEach(() => {
	vi.useFakeTimers({ now: NOW });
	answers = [];
	asked = [];
});
afterEach(() => {
	TestBed.resetTestingModule();
	setDateLanguage('en');
	lent.grain = null;
	vi.useRealTimers();
});

const testing = (imports: unknown[] = [], language: 'en' | 'bn' = 'en') => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			DateBox,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: language },
				preloadLangs: true,
			}),
			...(imports as []),
		],
		providers: [
			{
				provide: DateRulesGateway,
				useValue: {
					bounds: (query: unknown) => {
						asked.push(query);
						const answer = new Subject<DateBoundsView>();
						answers.push(answer);
						return answer;
					},
				},
			},
		],
	});
};

function setup(inputs: Record<string, unknown> = {}, language: 'en' | 'bn' = 'en') {
	testing([], language);
	setDateLanguage(language);
	const fixture = TestBed.createComponent(DateBox);
	for (const [key, value] of Object.entries({ field: 'order.shippedOn', boxId: 'ship_on', ...inputs }))
		fixture.componentRef.setInput(key, value);
	document.body.append(fixture.nativeElement);
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	const box = root.querySelector('input') as HTMLInputElement;
	const menu = () => document.querySelector('[ngbdropdownmenu]') as HTMLElement;
	const draw = () => fixture.detectChanges();
	const click = (target: Element | null | undefined) => {
		(target as HTMLElement).click();
		draw();
	};
	return {
		fixture,
		root,
		box,
		menu,
		draw,
		click,
		value: () => fixture.componentInstance.value(),
		opener: () => root.querySelector('button[title="Open the calendar"]') as HTMLButtonElement,
		answer: (view: DateBoundsView, index = answers.length - 1) => {
			answers[index]?.next(view);
			draw();
		},
		key: (key: string, on: HTMLElement = box) => {
			const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
			on.dispatchEvent(event);
			draw();
			TestBed.tick();
			return event;
		},
		note: () => root.querySelector('[id$="_note"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
		quick: () =>
			[...menu().querySelectorAll('[ngbdropdownitem]')].map((row) =>
				(row.textContent as string).replace(/\s+/g, ' ').trim(),
			),
		line: () => menu().querySelector('.help-text')?.textContent?.replace(/\s+/g, ' ').trim(),
		day: (label: string) =>
			[...menu().querySelectorAll<HTMLElement>('.ngb-dp-day')].find((cell) =>
				cell.getAttribute('aria-label')?.startsWith(label),
			) as HTMLElement,
	};
}

describe('a day in a form', () => {
	it('is a text box until it is opened: nothing is asked and no calendar is drawn', () => {
		const { box, menu, root } = setup({
			value: '2026-05-08',
			saved: '2026-05-08',
			required: true,
		});
		expect(box.value).toBe('Fri, 8 May 2026');
		expect(box.id).toBe('ship_on');
		expect(asked).toEqual([]);
		expect(menu().querySelector('ngb-datepicker')).toBeNull();
		// A date that must be there has nothing to clear it with.
		expect(root.querySelector('[title="Clear"]')).toBeNull();
	});

	it('opens on the limits: the quick days, one line, and grey days that say why', () => {
		const { opener, click, answer, quick, line, day, menu } = setup({ record: 'ord_1' });
		click(opener());
		expect(asked).toEqual([{ field: 'order.shippedOn', record: 'ord_1' }]);
		// Until the answer no day can be taken.
		expect(line()).toBe('Checking which days can be chosen…');
		expect(day('Fri, 8 May 2026').classList).toContain('disabled');
		answer(shippedOn());
		expect(quick()).toEqual(['Today Fri, 8 May', 'Order day Mon, 4 May']);
		expect(line()).toBe('4 May – 8 May 2026: from the order day to today.');
		expect(day('Fri, 8 May 2026').classList).not.toContain('disabled');
		// The calendar goes no further than the days that work, so a shut one here is a locked month's.
		expect(menu().querySelector('ngb-datepicker')).not.toBeNull();
	});

	it('takes a day from the calendar or a quick row, and closes', () => {
		const { opener, click, answer, day, menu, value, box, root } = setup();
		expect(box.placeholder).toBe('Pick a date');
		click(opener());
		answer(shippedOn());
		click(day('Tue, 5 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-05');
		expect(box.value).toBe('Tue, 5 May 2026');
		expect(menu().querySelector('ngb-datepicker')).toBeNull();
		expect(document.activeElement).toBe(opener());

		click(box);
		answer(shippedOn());
		expect(day('Tue, 5 May 2026').querySelector('.range')).not.toBeNull();
		expect((menu().querySelector('input') as HTMLInputElement).value).toBe('5 May 2026');
		// The same day again only closes it.
		click(day('Tue, 5 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-05');
		click(box);
		answer(shippedOn());
		click(menu().querySelectorAll('[ngbdropdownitem]')[1]);
		expect(value()).toBe('2026-05-04');
		click(root.querySelector('[title="Clear"]'));
		expect(value()).toBe('');
		expect(root.querySelector('[title="Clear"]')).toBeNull();
	});

	it('tells a shut day’s reason on hover, read out, and in the line when it is tapped', () => {
		const locked = shippedOn({
			first: { on: '2026-04-01', why: 'before_books' },
			shut: [{ from: '2026-04-20', to: '2026-04-30', why: 'month_locked' }],
			opensOn: '2026-04-10',
		});
		const { opener, click, answer, day, line } = setup({ field: 'order.orderedOn' });
		click(opener());
		answer(locked);
		const shut = day('Tue, 21 Apr 2026');
		expect(shut.getAttribute('aria-label')).toBe('Tue, 21 Apr 2026, April 2026 is locked');
		const reason = shut.querySelector('[title]') as HTMLElement;
		expect(reason.title).toBe('April 2026 is locked');
		click(reason);
		expect(line()).toBe('April 2026 is locked');
	});

	it('an order’s day: a closed year is grey with its own reason, and the line starts after it', () => {
		const { opener, click, answer, day, line, menu } = setup({ field: 'order.orderedOn' });
		click(opener());
		answer(
			shippedOn({
				first: { on: '2025-04-01', why: 'before_books' },
				shut: [{ from: '2025-04-01', to: '2026-03-31', why: 'year_closed' }],
				opensOn: '2026-04-01',
			}),
		);
		expect(line()).toBe('1 Apr – 8 May 2026: from the first open day (2025-26 is closed) to today.');
		expect(day('Wed, 1 Apr 2026').classList).not.toContain('disabled');
		// March is still there to turn to: its days say why they can't be picked.
		click(menu().querySelector('.ngb-dp-arrow-prev button'));
		const shut = day('Tue, 31 Mar 2026');
		expect(shut.getAttribute('aria-label')).toBe('Tue, 31 Mar 2026, 2025-26 is closed');
		click(shut.querySelector('[title]') as HTMLElement);
		expect(line()).toBe('2025-26 is closed');
	});

	it('sets the day by a pick alone: changing the page’s HTML changes nothing', () => {
		const { opener, click, answer, day, menu, value, box, draw } = setup({
			value: '2026-05-05',
			saved: '2026-05-05',
		});
		const tamper = (field: HTMLInputElement) => {
			field.removeAttribute('readonly');
			field.setAttribute('min', '2020-01-01');
			field.setAttribute('max', '2030-01-01');
			field.value = '2027-05-05';
			for (const type of ['input', 'change', 'blur']) field.dispatchEvent(new Event(type, { bubbles: true }));
			draw();
		};
		expect(box.readOnly).toBe(true);
		tamper(box);
		expect(value()).toBe('2026-05-05');
		click(opener());
		answer(shippedOn({ shut: [{ from: '2026-05-06', to: '2026-05-06', why: 'month_locked' }] }));
		const line = menu().querySelector('input') as HTMLInputElement;
		expect(line.readOnly).toBe(true);
		tamper(line);
		expect(value()).toBe('2026-05-05');
		// A shut day made to look open is still shut.
		const shut = day('Wed, 6 May 2026');
		shut.classList.remove('disabled');
		shut.click();
		draw();
		expect(value()).toBe('2026-05-05');
	});

	it('refuses a day the form put here with the brief’s sentence, as soon as the limits are read', () => {
		const { answer, note, value, box, root } = setup({ label: 'Shipped on', value: '2026-05-02', record: 'ord_1' });
		// Not saved, not picked here: asked about at once, though nobody opened it.
		expect(asked).toEqual([{ field: 'order.shippedOn', record: 'ord_1' }]);
		expect(note()).toBe('');
		answer(shippedOn());
		expect(value()).toBe('2026-05-02');
		expect(note()).toBe(
			'Shipped on 2 May 2026 is before this order was placed (4 May 2026). Choose a day from 4 May 2026 to today, 8 May 2026.',
		);
		expect(box.getAttribute('aria-describedby')).toBe('ship_on_note');
		expect(box.getAttribute('aria-label')).toBe('Shipped on');
		expect(root.querySelector('.is-invalid')).not.toBeNull();
	});

	it('is marked for a day the API refused, whose reason the form gives beside it, until the form lets it go', () => {
		const { answer, note, box, fixture, draw } = setup({ value: '2026-05-05', record: 'ord_1', refused: true });
		const marked = () => [box.classList.contains('is-invalid'), box.getAttribute('aria-invalid')];
		answer(shippedOn());
		// The day is inside the limits: the box has no sentence of its own, and stops nothing by itself.
		expect([marked(), note(), fixture.componentInstance.invalid()]).toEqual([[true, 'true'], '', false]);
		fixture.componentRef.setInput('refused', false);
		draw();
		expect(marked()).toEqual([false, null]);
	});

	it('goes by India’s day from the API, not this computer’s clock', () => {
		// This computer's clock is a day ahead.
		vi.setSystemTime(new Date(NOW.getTime() + 24 * 3600_000));
		const wrong = setup({ value: '2026-05-09' });
		wrong.answer(shippedOn());
		expect(wrong.note()).toBe(
			'Shipped on 9 May 2026 is after today. Choose a day from 4 May 2026 to today, 8 May 2026.',
		);
		const filled = setup({ filled: true });
		expect(filled.value()).toBe('');
		filled.answer(shippedOn());
		expect(filled.value()).toBe('2026-05-08');
		filled.click(filled.opener());
		filled.answer(shippedOn());
		expect(filled.quick()[0]).toBe('Today Fri, 8 May');
		// Cleared by hand, it stays cleared.
		filled.click(filled.root.querySelector('[title="Clear"]'));
		filled.click(filled.opener());
		filled.answer(shippedOn());
		expect(filled.value()).toBe('');
	});

	it('fills a new entry’s day in only where that day works and nothing is held yet', () => {
		const shut = setup({ filled: true });
		shut.answer(shippedOn({ shut: [{ from: '2026-05-01', to: '2026-05-31', why: 'month_locked' }] }));
		expect(shut.value()).toBe('');
		const late = setup({ filled: true });
		late.fixture.componentInstance.writeValue('2026-05-04');
		late.answer(shippedOn());
		expect(late.value()).toBe('2026-05-04');
		expect(setup({ filled: true, disabled: true }).value()).toBe('');
	});

	it('refuses a picked day once midnight has passed it by, though the calendar is shut', () => {
		const plan = (today: string) =>
			shippedOn({ today, asOf: new Date().toISOString(), first: { on: today, why: 'before_now' }, last: null });
		const { opener, click, answer, day, note } = setup();
		click(opener());
		answer(plan('2026-05-08'));
		click(day('Fri, 8 May 2026').querySelector('.custom-day'));
		expect(note()).toBe('');
		vi.advanceTimersByTime(13 * 3600_000 + 34 * 60_000);
		expect(asked).toHaveLength(1);
		vi.advanceTimersByTime(2 * 60_000);
		expect(asked).toHaveLength(2);
		answer(plan('2026-05-09'));
		expect(note()).toContain('Shipped on 8 May 2026 has already passed.');
	});

	it('is gone at once when Tab goes past its last day, so a quick second Tab lands behind the box', () => {
		const { key, menu, answer, box } = setup();
		key('ArrowDown');
		answer(shippedOn());
		const last = document.activeElement as HTMLElement;
		expect(last.classList).toContain('ngb-dp-day');
		// No drawing in between: the second key can be that quick.
		last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
		expect(menu().childElementCount).toBe(0);
		expect(document.activeElement).toBe(box);
	});

	it('works from the keyboard: Down, Enter or Space goes into the calendar, Tab leaves', () => {
		const { key, menu, answer, box, opener, click } = setup();
		for (const opening of ['ArrowDown', 'Enter', ' ']) {
			expect(key(opening).defaultPrevented).toBe(true);
			answer(shippedOn());
			expect(document.activeElement?.closest('ngb-datepicker')).not.toBeNull();
			key('Tab');
			expect(menu().querySelector('ngb-datepicker')).toBeNull();
		}
		expect(key('x').defaultPrevented).toBe(false);
		// The box itself opens it on a click, and the button shuts it again.
		click(box);
		expect(menu().querySelector('ngb-datepicker')).not.toBeNull();
		click(opener());
		expect(menu().querySelector('ngb-datepicker')).toBeNull();
		// By mouse the calendar opens and the focus stays at the box.
		opener().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
		expect(document.activeElement?.closest('ngb-datepicker')).toBeNull();
	});

	it('locked, it shows its day and opens nothing', () => {
		const { box, key, menu, opener, click, root } = setup({ value: '2026-05-05', disabled: true });
		expect(box.disabled).toBe(true);
		expect(box.value).toBe('Tue, 5 May 2026');
		expect(root.querySelector('[title="Clear"]')).toBeNull();
		expect(opener().disabled).toBe(true);
		key('ArrowDown');
		click(box);
		box.dispatchEvent(new Event('click'));
		opener().disabled = false;
		click(opener());
		expect(menu().querySelector('ngb-datepicker')).toBeNull();
		expect(asked).toEqual([]);
	});

	it('works without the limits when they can’t be read', () => {
		const { opener, click, draw, line, day, value } = setup();
		click(opener());
		answers[0]?.error(new Error('offline'));
		draw();
		expect(line()).toContain('could not be read');
		click(day('Fri, 1 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-01');
	});

	it('forgets an answer that was overtaken, and limits of another record', () => {
		const { fixture, opener, click, answer, line, draw } = setup({ record: 'ord_1' });
		click(opener());
		click(opener());
		click(opener());
		answer(shippedOn({ today: '2020-01-01' }), 0);
		expect(line()).toBe('Checking which days can be chosen…');
		answers[0]?.error(new Error('late'));
		draw();
		expect(line()).toBe('Checking which days can be chosen…');
		answer(shippedOn());
		expect(line()).toContain('4 May – 8 May 2026');
		fixture.componentRef.setInput('record', 'ord_2');
		draw();
		expect(line()).toBe('');
	});

	it('reads again as India’s day turns while the calendar is open, and not after it is shut', () => {
		const { opener, click, answer } = setup();
		click(opener());
		answer(shippedOn());
		vi.advanceTimersByTime(13 * 3600_000 + 34 * 60_000);
		expect(asked).toHaveLength(1);
		vi.advanceTimersByTime(2 * 60_000);
		expect(asked).toHaveLength(2);
		answer(shippedOn({ today: '2026-05-09', last: { on: '2026-05-09', why: 'after_today' } }));
		expect(document.querySelector('[ngbdropdownitem]')?.textContent).toContain('Sat, 9 May');
		click(opener());
		vi.advanceTimersByTime(48 * 3600_000);
		expect(asked).toHaveLength(2);
	});

	it('where no day works it says why and offers nothing', () => {
		const { opener, click, answer, line, quick, menu } = setup({ field: 'order.orderedOn' });
		click(opener());
		answer(
			shippedOn({
				first: { on: '2026-05-01', why: 'past_role_limit' },
				shut: [{ from: '2026-05-01', to: '2026-05-31', why: 'month_locked' }],
			}),
		);
		expect(line()).toBe('No day can be chosen now: May 2026 is locked.');
		expect(quick()).toEqual([]);
		expect(menu().querySelector('ngb-datepicker')).toBeNull();
	});

	it('keeps a saved day outside today’s limits, and marks it', () => {
		const { opener, click, answer, note, day, fixture, draw } = setup({ value: '2026-04-02', saved: '2026-04-02' });
		expect(note()).toBe('');
		click(opener());
		answer(shippedOn());
		expect(note()).toBe('Saved earlier. It stays as long as you do not change it.');
		expect(day('Thu, 2 Apr 2026').classList).not.toContain('disabled');
		expect(day('Fri, 3 Apr 2026').classList).toContain('disabled');
		fixture.componentRef.setInput('saved', null);
		draw();
		expect(note()).toContain('Shipped on 2 Apr 2026 is before this order was placed');
	});

	it('a saved day in a locked month can’t be left: every other day says why', () => {
		const { opener, click, answer, day } = setup({
			field: 'order.orderedOn',
			value: '2026-04-20',
			saved: '2026-04-20',
		});
		click(opener());
		answer(
			shippedOn({
				first: { on: '2026-04-01', why: 'before_books' },
				shut: [{ from: '2026-04-01', to: '2026-04-20', why: 'month_locked' }],
			}),
		);
		expect(day('Mon, 20 Apr 2026').classList).not.toContain('disabled');
		expect(day('Tue, 21 Apr 2026').getAttribute('aria-label')).toBe('Tue, 21 Apr 2026, April 2026 is locked');
	});

	it('says what the books do with a day in a shut month', () => {
		const posts: DateBoundsView['posts'] = [
			{
				from: '2026-04-01',
				to: '2026-04-30',
				why: 'month_locked',
				how: 'moved',
				postOn: '2026-05-01',
				claimMonth: null,
			},
		];
		const { answer, note, fixture, draw } = setup({ value: '2026-04-10' });
		answer(shippedOn({ first: { on: '2026-04-01', why: 'before_books' }, posts }));
		expect(note()).toBe('April 2026 is locked, so the books take it on 1 May 2026.');
		fixture.componentRef.setInput('value', '2026-05-04');
		draw();
		expect(note()).toBe('');
	});

	it('follows the other boxes of its form before the server has seen them', () => {
		const { fixture, draw, note } = setup({
			field: 'order.deliveredOn',
			value: '2026-05-05',
			follows: [{ event: 'shipped', on: '2026-05-06' }],
			precedes: [{ event: 'order', on: '' }],
		});
		expect(note()).toBe('Delivered on cannot be before the day it shipped (6 May 2026) or after today.');
		fixture.componentRef.setInput('follows', [{ event: 'shipped', on: '2026-05-05' }]);
		draw();
		expect(note()).toBe('');
	});

	it('takes the form’s own limits with their reason, and offers no row for a birth: nobody joins on it', () => {
		const { opener, click, answer, quick, day, line, box, fixture, draw } = setup({
			field: 'employee.joinedOn',
			value: '2026-05-05',
			follows: [{ event: 'birth', on: '2012-05-06' }],
			limits: { first: [{ on: '2026-05-06', why: 'under_age' }] },
		});
		click(opener());
		answer(shippedOn({ field: 'employee.joinedOn', meaning: 'identity', first: null }));
		expect(quick()).toEqual(['Today Fri, 8 May']);
		const tooYoung = day('Tue, 5 May 2026');
		expect(tooYoung.getAttribute('aria-label')).toBe(`Tue, 5 May 2026, ${en.date_why_under_age}`);
		click(tooYoung.querySelector('[title]'));
		expect(line()).toBe(en.date_why_under_age);
		expect([box.classList.contains('is-invalid'), fixture.componentInstance.invalid()]).toEqual([true, true]);
		// The birth date in the next box is put right: the limit goes with it.
		fixture.componentRef.setInput('limits', {});
		draw();
		expect([box.classList.contains('is-invalid'), fixture.componentInstance.invalid()]).toEqual([false, false]);
	});

	it('speaks Bengali throughout: months, weekdays, reasons and the calendar itself', () => {
		const { box, root, click, answer, line, menu } = setup({ value: '2026-05-08' }, 'bn');
		expect(box.value).toBe('শুক্র, 8 মে 2026');
		click(root.querySelectorAll('button')[1]);
		answer(shippedOn());
		expect(line()).toBe('4 মে – 8 মে 2026: অর্ডারের দিন থেকে আজ পর্যন্ত।');
		expect((menu().querySelector('input') as HTMLInputElement).value).toBe('8 মে 2026');
		expect(menu().querySelector('.ngb-dp-weekday')?.textContent?.trim()).toMatch(/[ঀ-৿]/);
		expect(menu().querySelector('select option')?.textContent).toMatch(/[ঀ-৿]/);
	});
});

describe('a day and time in a form', () => {
	const start = (inputs: Record<string, unknown> = {}) =>
		setup({ field: 'saleEvent.startsAt', boxId: 'starts_at', ...inputs });
	/** The theme's dropdown of times, opened by a click; each time with its words and whether it is shut. */
	const times = ({ menu, draw, click }: ReturnType<typeof start>) => {
		if (!menu().querySelector('li[role=option]')) click(menu().querySelector('select2 .selection'));
		draw();
		const rows = [...menu().querySelectorAll<HTMLElement>('li[role=option]')].map((row) => ({
			row,
			text: row.textContent?.trim() as string,
			shut: row.getAttribute('aria-disabled') === 'true',
		}));
		return {
			rows,
			of: (time: string) => rows.find(({ text }) => text.startsWith(time)) as (typeof rows)[number],
		};
	};
	/** The dropdown hands its pick over a moment after the click. */
	const pickTime = ({ click, draw }: ReturnType<typeof start>, row: HTMLElement) => {
		click(row);
		vi.advanceTimersByTime(1);
		draw();
	};
	const chosen = ({ menu }: ReturnType<typeof start>) =>
		menu().querySelector('.select2-selection__rendered')?.textContent?.trim();

	it('shows India’s time, and a day chosen gets the first time that works', () => {
		const page = start();
		const { opener, click, answer, day, value, menu, box, line, quick } = page;
		click(opener());
		answer(planned());
		expect(line()).toBe('From now to 8 May 2027 (your planning horizon: 12 months).');
		expect(quick()).toEqual(['Now Fri, 8 May, 10:25 am']);
		expect(menu().querySelector('select2')).toBeNull();
		click(day('Fri, 8 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-08T10:30');
		expect(box.value).toBe('Fri, 8 May 2026 · 10:30 am');
		expect(chosen(page)).toBe('10:30 am');
		// It stays open for the time: the theme's dropdown, no browser list, with every quarter hour and the last minute.
		expect([...menu().querySelectorAll('select')].every((list) => list.closest('ngb-datepicker'))).toBe(true);
		const { rows, of } = times(page);
		expect(rows).toHaveLength(97);
		expect(of('10:15 am')).toMatchObject({ shut: true, text: '10:15 am · before now' });
		expect(of('10:45 am').shut).toBe(false);
		expect(rows.at(-1)?.text).toBe('End of the day (11:59 pm)');
		// Picking a time leaves the calendar open.
		pickTime(page, of('11:00 am').row);
		expect(value()).toBe('2026-05-08T11:00');
		expect(chosen(page)).toBe('11:00 am');
		// Another day keeps the time.
		click(day('Sat, 9 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-09T11:00');
	});

	it('takes now to the minute, and holds a saved time off the quarter hour', () => {
		const page = start();
		const { opener, click, answer, menu, value, fixture } = page;
		click(opener());
		answer(planned());
		click(menu().querySelector('[ngbdropdownitem]'));
		expect(value()).toBe('2026-05-08T10:25');
		expect(menu().querySelector('ngb-datepicker')).toBeNull();
		fixture.componentRef.setInput('saved', '2026-05-08T09:07');
		click(opener());
		const { of } = times(page);
		expect(of('10:25 am').shut).toBe(false);
		expect(of('9:07 am').shut).toBe(false);
	});

	it('an end is a day’s last minute, and its times begin after the start', () => {
		const page = start({ field: 'saleEvent.endsAt', start: '2026-05-10T11:00' });
		const { opener, click, answer, day, value, quick } = page;
		click(opener());
		answer(planned({ field: 'saleEvent.endsAt' }));
		expect(quick()).toEqual([]);
		click(day('Sun, 10 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-10T23:59');
		const { of } = times(page);
		expect(of('11:00 am')).toMatchObject({ shut: true, text: '11:00 am · not after the start' });
		expect(of('11:15 am').shut).toBe(false);
	});

	it('takes a time from its own list, whatever the page’s list was changed to', () => {
		const page = start();
		const { opener, click, answer, day, value } = page;
		click(opener());
		answer(planned());
		click(day('Fri, 8 May 2026').querySelector('.custom-day'));
		const { row } = times(page).of('10:15 am');
		row.removeAttribute('aria-disabled');
		row.className = 'select2-results__option';
		pickTime(page, row);
		expect(value()).toBe('2026-05-08T10:30');
		// Even a dropdown that hands over a shut time, or one of no list, sets nothing.
		const list = page.fixture.debugElement.query(By.directive(Select2));
		for (const time of ['10:15', '99:99']) list.triggerEventHandler('update', { value: time });
		expect(value()).toBe('2026-05-08T10:30');
	});

	it('greys a time past the last moment of the plan, with no word of its own', () => {
		const page = start({ value: '2026-05-08T16:00', saved: '2026-05-08T16:00' });
		const { opener, click, answer, day } = page;
		click(opener());
		answer(planned({ last: { on: '2026-05-09T06:30:00.000Z', why: 'beyond_horizon' } }));
		click(day('Sat, 9 May 2026').querySelector('.custom-day'));
		expect(times(page).of('12:15 pm')).toMatchObject({ shut: true, text: '12:15 pm' });
	});

	it('a start of now is good for its hour, and refused after it', () => {
		const { opener, click, answer, menu, note } = start();
		click(opener());
		answer(planned());
		click(menu().querySelector('[ngbdropdownitem]'));
		vi.advanceTimersByTime(59 * 60_000);
		expect(asked).toHaveLength(1);
		vi.advanceTimersByTime(2 * 60_000);
		expect(asked).toHaveLength(2);
		const now = new Date();
		const stillFrom = new Date(now.getTime() - 3600_000).toISOString();
		answer(planned({ asOf: now.toISOString(), first: { on: now.toISOString(), why: 'before_now', stillFrom } }));
		expect(note()).toContain('Start 8 May 2026, 10:25 am has already passed.');
	});

	it('a day with no time left takes its last minute, and a new entry’s own time is the first to come', () => {
		const { opener, click, answer, day, value } = start({ start: '2026-05-08T23:50', field: 'saleEvent.endsAt' });
		click(opener());
		answer(planned({ field: 'saleEvent.endsAt' }));
		click(day('Fri, 8 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-08T23:59');
		const filled = start({ filled: true });
		filled.answer(planned({ opensOn: NOW.toISOString() }));
		expect(filled.value()).toBe('2026-05-08T10:30');
		const eve = start();
		eve.click(eve.opener());
		const on = '2026-05-08T18:20:00.000Z';
		eve.answer(planned({ asOf: on, first: { on, why: 'before_now' } }));
		eve.click(eve.day('Fri, 8 May 2026').querySelector('.custom-day'));
		expect(eve.value()).toBe('2026-05-08T23:59');
	});
});

describe('a time kept to the real minute', () => {
	/** When a transfer's e-way bill was made: any minute up to now. */
	const madeAt = (over: Partial<DateBoundsView> = {}) =>
		shippedOn({
			field: 'transfer.ewayBillMadeAt',
			meaning: 'theirdoc',
			grain: 'moment',
			first: null,
			last: { on: NOW.toISOString(), why: 'after_today' },
			opensOn: NOW.toISOString(),
			...over,
		});
	const open = (inputs: Record<string, unknown> = {}, view = madeAt()) => {
		const page = setup({ field: 'transfer.ewayBillMadeAt', boxId: 'made_on', ...inputs });
		page.click(page.opener());
		page.answer(view);
		return page;
	};
	/** The hour's and the minute's dropdown, each opened by a click; its rows by their words. */
	const list = ({ menu, click, draw }: ReturnType<typeof open>, which: 0 | 1) => {
		const dropdown = () => menu().querySelectorAll<HTMLElement>('select2')[which] as HTMLElement;
		if (!dropdown().querySelector('li[role=option]')) click(dropdown().querySelector('.selection'));
		const rows = [...dropdown().querySelectorAll<HTMLElement>('li[role=option]')];
		return {
			chosen: () => dropdown().querySelector('.select2-selection__rendered')?.textContent?.trim(),
			texts: rows.map((row) => row.textContent?.trim()),
			shut: (text: string) =>
				rows.find((row) => row.textContent?.trim() === text)?.getAttribute('aria-disabled') === 'true',
			pick: (text: string) => {
				click(rows.find((row) => row.textContent?.trim() === text));
				vi.advanceTimersByTime(1);
				draw();
			},
		};
	};

	it('is picked as an hour and a minute, none of them later than now', () => {
		const page = open();
		const { click, day, menu, value, box, quick } = page;
		expect(quick()).toEqual(['Now Fri, 8 May, 10:25 am']);
		expect(menu().querySelector('select2')).toBeNull();
		click(day('Fri, 8 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-08T00:00');
		expect(menu().querySelectorAll('select2')).toHaveLength(2);
		const hours = list(page, 0);
		expect([hours.chosen(), hours.texts.length, hours.texts[0], hours.texts[23]]).toEqual([
			'12 am',
			24,
			'12 am',
			'11 pm',
		]);
		expect([hours.shut('10 am'), hours.shut('11 am')]).toEqual([false, true]);
		hours.pick('10 am');
		expect(value()).toBe('2026-05-08T10:00');
		const minutes = list(page, 1);
		expect([minutes.texts.length, minutes.shut('25'), minutes.shut('26')]).toEqual([60, false, true]);
		minutes.pick('07');
		expect([value(), box.value]).toEqual(['2026-05-08T10:07', 'Fri, 8 May 2026 · 10:07 am']);
		// Another day keeps the time; an hour that lacks its minute takes its own first one.
		click(day('Thu, 7 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-07T10:07');
		list(page, 0).pick('9 am');
		list(page, 1).pick('45');
		click(day('Fri, 8 May 2026').querySelector('.custom-day'));
		expect(value()).toBe('2026-05-08T09:45');
		list(page, 0).pick('10 am');
		expect(value()).toBe('2026-05-08T10:00');
	});

	it('takes only an hour and a minute of its own lists that work, whatever the page hands over', () => {
		const page = open({ value: '2026-05-08T10:07', saved: '2026-05-08T10:07' });
		const [hours, minutes] = page.fixture.debugElement.queryAll(By.directive(Select2));
		for (const hour of ['11', '99', undefined]) hours?.triggerEventHandler('update', { value: hour });
		for (const minute of ['26', '99', undefined]) minutes?.triggerEventHandler('update', { value: minute });
		expect(page.value()).toBe('2026-05-08T10:07');
	});

	it('opens an hour in which only some minutes work, on the first of them', () => {
		const on = '2026-05-08T04:46:00.000Z';
		const page = open({}, madeAt({ first: { on, why: 'before_event', event: 'ewb_made' } }));
		page.click(page.day('Fri, 8 May 2026').querySelector('.custom-day'));
		expect(page.value()).toBe('2026-05-08T10:16');
		const hours = list(page, 0);
		expect([hours.shut('9 am'), hours.shut('10 am'), hours.shut('11 am')]).toEqual([true, false, true]);
		expect([list(page, 1).shut('15'), list(page, 1).shut('16')]).toEqual([true, false]);
	});

	it('an end starts at the day’s last minute, and lies after its start to the minute', () => {
		const page = open(
			{ field: 'transfer.ewayBillValidUntil', start: '2026-05-08T10:20' },
			madeAt({ field: 'transfer.ewayBillValidUntil', meaning: 'validity', last: null }),
		);
		expect(page.quick()).toEqual([]);
		// Its limits name what the start is, never "the start".
		expect(page.line()).toBe('From 8 May 2026: the limit is the day the e-way bill was made.');
		page.click(page.day('Fri, 8 May 2026').querySelector('.custom-day'));
		expect(page.value()).toBe('2026-05-08T23:59');
		list(page, 0).pick('10 am');
		expect(page.value()).toBe('2026-05-08T10:59');
		expect([list(page, 1).shut('20'), list(page, 1).shut('21')]).toEqual([true, false]);
		page.fixture.componentRef.setInput('start', '2026-05-09T09:00');
		page.draw();
		expect(page.note()).toContain(
			'Valid until 8 May 2026, 10:59 am is not after the e-way bill was made (9 May 2026, 9:00 am).',
		);
		expect(page.fixture.componentInstance.invalid()).toBe(true);
	});
});

/** A box's width fired by hand (jsdom lays nothing out and has no ResizeObserver): 8 px a letter, `room` for them. */
class ResizeWatch {
	static last: ResizeWatch | null = null;
	readonly watched: Element[] = [];
	stopped = false;
	constructor(readonly fire: () => void) {
		ResizeWatch.last = this;
	}
	observe(box: Element) {
		this.watched.push(box);
	}
	disconnect() {
		this.stopped = true;
	}
}

describe('a box narrower than its text', () => {
	/** What the box has for its letters while the calendar's button stands beside it, and what that button takes. */
	let room = 0;
	const BUTTON = 7 * 8;
	const wide = (box: HTMLInputElement) =>
		room + (box.parentElement?.querySelector<HTMLElement>('[title="Open the calendar"]')?.hidden ? BUTTON : 0);
	beforeEach(() => {
		ResizeWatch.last = null;
		vi.stubGlobal('ResizeObserver', ResizeWatch);
		vi.spyOn(HTMLInputElement.prototype, 'clientWidth', 'get').mockImplementation(function (
			this: HTMLInputElement,
		) {
			return wide(this);
		});
		vi.spyOn(HTMLInputElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
			this: HTMLInputElement,
		) {
			return Math.max(wide(this), this.value.length * 8);
		});
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});
	const open = (letters: number, inputs: Record<string, unknown>, language: 'en' | 'bn' = 'en') => {
		room = letters * 8;
		const made = setup(inputs, language);
		return { ...made, shows: () => [made.box.value, made.box.getAttribute('title')] };
	};
	/** As in the picture of a transfer's packing: "Sat, 26 Dec 2026 · 11:07 am", 27 letters. */
	const MADE = {
		field: 'transfer.ewayBillMadeAt',
		value: '2026-12-26T11:07',
		saved: '2026-12-26T11:07',
	};

	it('keeps the weekday where there is room, to the last letter', () => {
		expect(open(27, MADE).shows()).toEqual(['Sat, 26 Dec 2026 · 11:07 am', null]);
	});

	it('leaves the weekday out where there isn’t and says it on hover, in both languages', () => {
		expect(open(26, MADE).shows()).toEqual(['26 Dec 2026 · 11:07 am', 'Sat, 26 Dec 2026 · 11:07 am']);
		expect(open(26, MADE, 'bn').shows()).toEqual(['26 ডিসেঃ 2026 · 11:07 am', 'শনি, 26 ডিসেঃ 2026 · 11:07 am']);
		// A day without a time in a quarter of a form goes the same way; the day, the year and the time never do.
		expect(open(12, { value: '2026-05-08', saved: '2026-05-08' }).shows()).toEqual([
			'8 May 2026',
			'Fri, 8 May 2026',
		]);
		expect(open(3, MADE).shows()).toEqual(['26 Dec 2026 · 11:07 am', 'Sat, 26 Dec 2026 · 11:07 am']);
	});

	it('is measured again when its width, its day or its letters change', async () => {
		let arrived: () => void = () => undefined;
		const ready = new Promise<void>((done) => (arrived = done));
		Object.defineProperty(document, 'fonts', { configurable: true, value: { ready } });
		try {
			const { shows, fixture, draw, box } = open(15, { value: '2026-05-08', saved: '2026-05-08' });
			expect(ResizeWatch.last?.watched).toEqual([box]);
			expect(shows()).toEqual(['Fri, 8 May 2026', null]);
			fixture.componentRef.setInput('value', '2026-05-18');
			draw();
			expect(shows()).toEqual(['18 May 2026', 'Mon, 18 May 2026']);
			room = 16 * 8;
			ResizeWatch.last?.fire();
			// At once, before anything else is drawn: the browser paints right after.
			expect(box.value).toBe('Mon, 18 May 2026');
			draw();
			expect(shows()).toEqual(['Mon, 18 May 2026', null]);
			// The admin's own font is wider than the one shown until it came.
			room = 14 * 8;
			arrived();
			await ready;
			draw();
			expect(shows()).toEqual(['18 May 2026', 'Mon, 18 May 2026']);
			expect(fixture.componentInstance.value()).toBe('2026-05-18');
			fixture.destroy();
			expect(ResizeWatch.last?.stopped).toBe(true);
		} finally {
			delete (document as { fonts?: unknown }).fonts;
		}
	});

	it('leaves the calendar’s button out beside the cross once the day alone doesn’t fit, and opens on the box itself', () => {
		const made = open(10, { value: '2026-05-08', saved: '2026-05-08' });
		const { shows, opener, root, box, click, draw, day, answer, value, fixture } = made;
		const cross = () => root.querySelector('[title="Clear"]');
		expect([shows(), opener().hidden]).toEqual([['8 May 2026', 'Fri, 8 May 2026'], false]);
		room = 9 * 8;
		ResizeWatch.last?.fire();
		draw();
		expect(opener().hidden).toBe(true);
		// The cross is the last thing in the box now, with its round corners.
		expect(cross()?.classList).toContain('rounded-end');
		// The weekday would fit where the button stood; it stays out, or the two would take turns for ever.
		ResizeWatch.last?.fire();
		draw();
		expect([shows(), opener().hidden]).toEqual([['8 May 2026', 'Fri, 8 May 2026'], true]);

		// Cleared: the button is back, and the keyboard's place is in the box, not on a cross that has gone.
		click(cross());
		expect([value(), cross(), opener().hidden]).toEqual(['', null, false]);
		expect(document.activeElement).toBe(box);
		// Picked from the button, which goes as the day comes: its place passes to the box.
		click(opener());
		answer(shippedOn());
		click(day('Tue, 5 May 2026').querySelector('.custom-day'));
		expect([value(), opener().hidden]).toEqual(['2026-05-05', true]);
		expect(document.activeElement).toBe(box);
		click(box);
		expect(made.menu().querySelector('ngb-datepicker')).not.toBeNull();

		// With no cross beside it the button stays: it says that this is a date.
		fixture.componentRef.setInput('required', true);
		draw();
		expect([cross(), opener().hidden]).toEqual([null, false]);
	});

	it('has nothing to leave out of a month or of an empty box, and fits by its text alone without a ResizeObserver', () => {
		vi.stubGlobal('ResizeObserver', undefined);
		expect(open(2, MADE).shows()).toEqual(['26 Dec 2026 · 11:07 am', 'Sat, 26 Dec 2026 · 11:07 am']);
		expect(open(2, {}).shows()).toEqual(['', null]);
		lent.grain = 'month';
		expect(open(2, { value: '2026-05', saved: '2026-05' }).shows()).toEqual(['May 2026', null]);
		expect(ResizeWatch.last).toBeNull();
	});
});

describe('a month or a year in a form', () => {
	const own = (value: string): DateRowNote | null =>
		value === '2026-04' ? { text: 'ready to post', good: true } : null;

	it('lists the months newest first, each with its reason or the screen’s own note', () => {
		lent.grain = 'month';
		const { opener, click, answer, quick, menu, value, box } = setup({ notes: own });
		click(opener());
		expect(quick()).toEqual([]);
		const last: DateLimit = { on: '2026-04', why: 'not_ended' };
		answer(shippedOn({ meaning: 'period', grain: 'month', first: { on: '2026-02', why: 'before_books' }, last }));
		expect(quick()).toEqual(['May 2026 opens on 1 Jun', 'April 2026 ready to post', 'March 2026', 'February 2026']);
		expect(menu().querySelector('.theme-color')?.textContent).toBe('ready to post');
		click(menu().querySelectorAll('[ngbdropdownitem]')[1]);
		expect(value()).toBe('2026-04');
		expect(box.value).toBe('April 2026');
		// A shut month made to look open is still shut.
		click(box);
		const shut = menu().querySelector('[ngbdropdownitem]') as HTMLButtonElement;
		shut.classList.remove('disabled');
		click(shut);
		expect(value()).toBe('2026-04');
	});

	it('waits with an empty list, and without the limits lists the last two years’ months', () => {
		lent.grain = 'month';
		const { opener, click, quick, draw, value, key } = setup({ saved: '2026-01' });
		click(opener());
		expect(quick()).toEqual([]);
		answers[0]?.error(new Error('offline'));
		draw();
		expect(quick()).toHaveLength(24);
		expect(quick()[0]).toBe('May 2026');
		expect(value()).toBe('');
		click(opener());
		// Down waits for the answer, then goes to the first month that can be chosen.
		key('ArrowDown');
		answers[1]?.next(shippedOn({ grain: 'month', first: null, last: { on: '2026-05', why: 'after_today' } }));
		draw();
		TestBed.tick();
		expect(document.activeElement?.textContent).toContain('May 2026');
	});

	it('lists the years', () => {
		lent.grain = 'year';
		const { opener, click, answer, quick, menu, value, box, draw, key } = setup();
		click(opener());
		const first: DateLimit = { on: '2024-25', why: 'before_books' };
		answer(shippedOn({ meaning: 'period', grain: 'year', first, last: null, opensOn: '2026-27' }));
		expect(quick()).toEqual(['2026-27', '2025-26', '2024-25']);
		click(menu().querySelectorAll('[ngbdropdownitem]')[1]);
		expect(value()).toBe('2025-26');
		expect(box.value).toBe('2025-26');
		click(opener());
		answers[1]?.error(new Error('offline'));
		draw();
		// Which year runs is the company's own; without the answer there is none to offer.
		expect(quick()).toEqual([]);
		expect(() => key('ArrowDown')).not.toThrow();
		key('Tab');
		click(opener());
		answer(
			shippedOn({
				grain: 'year',
				first,
				last: { on: '2025-26', why: 'not_ended' },
				shut: [{ from: '2024-25', to: '2025-26', why: 'year_closed' }],
			}),
		);
		expect(menu().querySelector('ngb-datepicker, [ngbdropdownitem]')).toBeNull();
	});
});

/** A pop-up with one date in it, as Update status is. */
@Component({ selector: 'app-dated-popup', imports: [DateBox], template: '<app-date-box field="order.shippedOn" />' })
class DatedPopup {}

/** A menu with a date among its fields, as the inbox's search options are. */
@Component({
	imports: [DateBox, NgbDropdown, NgbDropdownMenu],
	template: `
		<div
			ngbDropdown
			autoClose="outside"
			#options="ngbDropdown"
		>
			<div ngbDropdownMenu><app-date-box field="order.shippedOn" /></div>
		</div>
	`,
})
class DatedMenu {
	readonly options = viewChild.required<NgbDropdown>('options');
}

/** A page that shows its date only while it is wanted. */
@Component({ imports: [DateBox], template: '@if (shown()) { <app-date-box field="order.shippedOn" /> }' })
class DatedPage {
	readonly shown = signal(true);
}

describe('a pop-up that goes away while its calendar is open', () => {
	const drawn = () => TestBed.inject(ApplicationRef).tick();
	const count = (what: string) => document.querySelectorAll(what).length;
	/** Drawn, with its calendar open and its limits answered. */
	const popupWithCalendar = async () => {
		testing();
		const popup = TestBed.inject(NgbModal).open(DatedPopup, { animation: false });
		popup.result.catch(() => undefined);
		drawn();
		document.querySelector<HTMLElement>('[title="Open the calendar"]')?.click();
		drawn();
		answers[0]?.next(shippedOn());
		drawn();
		// The menu listens for Esc and for clicks elsewhere a moment after it opened.
		await vi.advanceTimersByTimeAsync(100);
		expect(count('ngb-datepicker')).toBe(1);
		return popup;
	};
	/** Two days on: nothing of it is in the page, and nothing asked again after it was gone. */
	const gone = async () => {
		drawn();
		await vi.advanceTimersByTimeAsync(48 * 3600_000);
		expect(count('ngb-modal-window, app-date-box, ngb-datepicker, [ngbdropdownmenu]')).toBe(0);
		expect(asked).toHaveLength(1);
	};

	it.each(['close', 'dismiss'] as const)('%s: nothing is thrown and nothing stays in the page', async (way) => {
		const popup = await popupWithCalendar();
		popup[way]();
		await gone();
	});

	it('Esc shuts the calendar alone, and only the next one the pop-up', async () => {
		await popupWithCalendar();
		const escape = async () => {
			const box = document.querySelector('ngb-modal-window input') as HTMLElement;
			box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
			await vi.advanceTimersByTimeAsync(100);
			drawn();
		};
		await escape();
		expect([count('ngb-datepicker'), count('ngb-modal-window')]).toEqual([0, 1]);
		await escape();
		await gone();
	});

	it('a day picked, or Esc, shuts the calendar and leaves the menu it stands in; a press beside both shuts the menu', async () => {
		testing([DatedMenu]);
		const fixture = TestBed.createComponent(DatedMenu);
		document.body.append(fixture.nativeElement);
		fixture.detectChanges();
		const options = fixture.componentInstance.options();
		const soon = async () => {
			await vi.advanceTimersByTimeAsync(100);
			fixture.detectChanges();
		};
		const press = async (on: Element) => {
			for (const type of ['mousedown', 'mouseup', 'click'])
				on.dispatchEvent(new MouseEvent(type, { bubbles: true }));
			await soon();
		};
		const escape = async (on: Element) => {
			on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
			await soon();
		};
		const box = fixture.nativeElement.querySelector('app-date-box input') as HTMLInputElement;
		const openCalendar = async () => {
			await press(box);
			answers.at(-1)?.next(shippedOn());
			await soon();
			expect(count('ngb-datepicker')).toBe(1);
		};
		options.open();
		await soon();
		await openCalendar();
		await escape(document.querySelector('ngb-datepicker') as Element);
		expect([count('ngb-datepicker'), options.isOpen(), document.activeElement]).toEqual([0, true, box]);
		await openCalendar();
		await escape(box);
		expect([count('ngb-datepicker'), options.isOpen()]).toEqual([0, true]);
		await openCalendar();
		await press(document.querySelector('.ngb-dp-day:not(.disabled) .custom-day') as Element);
		expect([count('ngb-datepicker'), options.isOpen(), box.value]).toEqual([0, true, 'Mon, 4 May 2026']);
		await press(document.body);
		expect(options.isOpen()).toBe(false);
		fixture.nativeElement.remove();
	});

	it('goes with the part of the page it stands on', async () => {
		testing([DatedPage]);
		const fixture = TestBed.createComponent(DatedPage);
		document.body.append(fixture.nativeElement);
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('[title="Open the calendar"]') as HTMLElement).click();
		fixture.detectChanges();
		answers[0]?.next(shippedOn());
		fixture.detectChanges();
		expect(count('ngb-datepicker')).toBe(1);
		fixture.componentInstance.shown.set(false);
		fixture.detectChanges();
		await gone();
	});
});

@Component({
	imports: [DateBox, ReactiveFormsModule],
	template: `
		<app-date-box
			field="order.shippedOn"
			[record]="record()"
			[formControl]="control"
		/>
	`,
})
class Form {
	readonly record = signal('ord_1');
	readonly control = new FormControl('', Validators.required);
}

describe('in a reactive form', () => {
	it('is the form’s control: value, validity, touched and locked; and no change is told that nobody made', () => {
		testing([Form]);
		const fixture = TestBed.createComponent(Form);
		const { control } = fixture.componentInstance;
		const told: (string | null)[] = [];
		control.valueChanges.subscribe((value) => told.push(value));
		control.setValue('2026-05-05', { emitEvent: false });
		fixture.detectChanges();
		const box = fixture.nativeElement.querySelector('input') as HTMLInputElement;
		expect(box.value).toBe('Tue, 5 May 2026');
		expect(told).toEqual([]);
		answers[0]?.next(shippedOn());
		fixture.detectChanges();
		expect(control.valid).toBe(true);
		(fixture.nativeElement.querySelector('[title="Open the calendar"]') as HTMLElement).click();
		fixture.detectChanges();
		// The order day moved on: the form learns that the day it holds doesn't stand.
		answers[1]?.next(shippedOn({ first: { on: '2026-05-06', why: 'before_event', event: 'order' } }));
		fixture.detectChanges();
		expect(control.errors).toEqual({ date: true });
		expect(told).toHaveLength(1);
		box.dispatchEvent(new Event('blur'));
		expect(control.touched).toBe(true);
		control.setValue(null);
		fixture.detectChanges();
		expect(box.value).toBe('');
		expect(control.errors).toEqual({ required: true });
		control.disable();
		fixture.detectChanges();
		expect(box.disabled).toBe(true);
	});
});

/** A pop-up whose button stands above its box, opened on a day it already holds. */
@Component({
	imports: [DateBox],
	template: `
		<button [disabled]="box()?.invalid()"></button>
		<app-date-box
			field="order.shippedOn"
			record="ord_1"
			[(value)]="day"
		/>
	`,
})
class ButtonFirst {
	readonly day = signal('2026-05-09');
	readonly box = viewChild(DateBox);
}

it('a button above the box may ask at once whether its day stands: nothing is judged before the box is set up', () => {
	testing([ButtonFirst]);
	const fixture = TestBed.createComponent(ButtonFirst);
	fixture.detectChanges();
	const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
	expect(button.disabled).toBe(false);
	answers[0]?.next(shippedOn());
	fixture.detectChanges();
	expect(button.disabled).toBe(true);
});

it('two boxes on one page keep their own calendar words', () => {
	testing();
	const [one, two] = [TestBed.createComponent(DateBox), TestBed.createComponent(DateBox)];
	expect(one.debugElement.injector.get(DateBoxI18n)).not.toBe(two.debugElement.injector.get(DateBoxI18n));
	expect(one.debugElement.query(By.directive(NgbDatepicker))).toBeNull();
	// The words alone, before any box gave its reasons.
	const words = TestBed.runInInjectionContext(() => new DateBoxI18n());
	expect(words.getDayAriaLabel({ year: 2026, month: 5, day: 8 })).toBe('Fri, 8 May 2026');
});

it('a calendar with two boxes shows each day in words, and nothing while none is picked', () => {
	expect([dayShown({ year: 2026, month: 5, day: 11 }), dayShown(null)]).toEqual(['11 May 2026', '']);
});
