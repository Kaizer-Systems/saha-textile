// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbDate, type NgbDropdown } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setDateLanguage } from '@core/i18n/date-language';
import { dayValue } from '@shared/ui/date-box/date-box-i18n';

import { PeriodPicker } from './period-picker';
import english from '../../../../../public/assets/i18n/en.json';

import type { DateBoundsView } from '@saha-textile/contracts';

const dateWords = Object.fromEntries(Object.entries(english).filter(([key]) => key.startsWith('date_')));

/**
 * Payfix (REQUEST-24): the same picker as a form field: a range or a single day that may lie ahead, shown in the
 * admin's dates on a form box, and a month picked from a list.
 */
function setup(inputs: Record<string, unknown>) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			PeriodPicker,
			TranslocoTestingModule.forRoot({
				langs: { en: { ...dateWords, start_date: 'Start date', end_date: 'End date' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(PeriodPicker);
	for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
	fixture.detectChanges();
	const picker = fixture.componentInstance;
	const picked: unknown[] = [];
	const months: string[] = [];
	picker.picked.subscribe((value) => picked.push(value));
	picker.month.subscribe((value) => months.push(value));
	const menu = { close: vi.fn() };
	const root = fixture.nativeElement as HTMLElement;
	return { fixture, picker, picked, months, menu, dropdown: menu as unknown as NgbDropdown, root };
}

afterEach(() => {
	setDateLanguage('en');
	vi.useRealTimers();
});

describe('the period picker as a form field', () => {
	it('opens on the range it is given and shows it in the page’s words on a form box', () => {
		const { fixture, picker, root } = setup({
			choices: [],
			start: 'custom',
			range: { from: '2026-12-18', to: '2026-12-19' },
			display: (from: string, to: string) => `${from.slice(8)}–${to.slice(8)} Dec`,
			anchorClass: 'form-select',
		});
		expect(picker.fromDate()).toEqual(new NgbDate(2026, 12, 18));
		expect(picker.label()).toBe('18–19 Dec');
		const anchor = root.querySelector('a') as HTMLElement;
		expect(anchor.className).toContain('form-select');
		expect(anchor.textContent?.trim()).toBe('18–19 Dec');
		anchor.click();
		fixture.detectChanges();
		// Only the dates: no list of periods.
		expect(root.querySelectorAll('[ngbdropdownitem]')).toHaveLength(0);
	});

	it('leaves a press in its menu to the page around it: only a box for a from and an until keeps it', () => {
		const { root } = setup({ choices: [], start: 'custom' });
		const heard = vi.fn();
		root.addEventListener('mousedown', heard);
		(root.querySelector('[ngbdropdownmenu]') as HTMLElement).dispatchEvent(
			new MouseEvent('mousedown', { bubbles: true }),
		);
		expect(heard).toHaveBeenCalledOnce();
	});

	it('lets days ahead be picked when asked, still within the range limit', () => {
		vi.useFakeTimers({ now: new Date(2026, 11, 2, 12) });
		const { picker } = setup({ future: true });
		expect(picker.isDateDisabled({ year: 2026, month: 12, day: 25 })).toBe(false);
	});

	it('picks a single day with one click, and its box shows that day', () => {
		const { fixture, picker, picked, menu, dropdown, root } = setup({ single: true, start: 'custom', choices: [] });
		picker.onDateSelection(new NgbDate(2026, 12, 25), dropdown);
		expect(picked).toEqual([{ period: 'custom', from: '2026-12-25', to: '2026-12-25' }]);
		expect(menu.close).toHaveBeenCalledOnce();
		(root.querySelector('a') as HTMLElement).click();
		fixture.detectChanges();
		const box = root.querySelector('.custom-dt-picker input') as HTMLInputElement;
		expect([root.querySelectorAll('.custom-dt-picker').length, box.placeholder, box.value]).toEqual([
			1,
			'Pick a date',
			'25 Dec 2026',
		]);
		expect(box.getAttribute('aria-label')).toBe('Start date');
	});

	it('writes the days in words, in the page’s language, while they are picked and after', () => {
		const { picker, dropdown } = setup({ future: true, start: 'custom', choices: ['custom'] });
		setDateLanguage('bn');
		picker.onDateSelection(new NgbDate(2026, 5, 11), dropdown);
		expect(picker.picking()).toBe('11 মে 2026 → …');
		picker.onDateSelection(new NgbDate(2026, 5, 15), dropdown);
		expect([picker.picking(), picker.label()]).toEqual(['11 মে 2026 → 15 মে 2026', '11 মে – 15 মে 2026']);
	});

	it('lists months to pick, names the one shown, and sends the one picked', () => {
		const { fixture, picker, months, menu, dropdown, root } = setup({
			months: ['2026-12', '2026-11'],
			monthValue: '2026-11',
			monthName: (m: string) => (m === '2026-11' ? 'November 2026' : 'December 2026'),
			anchorClass: 'form-select',
		});
		expect(picker.label()).toBe('November 2026');
		(root.querySelector('a') as HTMLElement).click();
		fixture.detectChanges();
		const items = [...root.querySelectorAll('button[ngbdropdownitem]')] as HTMLElement[];
		expect(items.map((b) => [b.textContent?.trim(), b.classList.contains('active')])).toEqual([
			['December 2026', false],
			['November 2026', true],
		]);
		expect(root.querySelectorAll('.custom-dt-picker')).toHaveLength(0);
		picker.chooseMonth('2026-12', dropdown);
		expect(months).toEqual(['2026-12']);
		expect(menu.close).toHaveBeenCalledOnce();
	});

	it('names a month by its code unless told how', () => {
		const { picker, root } = setup({ months: ['2026-12'], monthValue: '2026-12' });
		expect(picker.label()).toBe('2026-12');
		expect(root.querySelector('[toolNarrow]')).toBeNull();
	});

	it('keeps the month’s short name ready for a toolbar short of room (K2 A)', () => {
		const { root } = setup({
			months: ['2026-12', '2026-11'],
			monthValue: '2026-11',
			monthName: () => 'November 2026',
			monthShortName: (m: string) => (m === '2026-11' ? 'Nov 2026' : 'Dec 2026'),
		});
		const anchor = root.querySelector('a') as HTMLElement;
		expect(
			[...anchor.querySelectorAll('span')].map((s) => [
				s.hasAttribute('toolwide') ? 'wide' : 'narrow',
				s.textContent?.trim(),
				s.classList.contains('d-none'),
			]),
		).toEqual([
			['wide', 'November 2026', false],
			['narrow', 'Nov 2026', true],
		]);
	});
});

describe('the custom range: one box and one calendar in the menu (RC A, owner 5 Dec)', () => {
	const dayIn = (root: HTMLElement, n: number) =>
		[...root.querySelectorAll<HTMLElement>('.custom-dp-dropdown .custom-day')].find(
			(cell) => cell.textContent?.trim() === String(n),
		) as HTMLElement;
	const shaded = (root: HTMLElement) =>
		[...root.querySelectorAll<HTMLElement>('.custom-dp-dropdown .custom-day.range')].map((cell) =>
			Number(cell.textContent?.trim()),
		);

	it('opens the calendar in the menu, shades the days up to the pointer, and applies on the second click', () => {
		vi.useFakeTimers({ now: new Date(2026, 10, 20, 12), toFake: ['Date'] });
		const { fixture, picker, picked, root } = setup({ start: 'custom', choices: ['custom'] });
		const anchor = root.querySelector('a') as HTMLElement;
		// Nothing is drawn while the menu is shut.
		expect(root.querySelector('ngb-datepicker')).toBeNull();
		anchor.click();
		fixture.detectChanges();

		// One box with no calendar button, and the calendar in the menu, in the theme's look.
		const boxes = root.querySelectorAll<HTMLInputElement>('.custom-dt-picker input');
		expect(boxes).toHaveLength(1);
		const box = boxes[0];
		expect([box.placeholder, box.value, box.getAttribute('aria-label')]).toEqual([
			'Start date → End date',
			'',
			'Start date → End date',
		]);
		expect(root.querySelectorAll('.custom-dt-picker button')).toHaveLength(0);
		const calendar = root.querySelector('.custom-dp-dropdown ngb-datepicker') as HTMLElement;
		expect(calendar.closest('[ngbdropdownmenu]')).not.toBeNull();
		expect(
			['dropdown-menu', 'show', 'position-static', 'shadow-none', 'w-100'].every((c) =>
				calendar.classList.contains(c),
			),
		).toBe(true);

		// First click: the start.
		dayIn(root, 9).click();
		fixture.detectChanges();
		expect(box.value).toBe('9 Nov 2026 → …');
		expect(picked).toEqual([]);

		// Pointing at the 12th shades the 9th to the 12th; leaving the day shades the start alone.
		dayIn(root, 12).dispatchEvent(new MouseEvent('mouseenter'));
		fixture.detectChanges();
		expect(shaded(root)).toEqual([9, 10, 11, 12]);
		dayIn(root, 12).dispatchEvent(new MouseEvent('mouseleave'));
		fixture.detectChanges();
		expect(shaded(root)).toEqual([9]);

		// Second click: the end; the range goes out, the menu shuts and the calendar goes with it.
		dayIn(root, 12).dispatchEvent(new MouseEvent('mouseenter'));
		dayIn(root, 12).click();
		fixture.detectChanges();
		expect(picked).toEqual([{ period: 'custom', from: '2026-11-09', to: '2026-11-12' }]);
		expect(root.querySelector('ngb-datepicker')).toBeNull();
		expect(picker.label()).toBe('9 Nov – 12 Nov 2026');
		expect(box.value).toBe('9 Nov 2026 → 12 Nov 2026');

		// Opened again: drawn afresh on the range picked, with nothing left shaded by the pointer.
		expect(picker.hoveredDate()).not.toBeNull();
		anchor.click();
		fixture.detectChanges();
		expect(picker.hoveredDate()).toBeNull();
		expect(shaded(root)).toEqual([9, 10, 11, 12]);
	});

	it('says the first and last day a list can show, and why the others are grey (date rules, Q4)', () => {
		const limits: DateBoundsView = {
			field: 'order.orderedOn',
			meaning: 'view',
			grain: 'day',
			first: { on: '2025-03-31', why: 'before_books' },
			last: { on: '2026-05-08', why: 'after_today' },
			shut: [],
			posts: [],
			asOf: '2026-05-08T04:55:00.000Z',
			today: '2026-05-08',
			horizonMonths: 12,
			staffBackDays: 7,
			opensOn: '2026-05-08',
		};
		const range = { from: '2025-03-31', to: '2025-04-02' };
		const { fixture, picker, picked, root, dropdown } = setup({
			start: 'custom',
			choices: ['custom'],
			limits,
			range,
		});
		(root.querySelector('a') as HTMLElement).click();
		fixture.detectChanges();
		const line = () => root.querySelector('.help-text')?.textContent?.trim().replace(/\s+/g, ' ');
		expect(line()).toBe(
			'31 Mar 2025 – 8 May 2026: from the books start’s eve (the opening balances) to today. Up to 24 months at a time.'.replace(
				'’',
				"'",
			),
		);
		const cell = (n: number) => dayIn(root, n).closest('.ngb-dp-day') as HTMLElement;
		expect(cell(28).classList.contains('disabled')).toBe(true);
		expect(cell(28).querySelector('[title]')?.getAttribute('title')).toBe('Before the books start (1 Apr 2025)');
		expect(cell(28).getAttribute('aria-label')).toBe('Fri, 28 Mar 2025, Before the books start (1 Apr 2025)');
		expect(cell(31).classList.contains('disabled')).toBe(false);
		// The first day and two years are up: the days past that say so.
		fixture.componentRef.setInput('limits', { ...limits, last: { on: '2028-01-01', why: 'after_today' } });
		picker.onDateSelection(new NgbDate(2025, 3, 31), dropdown);
		expect(picker.why('2027-03-31')).toBeNull();
		expect(picker.why('2027-04-01')).toBe('Past 31 Mar 2027, the longest range at one time');
		picker.onDateSelection(new NgbDate(2027, 4, 1), dropdown);
		expect(picked).toEqual([]);
		// One day is never too long.
		fixture.componentRef.setInput('single', true);
		fixture.detectChanges();
		expect(line()).not.toContain('24 months');
		// A list nothing limits has no line.
		fixture.componentRef.setInput('limits', { ...limits, first: null, last: null });
		fixture.detectChanges();
		expect(line()).toBeUndefined();
	});

	it('asks what day it is each time it opens, and follows the range its page holds', () => {
		vi.useFakeTimers({ now: new Date('2026-05-08T18:00:00.000Z'), toFake: ['Date'] });
		const { fixture, picker, root } = setup({ start: 'custom', choices: ['custom'], range: null });
		const tomorrow = { year: 2026, month: 5, day: 9 };
		expect([picker.isDateDisabled(tomorrow), picker.why('2026-05-09'), picker.fromDate()]).toEqual([
			true,
			null,
			null,
		]);
		// Midnight in India passes; the page was left open.
		vi.setSystemTime(new Date('2026-05-08T18:31:00.000Z'));
		(root.querySelector('a') as HTMLElement).click();
		expect(picker.isDateDisabled(tomorrow)).toBe(false);
		expect(picker.today()).toEqual(new NgbDate(2026, 5, 9));

		fixture.componentRef.setInput('range', { from: '2026-04-01', to: '2026-04-30' });
		fixture.detectChanges();
		expect([picker.fromDate(), picker.toDate()]).toEqual([new NgbDate(2026, 4, 1), new NgbDate(2026, 4, 30)]);
		// The same days in a new object leave a half-made pick alone.
		picker.fromDate.set(new NgbDate(2026, 4, 9));
		fixture.componentRef.setInput('range', { from: '2026-04-01', to: '2026-04-30' });
		fixture.detectChanges();
		expect(picker.fromDate()).toEqual(new NgbDate(2026, 4, 9));
		fixture.componentRef.setInput('range', null);
		fixture.detectChanges();
		expect([picker.fromDate(), picker.toDate()]).toEqual([null, null]);
	});

	describe('while the page’s own days are on their way', () => {
		const opened = (inputs: Record<string, unknown> = {}) => {
			vi.useFakeTimers({ now: new Date(2026, 10, 20, 12), toFake: ['Date'] });
			const page = setup({ start: 'custom', choices: ['custom'], range: null, ...inputs });
			const press = (at: HTMLElement) => {
				at.click();
				page.fixture.detectChanges();
			};
			const turn = () => press(page.root.querySelector('a') as HTMLElement);
			turn();
			return {
				...page,
				shut: turn,
				click: (n: number) => press(dayIn(page.root, n)),
				arrives: (from: string, to: string) => {
					page.fixture.componentRef.setInput('range', { from, to });
					page.fixture.detectChanges();
				},
				days: () => [page.picker.fromDate(), page.picker.toDate()].map((day) => day && dayValue(day)),
			};
		};

		it('keeps the first day somebody has clicked, and the next click is its last', () => {
			const { root, picked, click, arrives } = opened();
			click(9);
			// The limits have been read: the page fills in the days it opens on.
			arrives('2026-11-01', '2026-11-20');
			expect(root.querySelector<HTMLInputElement>('.custom-dt-picker input')?.value).toBe('9 Nov 2026 → …');
			click(12);
			expect(picked).toEqual([{ period: 'custom', from: '2026-11-09', to: '2026-11-12' }]);
		});

		it('shows the page’s days once the menu shuts without a last one', () => {
			const { click, arrives, shut, days } = opened();
			click(9);
			arrives('2026-11-01', '2026-11-20');
			// Another first day, before that one.
			click(5);
			expect(days()).toEqual(['2026-11-05', null]);
			shut();
			expect(days()).toEqual(['2026-11-01', '2026-11-20']);
		});

		it('keeps no first day that the limits which came with them shut', () => {
			const { fixture, click, arrives, days } = opened();
			const before = (on: string) =>
				fixture.componentRef.setInput('limits', {
					meaning: 'view',
					grain: 'day',
					first: { on, why: 'before_books' },
					last: { on: '2026-11-20', why: 'after_today' },
					shut: [],
					today: '2026-11-20',
				});
			click(9);
			before('2026-11-09');
			arrives('2026-11-09', '2026-11-20');
			expect(days()).toEqual(['2026-11-09', null]);
			before('2026-11-10');
			arrives('2026-11-10', '2026-11-20');
			expect(days()).toEqual(['2026-11-10', '2026-11-20']);
		});

		it('leaves them out once a period is chosen in place of days', () => {
			const { root, click, arrives, days } = opened({ choices: ['last_month', 'custom'] });
			click(9);
			arrives('2026-11-01', '2026-11-20');
			(root.querySelector('button.dropdown-item') as HTMLElement).click();
			expect(days()).toEqual([null, null]);
		});

		it('shows them at once where the menu is shut, though a first day was left in it', () => {
			const { click, arrives, shut, days } = opened();
			click(9);
			shut();
			expect(days()).toEqual(['2026-11-09', null]);
			arrives('2026-11-01', '2026-11-20');
			expect(days()).toEqual(['2026-11-01', '2026-11-20']);
		});

		it('follows the page where nobody has clicked, and again after a whole pick', () => {
			const { click, arrives, days } = opened();
			arrives('2026-11-01', '2026-11-20');
			expect(days()).toEqual(['2026-11-01', '2026-11-20']);
			click(9);
			click(12);
			arrives('2026-11-02', '2026-11-03');
			expect(days()).toEqual(['2026-11-02', '2026-11-03']);
		});
	});

	describe('with no end', () => {
		/** What a rule's or an offer's days may be on 8 May 2026: from today, a year ahead. */
		const ahead: DateBoundsView = {
			field: 'saleEvent.startsAt',
			meaning: 'validity',
			grain: 'day',
			first: { on: '2026-05-08', why: 'before_now' },
			last: { on: '2029-05-08', why: 'beyond_horizon' },
			shut: [],
			posts: [],
			opensOn: '2026-05-08',
			asOf: '2026-05-08T04:55:00.000Z',
			today: '2026-05-08',
			horizonMonths: 36,
			staffBackDays: 7,
		};
		const field = { start: 'custom', choices: [], noEnd: true, limits: ahead };
		const row = (root: HTMLElement) => root.querySelector('[ngbdropdownitem]') as HTMLButtonElement;
		const read = (root: HTMLElement) =>
			(root.querySelector('.custom-dt-picker input') as HTMLInputElement | null)?.value;

		it('takes a first day and "No end", and says so in the closed field', () => {
			const { fixture, picker, picked, root } = setup(field);
			expect(root.querySelector('a')?.textContent?.trim()).toBe('Start date → End date');
			(root.querySelector('a') as HTMLElement).click();
			fixture.detectChanges();
			expect(row(root).textContent?.replace(/\s+/g, ' ').trim()).toBe('No end pick the first day first');
			expect(row(root).getAttribute('aria-disabled')).toBe('true');
			// Whatever became of the row in the page, there is nothing to run from yet.
			picker.chooseNoEnd({ close: vi.fn() } as unknown as NgbDropdown);
			expect(picked).toEqual([]);

			dayIn(root, 11).click();
			fixture.detectChanges();
			expect(row(root).textContent?.replace(/\s+/g, ' ').trim()).toBe('No end from 11 May 2026');
			expect([picker.label(), row(root).getAttribute('aria-disabled')]).toEqual(['', null]);
			row(root).click();
			fixture.detectChanges();
			expect(picked).toEqual([{ period: 'custom', from: '2026-05-11' }]);
			expect(root.querySelector('a')?.textContent?.trim()).toBe('From 11 May 2026, no end');
			expect(root.querySelector('.show')).toBeNull();
		});

		it('shows a saved range with no end, its days shaded on, and starts anew with the next click', () => {
			const { fixture, picker, picked, menu, dropdown, root } = setup({
				...field,
				range: { from: '2027-01-01', to: '' },
			});
			expect(root.querySelector('a')?.textContent?.trim()).toBe('From 1 Jan 2027, no end');
			(root.querySelector('a') as HTMLElement).click();
			fixture.detectChanges();
			expect(read(root)).toBe('1 Jan 2027 → No end');
			expect(row(root).classList.contains('active')).toBe(true);
			picker.hoveredDate.set(new NgbDate(2027, 1, 9));
			expect([picker.isInside(new NgbDate(2027, 1, 20)), picker.isHovered(new NgbDate(2027, 1, 5))]).toEqual([
				true,
				false,
			]);
			picker.onDateSelection(new NgbDate(2027, 1, 4), dropdown);
			fixture.detectChanges();
			expect([read(root), row(root).classList.contains('active')]).toEqual(['4 Jan 2027 → …', false]);
			// The page's own range stays in the field until a choice is complete.
			expect(picker.label()).toBe('From 1 Jan 2027, no end');
			// An offer may run longer than a report shows.
			picker.onDateSelection(new NgbDate(2029, 5, 8), dropdown);
			expect(picked).toEqual([{ period: 'custom', from: '2027-01-04', to: '2029-05-08' }]);
			expect(menu.close).toHaveBeenCalledOnce();
			expect(root.querySelector('.help-text')?.textContent).not.toContain('at a time');
		});

		it('keeps a first day that is past, so one click gives a running rule its end', () => {
			const { fixture, picker, picked, dropdown } = setup({ ...field, range: { from: '2025-04-01', to: '' } });
			picker.onDateSelection(new NgbDate(2026, 5, 31), dropdown);
			expect(picked).toEqual([{ period: 'custom', from: '2025-04-01', to: '2026-05-31' }]);
			// Its end moved again: the first day still stays.
			fixture.componentRef.setInput('range', { from: '2025-04-01', to: '2026-05-31' });
			fixture.detectChanges();
			picker.onDateSelection(new NgbDate(2026, 6, 30), dropdown);
			expect(picked[1]).toEqual({ period: 'custom', from: '2025-04-01', to: '2026-06-30' });
		});

		it('offers no such row, and never reads a range as open, where the page didn’t ask for it', () => {
			const { picker, root } = setup({ ...field, noEnd: false, range: { from: '2027-01-01', to: '' } });
			expect([row(root), picker.label(), picker.endless()]).toEqual([null, '', false]);
		});
	});

	it('keeps "Custom range…" on the anchor for a page that shows the dates itself (RC2 A)', () => {
		const { picker } = setup({
			choices: ['custom'],
			start: 'custom',
			range: { from: '2026-11-09', to: '2026-11-20' },
			rangeOnAnchor: false,
		});
		expect(picker.fromDate()).toEqual(new NgbDate(2026, 11, 9));
		expect(picker.label()).toBe('');
	});
});

describe('the period picker held by its page', () => {
	it('shows the range its page holds, and nothing for half a range', () => {
		const { fixture, picker } = setup({
			choices: [],
			start: 'custom',
			range: { from: '2026-12-09', to: '2026-12-09' },
		});
		expect(picker.label()).toBe('9 Dec 2026');
		fixture.componentRef.setInput('range', { from: '2026-12-09', to: '' });
		expect(picker.label()).toBe('');
	});
});
