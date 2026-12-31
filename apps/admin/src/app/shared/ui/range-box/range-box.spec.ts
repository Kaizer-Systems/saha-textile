// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { pickRow } from '@shared/ui/time-box/time-box.testing';

import { RangeBox, type RangeDays } from './range-box';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

import type { DateBoundsView, DateFieldId } from '@saha-textile/contracts';

/** Thursday 31 December 2026, 10:25 in India. */
const NOW = new Date('2026-12-31T04:55:00.000Z');

/** What the API answers for one end of a set's sale window: from today on, a year ahead. */
const days = (over: Partial<DateBoundsView> = {}): DateBoundsView => ({
	field: 'bundle.sellsFrom',
	meaning: 'plan',
	grain: 'day',
	first: { on: '2026-12-31', why: 'before_now' },
	last: { on: '2027-12-31', why: 'beyond_horizon' },
	shut: [],
	posts: [],
	asOf: NOW.toISOString(),
	today: '2026-12-31',
	horizonMonths: 12,
	staffBackDays: null,
	opensOn: '2026-12-31',
	...over,
});
/** And for a coupon's, which are moments. */
const moments = (over: Partial<DateBoundsView> = {}): DateBoundsView =>
	days({
		field: 'coupon.validFrom',
		grain: 'moment',
		first: { on: NOW.toISOString(), why: 'before_now', stillFrom: '2026-12-31T03:55:00.000Z' },
		last: { on: '2027-12-31T18:29:59.999Z', why: 'beyond_horizon' },
		opensOn: NOW.toISOString(),
		...over,
	});

const SET = { fromField: 'bundle.sellsFrom', toField: 'bundle.sellsUntil', boxId: 'window', label: 'Sells' };
const COUPON = { fromField: 'coupon.validFrom', toField: 'coupon.validUntil', boxId: 'cpn', label: 'Valid' };

let asked: { field: DateFieldId; record?: string; answer: Subject<DateBoundsView> }[];

beforeEach(() => {
	vi.useFakeTimers({ now: NOW });
	asked = [];
});
afterEach(() => {
	TestBed.resetTestingModule();
	setDateLanguage('en');
	vi.useRealTimers();
});

const testing = (language: 'en' | 'bn' = 'en') => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			RangeBox,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: language },
				preloadLangs: true,
			}),
		],
		providers: [
			{
				provide: DateRulesGateway,
				useValue: {
					bounds: (query: { field: DateFieldId; record?: string }) => {
						const answer = new Subject<DateBoundsView>();
						asked.push({ ...query, answer });
						return answer;
					},
				},
			},
		],
	});
	setDateLanguage(language);
};

/** What a list of times says of itself: its name, and whether it is off. */
const listed = (list: HTMLElement) => {
	const box = list.querySelector('[aria-haspopup="listbox"]') as HTMLElement;
	return [box.title, box.getAttribute('aria-disabled') === 'true'];
};
const text = (part: Element | null | undefined) => part?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

function setup(inputs: Record<string, unknown> = {}, language: 'en' | 'bn' = 'en') {
	testing(language);
	const fixture = TestBed.createComponent(RangeBox);
	for (const [key, value] of Object.entries({ ...SET, ...inputs })) fixture.componentRef.setInput(key, value);
	const sent: RangeDays[] = [];
	fixture.componentInstance.changed.subscribe((range) => sent.push(range));
	document.body.append(fixture.nativeElement);
	const draw = () => {
		fixture.detectChanges();
		TestBed.tick();
		fixture.detectChanges();
	};
	draw();
	const root = fixture.nativeElement as HTMLElement;
	const box = root.querySelector('a') as HTMLElement;
	const menu = () => document.querySelector('[ngbdropdownmenu]') as HTMLElement;
	const click = (target: Element | null | undefined) => {
		(target as HTMLElement).click();
		draw();
	};
	const cell = (day: string) => {
		const [year, month, date] = day.split('-').map(Number) as [number, number, number];
		const name = `${date} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1]} ${year}`;
		return [...menu().querySelectorAll('.ngb-dp-day')].find((one) =>
			new RegExp(`(^|\\s)${name}`).test(one.getAttribute('aria-label') ?? ''),
		) as HTMLElement;
	};
	/** Turns the calendar to a day's month, as its lists do. */
	const turnTo = (day: string) => {
		const [year, month] = menu().querySelectorAll('select').length
			? [...menu().querySelectorAll('select')].reverse()
			: [];
		for (const [list, value] of [
			[year, day.slice(0, 4)],
			[month, String(Number(day.slice(5, 7)))],
		] as const) {
			(list as HTMLSelectElement).value = value;
			(list as HTMLSelectElement).dispatchEvent(new Event('change'));
			draw();
		}
	};
	return {
		fixture,
		root,
		box,
		menu,
		draw,
		click,
		cell,
		turnTo,
		sent,
		range: () => ({ from: fixture.componentInstance.from(), to: fixture.componentInstance.to() }),
		answer: (first: DateBoundsView, last: DateBoundsView = first) => {
			for (const one of asked.splice(0)) one.answer.next(one.field.match(/from|starts/i) ? first : last);
			draw();
		},
		key: (key: string, on: HTMLElement = box) => {
			const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
			on.dispatchEvent(event);
			draw();
			return event;
		},
		shut: (day: string) => cell(day).querySelector('.pe-auto')?.getAttribute('title') ?? null,
		noEnd: () => menu().querySelector<HTMLButtonElement>('[ngbdropdownitem]'),
		line: () => text(menu().querySelector('.help-text')),
		note: () => text(root.querySelector('[id$="_note"]')),
		clear: () => root.querySelector<HTMLButtonElement>('[id$="_clear"]'),
		time: (end: 'from' | 'to') => root.querySelector(`select2[id$="_${end}_time"]`) as HTMLElement,
	};
}

describe('one box for a from and an until', () => {
	it('is a line of text until it is opened: nothing is asked', () => {
		const { box, clear } = setup({
			from: '2027-01-08',
			to: '2027-01-14',
			savedFrom: '2027-01-08',
			savedTo: '2027-01-14',
		});
		expect([text(box), box.id, box.getAttribute('aria-label')]).toEqual([
			'8 Jan – 14 Jan 2027',
			'window',
			'Sells: 8 Jan – 14 Jan 2027',
		]);
		expect(clear()?.title).toBe('Clear');
		expect(asked).toEqual([]);
		expect(document.querySelector('ngb-datepicker')).toBeNull();
	});

	it('takes the first day, then the last, and gives the form both at once', () => {
		const { box, click, answer, cell, turnTo, sent, range, line, menu, shut } = setup({
			record: 'set-1',
			noEnd: true,
		});
		expect(text(box)).toBe('Start date → End date');
		click(box);
		expect(asked.map(({ field, record }) => [field, record])).toEqual([
			['bundle.sellsFrom', 'set-1'],
			['bundle.sellsUntil', 'set-1'],
		]);
		// Every day waits for the limits.
		expect(line()).toBe('Checking which days can be chosen…');
		click(cell('2026-12-31'));
		expect(sent).toEqual([]);
		answer(days(), days({ field: 'bundle.sellsUntil', first: null }));
		expect(line()).toBe('From now to 31 Dec 2027 (your planning horizon: 12 months).');
		expect(shut('2026-12-30')).toBe('Before now');
		turnTo('2027-01-08');
		click(cell('2027-01-08'));
		expect(sent).toEqual([]);
		expect(line()).toMatch(/^From the start to 31 Dec 2027/);
		click(cell('2027-01-14'));
		expect(sent).toEqual([{ from: '2027-01-08', to: '2027-01-14' }]);
		expect(range()).toEqual({ from: '2027-01-08', to: '2027-01-14' });
		expect(text(box)).toBe('8 Jan – 14 Jan 2027');
		expect(menu().classList.contains('show')).toBe(false);
		expect(document.activeElement).toBe(box);
		// The same two days again change nothing, so the form hears nothing.
		click(box);
		answer(days(), days({ field: 'bundle.sellsUntil', first: null }));
		click(cell('2027-01-08'));
		click(cell('2027-01-14'));
		expect(sent).toHaveLength(1);
		expect(text(box)).toBe('8 Jan – 14 Jan 2027');
	});

	it('runs without an end by its own row, once the first day is there', () => {
		const { box, click, answer, cell, noEnd, sent } = setup({ noEnd: true });
		click(box);
		answer(days(), days({ first: null }));
		expect([text(noEnd()), noEnd()?.disabled]).toEqual(['No end pick the first day first', true]);
		click(cell('2026-12-31'));
		click(noEnd());
		expect(sent).toEqual([{ from: '2026-12-31', to: '' }]);
		expect(text(box)).toBe('From 31 Dec 2026, no end');
	});

	it('a day before the first one is a new first day, and half a range is forgotten when the calendar shuts', () => {
		const { box, click, answer, cell, turnTo, sent, menu } = setup();
		click(box);
		answer(days(), days({ first: null }));
		turnTo('2027-01-10');
		click(cell('2027-01-10'));
		click(cell('2027-01-06'));
		expect(sent).toEqual([]);
		click(box);
		expect([menu().classList.contains('show'), text(box)]).toEqual([false, 'Start date → End date']);
		click(box);
		expect((menu().querySelector('.custom-dt-picker input') as HTMLInputElement).value).toBe('');
	});

	it('keeps a saved first day that can’t be picked again: the next click is the end, and the cross the way to another', () => {
		const held = { from: '2026-11-01', to: '2027-01-10' };
		const { box, click, answer, cell, turnTo, sent, clear, shut, note } = setup({
			...held,
			savedFrom: held.from,
			savedTo: held.to,
			required: true,
		});
		// Nothing says yet that it can't be picked again, and a range that must be there has no cross.
		expect(clear()).toBeNull();
		click(box);
		answer(days(), days({ field: 'bundle.sellsUntil' }));
		expect(note()).toContain('Saved earlier.');
		turnTo('2027-01-20');
		click(cell('2027-01-20'));
		expect(sent).toEqual([{ from: '2026-11-01', to: '2027-01-20' }]);
		click(box);
		answer(days(), days({ field: 'bundle.sellsUntil' }));
		turnTo('2026-12-30');
		expect(shut('2026-12-30')).not.toBeNull();
		click(box);
		click(clear());
		expect(sent.at(-1)).toEqual({ from: '', to: '' });
		expect(clear()).toBeNull();
	});

	it('a first day that is fixed stays, with no cross: every click is the end', () => {
		const held = { from: '2026-12-31', to: '2027-01-10' };
		const { box, click, answer, cell, turnTo, sent, clear, time } = setup({
			...COUPON,
			from: `${held.from}T11:00`,
			to: `${held.to}T23:59`,
			fixedStart: true,
			noEnd: true,
		});
		expect(clear()).toBeNull();
		expect([listed(time('from')), listed(time('to'))]).toEqual([
			['Starts at', true],
			['Ends at', false],
		]);
		click(box);
		answer(moments(), moments({ first: null }));
		turnTo('2027-01-05');
		click(cell('2027-01-05'));
		expect(sent).toEqual([{ from: '2026-12-31T11:00', to: '2027-01-05T23:59' }]);
	});

	it('leaves its label out where the page says it elsewhere, but never its name', () => {
		const said = setup({ labelClass: 'form-label' });
		expect(text(said.root.querySelector('.form-label'))).toBe('Sells');
		const { root, box } = setup({ labelled: false });
		expect(root.querySelector('.form-label-title')).toBeNull();
		expect(box.getAttribute('aria-label')).toBe('Sells: Start date → End date');
	});

	it('keeps both times together, so neither falls to a line of its own, each under its own label', () => {
		const { root, time } = setup({ ...COUPON, from: '2027-01-02T00:00', to: '2027-01-05T23:59' });
		// The day's last minute is a time like the others: "End of the day (11:59 pm)" is wider than its list.
		expect(
			[time('from'), time('to')].map((list) => text(list.querySelector('.select2-selection__rendered'))),
		).toEqual(['12:00 am', '11:59 pm']);
		const [first, last] = [...root.querySelectorAll('select2')];
		expect(first?.parentElement?.parentElement).toBe(last?.parentElement?.parentElement);
		// A time list draws empty labels of its own.
		expect(
			[...root.querySelectorAll<HTMLLabelElement>('label:not(select2 label)')].map((label) => [
				label.htmlFor,
				text(label),
			]),
		).toEqual([
			['cpn', 'Valid'],
			[first?.id, 'Starts at'],
			[last?.id, 'Ends at'],
		]);
	});

	it('an end without a beginning shows and stays; a beginning without its end says that one is still to come', () => {
		const until = setup({ to: '2027-01-31', savedTo: '2027-01-31', noEnd: true });
		expect(text(until.box)).toBe('Until 31 Jan 2027');
		until.click(until.box);
		until.answer(days(), days({ first: null }));
		until.click(until.box);
		expect(until.sent).toEqual([]);
		until.click(until.box);
		until.answer(days(), days({ first: null }));
		until.click(until.cell('2026-12-31'));
		until.turnTo('2027-01-05');
		until.click(until.cell('2027-01-05'));
		expect(until.sent).toEqual([{ from: '2026-12-31', to: '2027-01-05' }]);

		const open = setup({ from: '2027-01-08', savedFrom: '2027-01-08' });
		expect(text(open.box)).toBe('8 Jan 2027 → …');
	});

	it('fills a new entry’s days in, and its end only where it must have one', () => {
		const both = setup({ filled: true, required: true });
		both.answer(days(), days({ first: null }));
		expect(both.range()).toEqual({ from: '2026-12-31', to: '2026-12-31' });
		expect(both.sent).toEqual([
			{ from: '2026-12-31', to: '' },
			{ from: '2026-12-31', to: '2026-12-31' },
		]);

		const start = setup({ filled: true, required: true, noEnd: true });
		expect(asked.map(({ field }) => field)).toEqual(['bundle.sellsFrom']);
		start.answer(days());
		expect(start.range()).toEqual({ from: '2026-12-31', to: '' });
	});

	it('goes by the form’s own limit for the last day, which hangs on the first', () => {
		const { box, click, answer, cell, turnTo, shut } = setup({
			toLimits: (from: string) => ({ last: from ? [{ on: `${from.slice(0, 8)}20`, why: 'too_long' }] : [] }),
		});
		click(box);
		answer(days(), days({ first: null }));
		turnTo('2027-01-10');
		expect(shut('2027-01-21')).toBeNull();
		click(cell('2027-01-10'));
		expect([shut('2027-01-20'), shut('2027-01-21') === null]).toEqual([null, false]);
	});

	it('refuses days the form put here itself, and says so before it is sent', () => {
		const { fixture, answer, note, root } = setup({ from: '2026-12-01', to: '2027-01-14' });
		expect(fixture.componentInstance.invalid()).toBe(false);
		answer(days(), days({ first: null }));
		expect(fixture.componentInstance.invalid()).toBe(true);
		expect(note()).toContain('has already passed');
		expect(root.querySelector('a')?.classList).toContain('is-invalid');
	});

	it('works without the limits when they can’t be read, and says why no day works', () => {
		const failed = setup();
		failed.click(failed.box);
		for (const one of asked.splice(0)) one.answer.error(new Error('offline'));
		failed.draw();
		expect(failed.line()).toMatch(/^The limits could not be read/);
		failed.click(failed.cell('2026-12-01'));
		failed.click(failed.cell('2026-12-05'));
		expect(failed.sent).toEqual([{ from: '2026-12-01', to: '2026-12-05' }]);

		const none = setup();
		none.click(none.box);
		none.answer(
			days({ last: { on: '2026-06-30', why: 'after_today' } }),
			days({ first: null, last: { on: '2026-06-30', why: 'after_today' } }),
		);
		expect(none.line()).toMatch(/^No day can be chosen now/);
		none.click(none.cell('2026-12-31'));
		expect(none.sent).toEqual([]);
	});

	it('locked, it shows its days and opens nothing', () => {
		const { box, click, key, menu, clear } = setup({ from: '2027-01-08', to: '2027-01-14', disabled: true });
		click(box);
		key('Enter');
		expect(menu().classList.contains('show')).toBe(false);
		expect([box.getAttribute('aria-disabled'), box.tabIndex, clear(), asked.length]).toEqual(['true', -1, null, 0]);
	});

	it('tells a tapped grey day’s reason in the line, until the next click', () => {
		const { box, click, answer, cell, line } = setup();
		click(box);
		answer(days(), days({ first: null }));
		const before = line();
		click(cell('2026-12-30').querySelector('.pe-auto'));
		expect(line()).toBe(cell('2026-12-30').querySelector('.pe-auto')?.getAttribute('title'));
		click(cell('2026-12-31'));
		expect(line()).not.toBe(before);
	});

	it('speaks Bengali throughout', () => {
		const { box, click, answer, noEnd } = setup({ from: '2027-01-08', to: '2027-01-14', noEnd: true }, 'bn');
		expect(text(box)).toBe('8 জানু – 14 জানু 2027');
		click(box);
		answer(days(), days({ first: null }));
		expect(text(noEnd())).toBe('শেষ তারিখ নেই 8 জানু 2027 থেকে');
	});
});

describe('a range of moments', () => {
	it('counts from the first day’s first minute to the last one’s end, and its times stand beside it', () => {
		const { box, click, answer, cell, turnTo, sent, time, draw } = setup({ ...COUPON, noEnd: true });
		// Without a day there is no time to pick.
		expect([listed(time('from')), listed(time('to'))]).toEqual([
			['Starts at', true],
			['Ends at', true],
		]);
		pickRow(time('from'), '10:00');
		pickRow(time('to'), '21:00');
		expect(sent).toEqual([]);
		click(box);
		answer(moments(), moments({ first: null }));
		turnTo('2027-01-08');
		click(cell('2027-01-08'));
		click(cell('2027-01-14'));
		expect(sent.at(-1)).toEqual({ from: '2027-01-08T00:00', to: '2027-01-14T23:59' });
		pickRow(time('from'), '10:00');
		draw();
		pickRow(time('to'), '21:00');
		draw();
		expect(sent.at(-1)).toEqual({ from: '2027-01-08T10:00', to: '2027-01-14T21:00' });
		expect(text(box)).toBe('8 Jan – 14 Jan 2027');
		// Other days keep the times.
		click(box);
		answer(moments(), moments({ first: null }));
		click(cell('2027-01-10'));
		click(cell('2027-01-12'));
		expect(sent.at(-1)).toEqual({ from: '2027-01-10T10:00', to: '2027-01-12T21:00' });
	});

	it('from today it starts at the first time still to come, and its end is judged by that start', () => {
		const { box, click, answer, cell, sent, time, draw } = setup(COUPON);
		click(box);
		answer(moments(), moments({ first: null }));
		click(cell('2026-12-31'));
		click(cell('2026-12-31'));
		expect(sent).toEqual([{ from: '2026-12-31T10:30', to: '2026-12-31T23:59' }]);
		// A time before now, one after the end and one that is none of its rows are not taken.
		pickRow(time('from'), '09:00');
		pickRow(time('to'), '10:15');
		pickRow(time('to'), 'soon');
		expect(sent).toHaveLength(1);
		pickRow(time('to'), '12:00');
		draw();
		expect(sent.at(-1)).toEqual({ from: '2026-12-31T10:30', to: '2026-12-31T12:00' });
	});

	it('the end has no time while there is no end', () => {
		const { time } = setup({ ...COUPON, from: '2027-01-08T10:00', savedFrom: '2027-01-08T10:00', noEnd: true });
		expect([listed(time('from')), listed(time('to'))]).toEqual([
			['Starts at', false],
			['Ends at', true],
		]);
	});
});

describe('in a pop-up', () => {
	@Component({
		imports: [RangeBox],
		template: `
			<app-range-box
				fromField="bundle.sellsFrom"
				toField="bundle.sellsUntil"
				label="Sells"
				[from]="from()"
				(changed)="from.set($event.from)"
			/>
		`,
	})
	class Popup {
		readonly from = signal('');
		readonly range = viewChild.required(RangeBox);
	}

	it('goes into the calendar from the keyboard, and Esc or a press in it is the calendar’s alone', () => {
		testing();
		const modal = TestBed.inject(NgbModal).open(Popup, { animation: false });
		const dismissed = vi.fn();
		modal.dismissed.subscribe(dismissed);
		const draw = () => {
			TestBed.tick();
			vi.advanceTimersByTime(20);
			TestBed.tick();
		};
		draw();
		const box = document.querySelector('ngb-modal-window app-range-box a') as HTMLElement;
		const press = (key: string, on: Element) => {
			on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
			draw();
		};
		press('Enter', box);
		for (const one of asked.splice(0)) one.answer.next(days({ first: null }));
		draw();
		const menu = document.querySelector('body > div [ngbdropdownmenu]') as HTMLElement;
		expect(menu.contains(document.activeElement)).toBe(true);
		menu.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		menu.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
		press('Escape', document.activeElement as Element);
		expect([menu.classList.contains('show'), dismissed.mock.calls.length]).toEqual([false, 0]);
		expect(document.activeElement).toBe(box);
		press('Escape', box);
		expect(dismissed).toHaveBeenCalledOnce();
	});
});
