// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbDate, type NgbDropdown } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PeriodPicker } from './period-picker';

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
				langs: { en: { start_date: 'Start date', end_date: 'End date' } },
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

afterEach(() => vi.useRealTimers());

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
			'yyyy-mm-dd',
			'2026-12-25',
		]);
		expect(box.getAttribute('aria-label')).toBe('Start date');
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
		expect(box.value).toBe('2026-11-09 → …');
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
		expect(picker.label()).toBe('2026-11-09 – 2026-11-12');
		expect(box.value).toBe('2026-11-09 → 2026-11-12');

		// Opened again: drawn afresh on the range picked, with nothing left shaded by the pointer.
		expect(picker.hoveredDate()).not.toBeNull();
		anchor.click();
		fixture.detectChanges();
		expect(picker.hoveredDate()).toBeNull();
		expect(shaded(root)).toEqual([9, 10, 11, 12]);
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
		expect(picker.label()).toBe('2026-12-09 – 2026-12-09');
		fixture.componentRef.setInput('range', { from: '2026-12-09', to: '' });
		expect(picker.label()).toBe('');
	});
});
