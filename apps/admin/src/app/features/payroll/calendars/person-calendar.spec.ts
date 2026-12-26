import { ApplicationRef, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal, NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttendanceGateway } from '@core/accounts/attendance.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { pickRow, timeIn } from '@shared/ui/time-box/time-box.testing';

import { PAYROLL_REFUSALS } from '../payroll-refusals.testing';
import { PersonCalendar, phoneKinds } from './person-calendar';

import type { AttendanceDay, PersonCalendar as PersonCalendarData } from '@saha-textile/contracts';

/**
 * Section 14 (K A): one person's calendar: the month with every kind of day, the legend, the side panel; the year;
 * on a phone the month compact and a day's sheet, where the person asks for a change, withdraws it or asks for leave.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();
const rec = (day: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `rina_${day}`,
	employeeId: 'rina',
	day,
	locationId: 'g',
	status: 'present',
	leaveKey: null,
	inAt: at(day, '10:25'),
	outAt: at(day, '19:38'),
	lateMinutes: 0,
	markedBy: 'adm_rina',
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
const pending = (over: Partial<NonNullable<AttendanceDay['pending']>> = {}): NonNullable<AttendanceDay['pending']> => ({
	status: 'present',
	leaveKey: null,
	inAt: at('2026-12-01', '10:20'),
	outAt: at('2026-12-01', '19:40'),
	reason: 'The machine missed me',
	askedBy: 'adm_rina',
	askedAt: '2026-12-02T05:00:00.000Z',
	...over,
});
const DAYS: AttendanceDay[] = [
	rec('2026-11-30'),
	rec('2026-11-04', { outAt: at('2026-11-04', '18:50') }),
	rec('2026-12-01', { inAt: null, outAt: null, markedBy: null, pending: pending() }),
	rec('2026-12-02', { status: 'incomplete', outAt: null, inAt: at('2026-12-02', '10:52'), lateMinutes: 12 }),
	rec('2026-12-07', {
		status: 'leave',
		leaveKey: 'CL',
		inAt: null,
		outAt: null,
		markedBy: null,
		changedBy: 'adm_owner',
	}),
	rec('2026-12-09', {
		inAt: null,
		outAt: null,
		markedBy: null,
		pending: pending({ status: 'half', leaveKey: 'CL', inAt: null, outAt: null, reason: '' }),
	}),
	rec('2026-07-01', {
		status: 'leave',
		leaveKey: 'ML',
		inAt: null,
		outAt: null,
		markedBy: null,
		changedBy: 'adm_owner',
	}),
];

/** Rina's calendar for a range, as the API reads it. */
function calendarOf(from: string, to: string, over: Partial<PersonCalendarData> = {}): PersonCalendarData {
	return {
		employee: {
			id: 'rina',
			name: 'Rina Das',
			code: 'ST-002',
			designation: 'Sales associate',
			department: 'Sales',
			locationId: 'g',
			locationName: 'Gariahat store',
			shift: { key: 'DAY', name: 'Day shift', start: '10:30', end: '19:30', graceMinutes: 10 },
			joinedOn: '2019-03-11',
			leftOn: null,
		},
		today: '2026-12-02',
		askFrom: null,
		from,
		to,
		days: DAYS.filter((d) => d.day >= from && d.day <= to),
		offDays: ['2026-11-29', '2026-12-06', '2026-12-13'],
		holidays: [{ day: '2026-12-25', name: 'Christmas Day' }],
		closures: [],
		extraDays: [{ day: '2026-12-20', reason: 'Wedding sale', rules: [] }],
		unmarkedDays: ['2026-12-01'],
		lockedMonths: ['2026-11'],
		leaveTypes: [
			{ key: 'CL', name: 'Casual leave', onRequest: false },
			{ key: 'ML', name: 'Maternity leave', onRequest: true },
			{ key: 'EL', name: 'Earned leave', onRequest: false },
		],
		leave: [
			// L A: the API's left is before what waits; the panel shows it after (4 · 2 · 4, as P11).
			{ key: 'EL', name: 'Earned leave', taken: 1, waiting: 3, left: 23.5 },
			{ key: 'CL', name: 'Casual leave', taken: 4, waiting: 2, left: 6 },
			{ key: 'LOP', name: 'Leave without pay', taken: 1, waiting: 0, left: null },
			{ key: 'ML', name: 'Maternity leave', taken: 0, waiting: 0, left: null },
			{ key: 'ZZ', name: 'Odd', taken: 1, waiting: 0, left: 0 },
			{ key: 'AA', name: 'Aye', taken: 0, waiting: 1, left: 1 },
		],
		months: [
			{
				month: '2026-11',
				present: 17,
				late: 2,
				early: 1,
				half: 1,
				unpaid: 3,
				payslip: { status: 'posted', netPaise: 1_281_500 },
			},
			{ month: '2026-12', present: 0, late: 1, early: 0, half: 0, unpaid: 0, payslip: null },
			{
				month: '2026-10',
				present: 20,
				late: 0,
				early: 0,
				half: 0,
				unpaid: 0,
				payslip: { status: 'paid', netPaise: 1_200_000 },
			},
		],
		revisions: [{ from: '2026-07-01', beforeINR: 13800, afterINR: 14500 }],
		approvers: ['Subhajit Mondal'],
		holidaysAhead: [{ day: '2026-12-25', name: 'Christmas Day' }],
		...over,
	};
}

interface Options {
	employeeId?: string;
	phone?: boolean;
	permissions?: string[];
	over?: Partial<PersonCalendarData>;
	bare?: boolean;
	never?: boolean;
}

async function calendar(options: Options = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.cal-test-panel').forEach((n) => n.remove());
	const listeners: ((e: { matches: boolean }) => void)[] = [];
	vi.stubGlobal(
		'matchMedia',
		options.phone === undefined
			? undefined
			: vi.fn(() => ({
					matches: options.phone,
					addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.push(fn),
					removeEventListener: vi.fn(),
				})),
	);
	const gateway = {
		personCalendar: vi.fn((_: string, from: string, to: string) =>
			options.never ? NEVER : of(calendarOf(from, to, options.over)),
		),
		myCalendar: vi.fn((from: string, to: string) =>
			options.never ? NEVER : of(calendarOf(from, to, options.over)),
		),
		withdrawMine: vi.fn(() => of({})),
		askMyChange: vi.fn((_day: string, _change: unknown) => of({})),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const opened: { close: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> }[] = [];
	const render = (content: TemplateRef<unknown>, ref: unknown) => {
		const view = content.createEmbeddedView({ $implicit: ref });
		TestBed.inject(ApplicationRef).attachView(view);
		view.detectChanges();
		const holder = document.createElement('div');
		holder.className = 'cal-test-panel';
		holder.append(...(view.rootNodes as Node[]));
		document.body.append(holder);
	};
	let closeSheet: (v: unknown) => void = () => undefined;
	const offcanvas = {
		dismiss: vi.fn(() => closeSheet('dismissed')),
		open: vi.fn((content: TemplateRef<unknown>) => {
			const result = new Promise((_, reject) => (closeSheet = reject));
			const ref = { result, dismiss: () => closeSheet('dismissed') };
			render(content, ref);
			return ref;
		}),
	};
	const modals = {
		open: vi.fn((content: TemplateRef<unknown>) => {
			const ref = { close: vi.fn(), dismiss: vi.fn() };
			opened.push(ref);
			render(content, ref);
			return ref;
		}),
	};
	TestBed.configureTestingModule({
		imports: [
			PersonCalendar,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: AttendanceGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbOffcanvas, useValue: offcanvas },
			{ provide: NgbModal, useValue: modals },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['payroll.index']) } },
		],
	});
	if (options.bare) TestBed.overrideComponent(PersonCalendar, { set: { template: '' } });
	const fixture = TestBed.createComponent(PersonCalendar);
	if (options.employeeId !== undefined) fixture.componentRef.setInput('employeeId', options.employeeId);
	fixture.componentRef.setInput('anchor', '2026-11-02');
	fixture.detectChanges();
	if (options.never) for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
	else await settle(fixture);
	const c = fixture.componentInstance;
	const leave: unknown[] = [];
	c.applyLeave.subscribe((x) => leave.push(x));
	const find = <T extends HTMLElement = HTMLElement>(s: string) => fixture.nativeElement.querySelector(s) as T | null;
	const all = (s: string) => [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(s)];
	const go = async (fn: () => void) => {
		fn();
		fixture.detectChanges();
		await settle(fixture);
	};
	return { fixture, c, gateway, notifier, offcanvas, modals, opened, listeners, leave, find, all, go };
}
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
const inPanel = <T extends HTMLElement = HTMLElement>(s: string) =>
	([...document.querySelectorAll('.cal-test-panel')].at(-1)?.querySelector(s) as T | null) ?? null;

/**
 * Each test draws the whole person's calendar; on a loaded machine (the coverage run saw load averages of 75 to 114) a test passed
 * Vitest's 5 s, and a test cut off keeps running under the next one. 20 s, as the attendance page's and the console's.
 */
describe('a person’s calendar (K A)', { timeout: 20_000 }, () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
		vi.setSystemTime(new Date('2026-12-02T05:35:00.000Z'));
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('reads the person’s month (the weeks around it), every kind of day, the legend and the side panel', async () => {
		const { c, gateway, find, all } = await calendar({ employeeId: 'rina' });
		expect(gateway.personCalendar).toHaveBeenCalledWith('rina', '2026-10-26', '2026-12-06');
		expect([c.mine(), c.month(), c.label(), c.approver()]).toEqual([
			false,
			'2026-11',
			'November 2026',
			'Subhajit Mondal',
		]);
		expect(text(find('#cal_person_2026-11-04 .badge'))).toBe('cal_early_n');
		expect(find('#cal_person_2026-11-04 .cal-lock')).not.toBeNull();
		expect(text(find('#cal_person_2026-12-01 .cal-ask-badge'))).toBe('?');
		expect(find('#cal_person_2026-12-01 .cal-ask-badge')?.getAttribute('title')).toBe('cal_change_asked_title');
		expect(text(find('#cal_person_2026-12-01 .badge'))).toBe('cal_kind_unmarked');
		expect(text(find('#cal_person_2026-11-29'))).toContain('cal_kind_off');
		expect(text(find('.text-muted'))).toBe('cal_pick_hint');
		// The legend: every kind, leave types in use (maternity only once taken).
		expect(c.legend().map((r) => r.label)).toEqual(['cal_group_worked', 'cal_group_leave', 'cal_group_days']);
		expect(c.legend()[1]?.items.map((i) => ('kind' in i ? i.kind : ''))).toEqual([
			'leave:CL',
			'leave:EL',
			'asked',
			'change',
		]);
		expect(c.leaveRows().map((l) => [l.key, l.cls])).toEqual([
			['CL', 'bg-info text-dark'],
			['EL', 'cal-lv-el'],
			['LOP', 'cal-lv-lop'],
			['AA', 'bg-secondary'],
			['ZZ', 'bg-secondary'],
		]);
		expect(all('#cal_person_leave tbody tr').map((tr) => [...tr.children].map((td) => text(td)).join(' '))).toEqual(
			['CL 4 2 4', 'EL 1 3 20.5', 'LOP 1 0 —', 'AA 0 1 0', 'ZZ 1 0 0'],
		);
		expect([text(find('#cal_person_month_card h6')), text(find('#cal_person_payslip b'))]).toEqual([
			'November',
			'₹12,815.00',
		]);
		expect(find('#cal_person_payslip_open')?.getAttribute('href')).toBe('/payroll/runs/2026-11/payslips/rina');
		expect(text(find('.card.mb-0 .text-nowrap'))).toBe('25 Dec');
		expect(find('.text-muted.mt-2')).toBeNull();
	});

	it('sums the month shown once it is over, else the last month over; hides what is not there', async () => {
		// The payslip opens with See payroll; the books' permissions do not open it (23 Dec 2026).
		const { c, go, find } = await calendar({
			employeeId: 'rina',
			permissions: ['accounts.index'],
			over: { holidaysAhead: [] },
		});
		expect(find('#cal_person_payslip_open')).toBeNull();
		await go(() => c.anchor.set('2026-12-02'));
		expect(c.summary()?.month).toBe('2026-11');
		await go(() => c.anchor.set('2026-10-05'));
		expect(c.summary()?.month).toBe('2026-10');
		await go(() => c.anchor.set('2026-08-05'));
		expect([c.summary(), find('#cal_person_month_card')]).toEqual([null, null]);
		expect(find('.card.mb-0')).toBeNull();
		const joiner = await calendar({
			employeeId: 'rina',
			over: { employee: { ...calendarOf('a', 'b').employee, joinedOn: '2026-11-16' } },
		});
		expect(text(joiner.find('#cal_person_leave .text-muted.mt-2'))).toBe('cal_joined_note');
		expect(joiner.c.joinedWords()).toBe('16 Nov 2026');
	});

	it('picks days on a manager’s calendar for the head’s buttons, and moves by months or years', async () => {
		const { c, go, find } = await calendar({ employeeId: 'rina' });
		find('#cal_person_2026-11-18')?.click();
		find('#cal_person_2026-11-16')?.click();
		await go(() => undefined);
		expect([c.picked(), find('#cal_person_2026-11-16')?.className]).toEqual([
			['2026-11-16', '2026-11-18'],
			expect.stringContaining('cal-pick'),
		]);
		// L A (P14): the days picked over the month, and Apply leave for them.
		expect(text(find('#cal_person_picked'))).toBe('lv_days_picked');
		expect(c.pickedWords()).toBe('lv_days_picked');
		const applied: unknown[] = [];
		c.applyLeave.subscribe((d) => applied.push(d));
		find('#cal_person_apply')?.click();
		expect(applied).toEqual([{ from: '2026-11-16', to: '2026-11-18', days: ['2026-11-16', '2026-11-18'] }]);
		find('#cal_person_2026-11-16')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(c.picked()).toEqual(['2026-11-18']);
		expect(c.pickedWords()).toBe('lv_day_picked');
		c.picked.set(['2026-11-17', '2026-11-18']);
		expect(c.pickedWords()).toBe('lv_days_picked');
		c.picked.set([]);
		expect(c.pickedWords()).toBe('');
		await go(() => c.move(1));
		expect(c.anchor()).toBe('2026-12-01');
		await go(() => c.move(0));
		expect(c.anchor()).toBe('2026-12-02');
	});

	it('draws the year: twelve small months by status, each month’s payslip, the pay revision marked', async () => {
		const { c, go, find, all, gateway } = await calendar({ employeeId: 'rina' });
		await go(() => find('#cal_person_year')?.click());
		expect(gateway.personCalendar).toHaveBeenLastCalledWith('rina', '2026-04-01', '2027-03-31');
		expect([c.view(), c.yearLabel(), c.year().length, c.year()[5]?.name]).toEqual([
			'year',
			'Apr 2026 – Mar 2027',
			12,
			'Sep 2026',
		]);
		expect(
			c
				.year()
				.map((m) => m.badge.text)
				.slice(6, 9),
		).toEqual(['cal_payslip_paid', 'cal_payslip_posted', 'cal_run_none']);
		expect(all('.cal-mark').length).toBe(2);
		expect(text(find('small.text-muted.ms-2'))).toBe('cal_pay_revised');
		expect(c.revision()).toEqual({ from: '2026-07-01', beforeINR: 13800, afterINR: 14500 });
		expect([
			c.money(14500),
			find('#cal_person_year_2026-07 .cal-dot-leave')?.style.getPropertyValue('--cal-c'),
		]).toEqual(['14,500', '#212529']);
		expect(c.legend()[2]?.items.map((i) => ('kind' in i ? i.kind : ''))).toEqual([
			'off',
			'holiday',
			'closed',
			'today',
			'upcoming',
			'locked',
		]);
		await go(() => c.move(1));
		expect(c.anchor()).toBe('2027-11-01');
		await go(() => c.move(-1));
		find('#cal_person_year_2026-12')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await go(() => undefined);
		expect([c.view(), c.anchor()]).toEqual(['month', '2026-12-01']);
		await go(() => c.view.set('year'));
		find('#cal_person_year_2026-11')?.click();
		expect(c.anchor()).toBe('2026-11-01');
		const none = await calendar({ employeeId: 'rina', over: { revisions: [] } });
		await none.go(() => none.c.view.set('year'));
		expect([none.c.revision(), none.find('small.text-muted.ms-2')]).toEqual([null, null]);
	});

	it('shows My calendar with its own dates row; a day opens its sheet', async () => {
		const { c, gateway, find, go, offcanvas } = await calendar();
		expect([c.mine(), gateway.myCalendar.mock.calls[0]]).toEqual([true, ['2026-10-26', '2026-12-06']]);
		expect(find('#cal_me_earlier')).toBeNull();
		await go(() => c.anchor.set('2026-12-02'));
		find('#cal_person_2026-12-01')?.click();
		await go(() => undefined);
		expect(offcanvas.open).toHaveBeenCalledWith(expect.anything(), {
			position: 'end',
			panelClass: 'cal-sheet',
			ariaLabelledBy: 'cal_sheet_title',
		});
		expect(c.sheetDay()).toBe('2026-12-01');
		const own = await calendar({});
		own.fixture.componentRef.setInput('ownNav', true);
		await own.go(() => undefined);
		own.find('#cal_me_later')?.click();
		await own.go(() => undefined);
		expect([own.c.anchor(), text(own.find('b.ms-1'))]).toEqual(['2026-12-01', 'December 2026']);
		own.find('#cal_me_today')?.click();
		own.find('#cal_me_earlier')?.click();
		expect(own.c.anchor()).toBe('2026-11-01');
		await own.go(() => own.c.view.set('year'));
		expect(own.find('b.ms-1')).toBeNull();
	});

	it('on a phone: the month compact, the legend of what it shows, a day’s sheet from the bottom (P09, P09b)', async () => {
		const { c, find, all, go, offcanvas, listeners, gateway, notifier } = await calendar({ phone: true });
		await go(() => c.anchor.set('2026-12-02'));
		expect([c.phone(), text(find('#cal_phone_label'))]).toEqual([true, 'December 2026']);
		expect(text(find('#cal_phone_2026-12-02 .badge'))).toBe('+12');
		expect(find('#cal_phone_2026-12-01 .cal-ask-badge')).not.toBeNull();
		expect(find('#cal_phone_2026-12-20 .ri-add-circle-line')).not.toBeNull();
		expect(c.legend()).toEqual([{ label: '', items: expect.any(Array) }]);
		expect(c.legend()[0]?.items.map((i) => ('kind' in i ? i.kind : ''))).toEqual([
			'present',
			'late',
			'unmarked',
			'leave:CL',
			'asked',
			'change',
			'off',
			'holiday',
			'extra',
			'today',
			'upcoming',
		]);
		find('#cal_phone_later')?.click();
		find('#cal_phone_earlier')?.click();
		await go(() => undefined);
		find('#cal_phone_2026-12-01')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await go(() => undefined);
		expect(offcanvas.open).toHaveBeenCalledWith(expect.anything(), {
			position: 'bottom',
			panelClass: 'cal-sheet',
			ariaLabelledBy: 'cal_sheet_title',
		});
		const s = c.sheetInfo();
		expect([s?.title, s?.shift, s?.what, s?.pendingLeave, s?.mayAsk, s?.mayLeave]).toEqual([
			'Tue, 1 Dec 2026',
			'Day shift 10:30–19:30',
			'cal_st_present, cal_in_time, cal_out_time',
			false,
			false,
			true,
		]);
		expect(text(inPanel('#cal_sheet_pending'))).toBe(
			'cal_kind_change · cal_st_present, cal_in_time, cal_out_time · “The machine missed me” · cal_waiting_for',
		);
		(inPanel('#cal_sheet_withdraw') as HTMLButtonElement).click();
		await go(() => undefined);
		expect([gateway.withdrawMine.mock.calls[0], notifier.showSuccess.mock.calls[0]]).toEqual([
			['2026-12-01'],
			['cal_withdrawn'],
		]);
		gateway.withdrawMine.mockReturnValueOnce(
			throwError(() => ({ error: { message: 'attendance_nothing_waiting' } })),
		);
		await c.withdraw('2026-12-01');
		expect(notifier.showError).toHaveBeenCalledWith('Nothing waits on that day any more.');
		listeners[0]?.({ matches: false });
		expect(c.phone()).toBe(false);
		expect(all('#cal_phone').length).toBe(1);
	});

	it('asks for leave on a day, and words leave asked in the sheet', async () => {
		const { c, go, leave } = await calendar({ phone: true });
		await go(() => c.anchor.set('2026-12-02'));
		await go(() => c.openSheet('2026-12-09'));
		const s = c.sheetInfo();
		expect([s?.pendingLeave, s?.mayLeave, s?.what]).toEqual([true, false, 'cal_st_half']);
		expect([
			text(inPanel('#cal_sheet_pending b')),
			text(inPanel('#cal_sheet_withdraw')),
			inPanel('#cal_sheet_leave'),
		]).toEqual(['cal_leave_asked', 'cal_withdraw_leave', null]);
		await go(() => c.openSheet('2026-12-04'));
		(inPanel('#cal_sheet_leave') as HTMLButtonElement).click();
		expect(leave).toEqual([{ from: '2026-12-04', to: '2026-12-04' }]);
		const unnamed = await calendar({ phone: true, over: { approvers: [] } });
		await unnamed.go(() => unnamed.c.anchor.set('2026-12-02'));
		await unnamed.go(() => unnamed.c.openSheet('2026-12-01'));
		expect(text(inPanel('#cal_sheet_pending'))).toContain('cal_waiting_approval');
		expect(unnamed.c.weeks().length).toBe(5);
	});

	it('asks for a change to a past day: the day’s form, sent to wait for the approver; refused in its words', async () => {
		const { c, go, gateway, notifier, opened } = await calendar({
			phone: true,
			over: { days: [], lockedMonths: [] },
		});
		await go(() => c.openSheet('2026-11-30'));
		expect(c.sheetInfo()?.mayAsk).toBe(true);
		(inPanel('#cal_sheet_ask') as HTMLButtonElement).click();
		await go(() => undefined);
		expect(c.form()).toEqual({
			day: '2026-11-30',
			status: 'present',
			leaveKey: '',
			inTime: '10:30',
			outTime: '19:30',
			reason: '',
		});
		expect([
			text(inPanel('.modal-title')),
			inPanel<HTMLButtonElement>('#cal_day_send')?.disabled,
			text(inPanel('.alert-warning')),
		]).toEqual(['cal_ask_change · Mon, 30 Nov 2026', true, 'cal_ask_goes_to']);
		expect([timeIn(inPanel('#cal_day_in')), timeIn(inPanel('#cal_day_out'))]).toEqual(['10:30', '19:30']);
		// The minute the machine should have kept is picked; the hour stays.
		pickRow(inPanel('#cal_day_in_minute'), '20');
		pickRow(inPanel('#cal_day_out_minute'), '40');
		c.setForm({ reason: 'The machine missed me' });
		await c.sendAsk();
		expect(gateway.askMyChange).toHaveBeenCalledWith('2026-11-30', {
			status: 'present',
			leaveKey: null,
			inAt: at('2026-11-30', '10:20'),
			outAt: at('2026-11-30', '19:40'),
			reason: 'The machine missed me',
		});
		expect([notifier.showSuccess.mock.calls.at(-1), opened[0]?.close]).toEqual([
			['cal_change_sent'],
			opened[0]?.close,
		]);
		expect(opened[0]?.close).toHaveBeenCalled();
		c.setForm({ status: 'leave', leaveKey: 'CL', inTime: '' });
		await go(() => undefined);
		expect([c.worked('leave'), c.worked('half')]).toEqual([false, true]);
		gateway.askMyChange.mockReturnValueOnce(throwError(() => ({ error: { message: 'attendance_already_asked' } })));
		await c.sendAsk();
		expect(gateway.askMyChange).toHaveBeenLastCalledWith('2026-11-30', {
			status: 'leave',
			leaveKey: 'CL',
			inAt: null,
			outAt: null,
			reason: 'The machine missed me',
		});
		expect(notifier.showError).toHaveBeenCalledWith('Something already waits on this day; withdraw it first.');
		c.setForm({ status: 'leave', leaveKey: '' });
		await c.sendAsk();
		expect(gateway.askMyChange.mock.calls.at(-1)?.[1]).toMatchObject({ leaveKey: null });
		c.form.set(null);
		c.setForm({ reason: 'x' });
		await c.sendAsk();
		expect(gateway.askMyChange).toHaveBeenCalledTimes(3);
	});

	it('offers nothing on a day too old to ask about, and says from which day on they may (date rules)', async () => {
		const { c, go } = await calendar({
			phone: true,
			over: { days: [], lockedMonths: [], askFrom: '2026-11-25' },
		});
		const sheet = async (day: string) => {
			await go(() => c.openSheet(day));
			return [
				inPanel('#cal_sheet_ask')?.tagName ?? null,
				inPanel('#cal_sheet_leave')?.tagName ?? null,
				text(inPanel('#cal_sheet_too_old')) ?? null,
			];
		};
		expect(await sheet('2026-11-24')).toEqual([null, null, 'cal_ask_from']);
		expect(c.sheetInfo()?.tooOld).toBe('2026-11-25');
		expect(await sheet('2026-11-25')).toEqual(['BUTTON', 'BUTTON', null]);
		// Before joining nothing is said: there was no day to ask about.
		expect(await sheet('2019-03-10')).toEqual([null, null, null]);
	});

	it('opens no sheet or form before their templates are there; with no day open there is no sheet', async () => {
		const { c, offcanvas, modals } = await calendar({ bare: true });
		c.openSheet('2026-12-01');
		c.openAsk('2026-12-01');
		expect([offcanvas.open.mock.calls.length, modals.open.mock.calls.length, c.form()?.day]).toEqual([
			0,
			0,
			'2026-12-01',
		]);
		expect(c.sheetInfo()?.day).toBe('2026-12-01');
		c.sheetDay.set('');
		expect(c.sheetInfo()).toBeNull();
		expect(phoneKinds({ cls: 'cal-upcoming', ks: 'asked', badge: false, icon: null, leaveKey: null })).toEqual([
			'asked',
			'upcoming',
		]);
	});

	it('shows nothing while the calendar is still being read; Today is today here', async () => {
		const { c } = await calendar({ never: true, phone: true });
		expect([c.weeks(), c.phoneWeeks(), c.leaveRows(), c.summary(), c.revision(), c.year(), c.approver()]).toEqual([
			[],
			[],
			[],
			null,
			null,
			[],
			'',
		]);
		expect(c.legend()).toEqual([{ label: '', items: [] }]);
		expect([c.yearStart(), c.joinedWords()]).toEqual(['2026-04-01', '']);
		expect([c.recordOf('2026-12-01'), c.leaveNames().size, c['locked']().size]).toEqual([null, 0, 0]);
		c.move(0);
		expect(c.anchor()).toBe('2026-12-02');
		c.openAsk('2026-11-30');
		expect(c.form()).toMatchObject({ inTime: '', outTime: '' });
	});

	it('names a shift without a name by its hours in the day’s sheet', async () => {
		const own = calendarOf('a', 'b').employee;
		const { c, go } = await calendar({
			phone: true,
			over: { employee: { ...own, shift: { ...own.shift, name: '' } } },
		});
		await go(() => c.openSheet('2026-11-30'));
		expect(c.sheetInfo()?.shift).toBe('10:30–19:30');
	});

	it('reads the clock each minute, and stops when it goes', async () => {
		const { c, fixture } = await calendar({ phone: true });
		const before = c.now().getTime();
		vi.advanceTimersByTime(60_000);
		expect(c.now().getTime() - before).toBe(60_000);
		fixture.destroy();
	});
});
