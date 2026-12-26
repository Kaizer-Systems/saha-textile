import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttendanceGateway } from '@core/accounts/attendance.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { PAYROLL_REFUSALS } from '../payroll-refusals.testing';
import { LeaveForm } from './leave-form';

import type { AttendanceDay, LeaveFormType, LeaveFormView, LeavePick, PersonCalendar } from '@saha-textile/contracts';

/**
 * Section 15 (L A): the leave form for yourself (P11) and for someone (P12), on its page and in a panel (P14, P14b):
 * the types, the month to pick days on (click or drag), each day's part, the line before Save, who decides, Save, the
 * balance and the requests waiting with Withdraw.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const type = (key: string, over: Partial<LeaveFormType> = {}): LeaveFormType => ({
	key,
	name: `${key} leave`,
	paid: 'full',
	given: 'kept',
	onRequestDays: null,
	halfDays: true,
	noticeDays: null,
	countOffsBetween: false,
	canGoNegative: false,
	taken: 4,
	waiting: 2,
	left: 6,
	...over,
});
const FORM: LeaveFormView = {
	employee: { id: 'rina', name: 'Rina Das', code: 'ST-002', locationId: 'g', locationName: 'Gariahat store' },
	today: '2026-12-02',
	open: { first: null, last: null },
	outcome: 'self',
	approvers: [{ name: 'Subhajit Mondal', role: 'Store manager' }],
	types: [
		type('EL', { name: 'Earned leave', halfDays: false, noticeDays: 7, left: 23.5, waiting: 3 }),
		type('CL', { name: 'Casual leave' }),
		type('CO', { name: 'Compensatory off', given: 'earned', left: 0, waiting: 0 }),
		type('ML', {
			name: 'Maternity leave',
			given: 'on_request',
			onRequestDays: 182,
			halfDays: false,
			left: null,
			waiting: 0,
		}),
		type('LOP', { name: 'Leave without pay', paid: 'unpaid', given: 'unpaid', left: null, waiting: 0 }),
	],
	requests: [
		{
			id: 'rina_2026-12-09',
			leaveKey: 'CL',
			askedAt: '2026-12-02T05:30:00.000Z',
			mine: true,
			days: [{ day: '2026-12-09', part: 'first' }],
		},
		{
			id: 'rina_2026-12-18',
			leaveKey: 'CL',
			askedAt: '2026-12-01T20:00:00.000Z',
			mine: false,
			days: [
				{ day: '2026-12-18', part: 'full' },
				{ day: '2026-12-19', part: 'second' },
			],
		},
	],
};
const day = (d: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `rina_${d}`,
	employeeId: 'rina',
	day: d,
	locationId: 'g',
	status: 'absent',
	leaveKey: null,
	inAt: null,
	outAt: null,
	lateMinutes: 0,
	markedBy: null,
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
const asked = (d: string) =>
	day(d, {
		pending: {
			status: 'leave',
			leaveKey: 'CL',
			inAt: null,
			outAt: null,
			reason: 'Wedding',
			askedBy: 'adm_rina',
			askedAt: '2026-12-02T05:30:00.000Z',
		},
	});
const CAL = {
	today: '2026-12-02',
	employee: {
		id: 'rina',
		joinedOn: '2019-03-11',
		leftOn: null,
		shift: { start: '10:30', end: '19:30', graceMinutes: 10 },
	},
	offDays: ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27'],
	holidays: [{ day: '2026-12-25', name: 'Christmas Day' }],
	closures: [],
	extraDays: [],
	lockedMonths: [],
	days: [asked('2026-12-18')],
} as unknown as PersonCalendar;
const ORG = {
	locations: [{ id: 'g', name: 'Gariahat store' }],
	people: [
		{ id: 'moumita', name: 'Moumita Ghosh', code: 'ST-003', locationId: 'g' },
		{ id: 'rina', name: 'Rina Das', code: 'ST-002', locationId: 'g' },
		{ id: 'far', name: 'Far', code: 'ST-002', locationId: 'zz' },
	],
	leaveTypes: [
		{ key: 'EL', name: 'Earned leave', onRequest: false },
		{ key: 'CL', name: 'Casual leave', onRequest: false },
	],
	days: [
		{ day: '2026-12-06', off: true, holiday: null, extraDays: [] },
		{ day: '2026-12-20', off: true, holiday: null, extraDays: [{ locationId: 'g', reason: 'Sale', rules: [] }] },
		{ day: '2026-12-25', off: false, holiday: 'Christmas Day', extraDays: [] },
	],
};

interface Options {
	mode?: 'self' | 'someone';
	variant?: 'page' | 'panel';
	employeeId?: string;
	picker?: boolean;
	form?: Partial<LeaveFormView> | 'fails' | 'never';
	start?: LeavePick[];
	saveFails?: boolean;
	withdrawFails?: boolean;
	note?: string;
	withReason?: boolean;
}

async function make(options: Options = {}) {
	TestBed.resetTestingModule();
	const gateway = {
		leaveForm: vi.fn(() =>
			options.form === 'fails'
				? throwError(() => ({ status: 404, error: { message: 'attendance_no_employee' } }))
				: options.form === 'never'
					? NEVER
					: of({ ...FORM, ...(options.form ?? {}) }),
		),
		myCalendar: vi.fn(() => of(CAL)),
		personCalendar: vi.fn(() => of(CAL)),
		overview: vi.fn(() => of(ORG)),
		requestLeave: vi.fn(() =>
			options.saveFails ? throwError(() => ({ status: 400, error: { message: 'leave_not_enough' } })) : of([]),
		),
		withdrawLeave: vi.fn(() =>
			options.withdrawFails
				? throwError(() => ({ status: 404, error: { message: 'attendance_nothing_waiting' } }))
				: of({ withdrawn: 1 }),
		),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			LeaveForm,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS, bn: {} },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: AttendanceGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(LeaveForm);
	const set = fixture.componentRef.setInput.bind(fixture.componentRef);
	if (options.mode) set('mode', options.mode);
	if (options.variant) set('variant', options.variant);
	if (options.employeeId) set('employeeId', options.employeeId);
	if (options.picker !== undefined) set('picker', options.picker);
	if (options.start) set('start', options.start);
	if (options.note) set('note', options.note);
	if (options.withReason !== undefined) set('withReason', options.withReason);
	fixture.detectChanges();
	await settle(fixture);
	const f = fixture.componentInstance;
	const done = vi.fn();
	const cancelled = vi.fn();
	f.done.subscribe(done);
	f.cancelled.subscribe(cancelled);
	const find = <T extends HTMLElement = HTMLElement>(s: string) => fixture.nativeElement.querySelector(s) as T | null;
	const all = (s: string) => [...fixture.nativeElement.querySelectorAll(s)] as HTMLElement[];
	const press = async (d: string) => {
		find(`#lv_cal_${d}`)?.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1 }));
		document.dispatchEvent(new PointerEvent('pointerup'));
		await settle(fixture);
	};
	const drag = async (from: string, to: string) => {
		find(`#lv_cal_${from}`)?.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1 }));
		find(`#lv_cal_${to}`)?.dispatchEvent(new PointerEvent('pointerenter'));
		document.dispatchEvent(new PointerEvent('pointerup'));
		await settle(fixture);
	};
	return { fixture, f, gateway, notifier, find, all, press, drag, done, cancelled };
}
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
/** A type card's pill, name, figure and rule. */
const parts = (label: Element) =>
	[...label.querySelectorAll('.badge, .text-nowrap, b, small')].map((n) => text(n)).join('|');

/**
 * Each test draws the whole leave form; on a loaded machine (the coverage run saw load averages of 75 to 114) a test passed
 * Vitest's 5 s, and a test cut off keeps running under the next one. 20 s, as the attendance page's and the console's.
 */
describe('the leave form (L A)', { timeout: 20_000 }, () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
		vi.setSystemTime(new Date('2026-12-02T05:35:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('for yourself (P11): the types as a grid, the month, the balance and the requests waiting', async () => {
		const { f, find, all, gateway } = await make();
		expect(gateway.leaveForm).toHaveBeenCalledWith(null);
		expect(gateway.myCalendar).toHaveBeenCalledWith('2026-11-30', '2027-01-03');
		expect(gateway.overview).not.toHaveBeenCalled();
		expect(all('.cal-types label').map(parts)).toEqual([
			'CL|Casual leave|lv_left|lv_card_half · lv_card_no_notice',
			'EL|Earned leave|lv_left|lv_card_whole · lv_card_notice',
			'CO|Compensatory off|lv_left_none|lv_card_earned',
			'ML|Maternity leave|lv_on_request|lv_card_weeks · lv_card_whole',
			'LOP|Leave without pay|lv_no_balance|lv_card_unpaid',
		]);
		// The first type that may be picked; a type with none left is off.
		expect(f.leaveKey()).toBe('CL');
		expect(find<HTMLInputElement>('#lv_type_CO')?.disabled).toBe(true);
		expect(text(find('#lv_month'))).toBe('December 2026');
		expect(
			all('#lv_balance tbody tr').map((r) => [...r.querySelectorAll('td')].map((c) => text(c)).join('|')),
		).toEqual([
			'CL Casual|4|2|4',
			'EL Earned|4|3|20.5',
			'CO Comp. off|4|0|0',
			'LOP No pay|4|0|—',
			'ML Maternity|4|0|lv_on_request_cap',
		]);
		expect(f.waiting().map((w) => [w.when, w.line, w.mine])).toEqual([
			['Wed 9 Dec', 'lv_n_half · lv_asked_on', true],
			['Fri 18 – Sat 19 Dec', 'lv_n_days · lv_asked_on', false],
		]);
		expect(all('#lv_waiting button').length).toBe(1);
		expect(text(find('#lv_total'))).toBe('lv_total_none');
		expect(text(find('#lv_outcome'))).toBe('lv_goes_to');
		expect(find<HTMLButtonElement>('#lv_save')?.disabled).toBe(true);
		expect(find('#lv_rules')).not.toBeNull();
	});

	it('picks days by a click or a drag, each Full or a half, and takes them off again', async () => {
		const { f, press, drag, find, fixture } = await make();
		await press('2026-12-14');
		await press('2026-12-15');
		await press('2026-12-16');
		find('#lv_part_2026-12-16_first')?.click();
		await settle(fixture);
		expect(f.picks()).toEqual([
			{ day: '2026-12-14', part: 'full' },
			{ day: '2026-12-15', part: 'full' },
			{ day: '2026-12-16', part: 'first' },
		]);
		expect(text(find('#lv_cal_2026-12-16 .cal-pick-word'))).toBe('lv_pick_first');
		expect(text(find('#lv_total'))).toBe('lv_total_ok');
		await press('2026-12-14');
		find('#lv_remove_2026-12-15')?.click();
		await settle(fixture);
		expect(f.picks()).toEqual([{ day: '2026-12-16', part: 'first' }]);
		// A drag picks every open day across it, the day already asked (18 Dec) left out, backwards too.
		await drag('2026-12-21', '2026-12-17');
		expect(f.picks().map((p) => p.day)).toEqual([
			'2026-12-16',
			'2026-12-17',
			'2026-12-19',
			'2026-12-20',
			'2026-12-21',
		]);
		await drag('2026-12-22', '2026-12-23');
		expect(f.picks().map((p) => p.day)).toContain('2026-12-23');
		f.remove('2026-12-22');
		f.remove('2026-12-23');
		// A day already asked can't be picked; nothing happens on a let-go with no press.
		await press('2026-12-18');
		f.endDrag();
		f.overDrag(f.cells()[0]?.[0] as never);
		expect(f.picks()).toHaveLength(5);
		// The Sunday picked is skipped, struck through on the month and left out of the rows.
		expect(text(find('#lv_cal_2026-12-20'))).toContain('lv_skipped');
		expect(f.rows().map((r) => r.day)).not.toContain('2026-12-20');
	});

	it('greys the days leave can’t reach: too far back and too far ahead (date rules)', async () => {
		const { f, press } = await make({ form: { open: { first: '2026-12-14', last: '2026-12-16' } } });
		for (const day of ['2026-12-12', '2026-12-14', '2026-12-16', '2026-12-17']) await press(day);
		expect(f.picks().map((p) => p.day)).toEqual(['2026-12-14', '2026-12-16']);
		// Days handed in from a calendar are said to be outside, never silently kept.
		const sent = await make({
			form: { open: { first: '2026-12-14', last: null } },
			start: [{ day: '2026-12-11', part: 'full' }],
		});
		expect(text(sent.find('#lv_total'))).toBe('lv_why_too_far_back');
		expect(sent.find<HTMLButtonElement>('#lv_save')?.disabled).toBe(true);
	});

	it('turns halves into whole days when a type taken in whole days is picked, and says why', async () => {
		const { f, press, find, fixture } = await make();
		await press('2026-12-14');
		f.setPart('2026-12-14', 'second');
		find<HTMLInputElement>('#lv_type_EL')?.dispatchEvent(new Event('change'));
		await settle(fixture);
		expect([f.leaveKey(), f.picks()[0]?.part, f.halvesReset()]).toEqual(['EL', 'full', true]);
		expect(text(find('#lv_whole'))).toBe('lv_why_whole');
		expect(find<HTMLButtonElement>('#lv_part_2026-12-14_first')?.disabled).toBe(true);
		f.pickType('CL');
		expect(f.halvesReset()).toBe(false);
		// Before 9 Dec nothing can be picked for earned leave (7 days' notice).
		f.pickType('EL');
		fixture.detectChanges();
		await press('2026-12-04');
		expect(f.picks().map((p) => p.day)).toEqual(['2026-12-14']);
	});

	it('moves the month back and forth, and reads that month’s days', async () => {
		const { f, find, fixture, gateway } = await make();
		find('#lv_later')?.click();
		await settle(fixture);
		expect(f.month()).toBe('2027-01');
		expect(gateway.myCalendar).toHaveBeenLastCalledWith('2026-12-28', '2027-01-31');
		find('#lv_earlier')?.click();
		f.moveMonth(-1);
		expect(f.month()).toBe('2026-11');
	});

	it('saves the request and says so; a refusal says why in words', async () => {
		const ok = await make();
		await ok.press('2026-12-14');
		ok.f.reason.set('  Cousin’s wedding  ');
		ok.find('#lv_save')?.click();
		await settle(ok.fixture);
		expect(ok.gateway.requestLeave).toHaveBeenCalledWith(null, {
			leaveKey: 'CL',
			days: [{ day: '2026-12-14', part: 'full' }],
			reason: 'Cousin’s wedding',
		});
		expect(ok.notifier.showSuccess).toHaveBeenCalledWith('att_leave_asked');
		expect([ok.done.mock.calls.length, ok.f.picks(), ok.f.reason()]).toEqual([1, [], '']);
		// Nothing picked, nothing sent; Cancel says so.
		await ok.f.save();
		ok.fixture.detectChanges();
		ok.find<HTMLButtonElement>('#lv_cancel')?.click();
		expect([ok.gateway.requestLeave.mock.calls.length, ok.cancelled.mock.calls.length]).toEqual([1, 1]);
		const bad = await make({ saveFails: true });
		await bad.press('2026-12-14');
		await bad.f.save();
		expect(bad.notifier.showError).toHaveBeenCalledWith('Not enough leave left of this type.');
		expect(bad.f.busy()).toBe(false);
	});

	it('withdraws a waiting request asked by the person signed in', async () => {
		const ok = await make();
		ok.find('#lv_withdraw_2026-12-09')?.click();
		await settle(ok.fixture);
		expect(ok.gateway.withdrawLeave).toHaveBeenCalledWith(null, '2026-12-09');
		expect(ok.notifier.showSuccess).toHaveBeenCalledWith('cal_withdrawn');
		const bad = await make({ withdrawFails: true });
		await bad.f.withdraw('2026-12-09');
		expect(bad.notifier.showError).toHaveBeenCalledWith('Nothing waits on that day any more.');
	});

	it('shows one line in words when the form can’t be read, and ticks the clock each minute', async () => {
		const { find, f, fixture } = await make({ form: 'fails' });
		expect(text(find('#lv_problem'))).toBe(
			"Your login isn't linked to an employee. Ask the accountant to link it on your employee record.",
		);
		const before = f.now();
		vi.advanceTimersByTime(60_000);
		expect(f.now()).not.toBe(before);
		fixture.destroy();
	});

	it('for someone (P12): the person first in the select2, the form off until one is picked', async () => {
		const { f, find, all, gateway, fixture } = await make({ mode: 'someone' });
		expect(gateway.leaveForm).not.toHaveBeenCalled();
		expect(gateway.overview).toHaveBeenCalledWith({
			from: '2026-11-30',
			to: '2027-01-03',
			locationIds: [],
			department: '',
		});
		expect(f.people()).toEqual([
			{ id: 'far', name: 'Far', sub: 'ST-002' },
			{ id: 'rina', name: 'Rina Das', sub: 'Gariahat store · ST-002' },
			{ id: 'moumita', name: 'Moumita Ghosh', sub: 'Gariahat store · ST-003' },
		]);
		expect(find('#lv_pick_first')).not.toBeNull();
		expect(find('#lv_balance_none')).not.toBeNull();
		expect(find('.theme-form')?.classList.contains('opacity-50')).toBe(true);
		expect(all('.cal-types label').map(parts)).toEqual(['CL|Casual leave||', 'EL|Earned leave||']);
		expect([
			find('#lv_cal_2026-12-25')?.className,
			find('#lv_cal_2026-12-20')?.className,
			find('#lv_cal_2026-12-06')?.className,
			find('#lv_cal_2026-11-30')?.className,
		]).toEqual(['table-info', 'table-light', 'table-secondary', 'cal-other']);
		expect(text(find('#lv_rules'))).toBe('lv_rules_none');
		await (async () => {
			find('#lv_cal_2026-12-14')?.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1 }));
			document.dispatchEvent(new PointerEvent('pointerup'));
		})();
		expect(f.picks()).toEqual([]);
		f.pickPerson({ value: 'moumita' } as never);
		await settle(fixture);
		expect(gateway.leaveForm).toHaveBeenCalledWith('moumita');
		expect(gateway.personCalendar).toHaveBeenCalledWith('moumita', '2026-11-30', '2027-01-03');
		expect(f.hasPerson()).toBe(true);
		// The same person again changes nothing; cleared, the form is off again.
		f.picks.set([{ day: '2026-12-14', part: 'full' }]);
		f.pickPerson({ value: 'moumita' } as never);
		expect(f.picks()).toHaveLength(1);
		f.pickPerson({ value: null } as never);
		f.pickPerson({ value: undefined } as never);
		expect([f.employeeId(), f.picks()]).toEqual(['', []]);
	});

	it('says who decides for someone: the worklist (by name, or not), or at once', async () => {
		const asked = await make({ mode: 'someone', employeeId: 'moumita', form: { outcome: 'worklist' } });
		expect([text(asked.find('#lv_outcome')), asked.f.saveWords()]).toEqual([
			'lv_to_worklist lv_you_may_ask',
			'att_leave_ask',
		]);
		expect(asked.f.waiting()[0]?.line).toBe('lv_n_half · lv_you_asked_on');
		await asked.press('2026-12-14');
		await asked.f.save();
		expect(asked.gateway.requestLeave).toHaveBeenCalledWith('moumita', expect.anything());
		expect(asked.notifier.showSuccess).toHaveBeenCalledWith('att_leave_asked_for');
		await asked.f.withdraw('2026-12-09');
		expect(asked.gateway.withdrawLeave).toHaveBeenCalledWith('moumita', '2026-12-09');
		const nobody = await make({
			mode: 'someone',
			employeeId: 'moumita',
			form: { outcome: 'worklist', approvers: [] },
		});
		expect(nobody.f.outcome().text).toBe('lv_you_may_ask_none');
		const direct = await make({ mode: 'someone', employeeId: 'moumita', form: { outcome: 'direct' } });
		expect([text(direct.find('#lv_outcome')), direct.f.saveWords()]).toEqual([
			'lv_at_once lv_you_may_change',
			'att_leave_apply',
		]);
		await direct.press('2026-12-14');
		await direct.f.save();
		expect(direct.notifier.showSuccess).toHaveBeenCalledWith('att_leave_applied');
		const alone = await make({ form: { approvers: [] } });
		expect(alone.f.outcome().text).toBe('lv_goes_to_manager');
	});

	it('in a panel (P14, P14b): the days filled in, no month or rules, the note, why only when asked', async () => {
		const { f, find, gateway } = await make({
			mode: 'someone',
			variant: 'panel',
			picker: false,
			employeeId: 'rina',
			note: 'lv_from_roster',
			withReason: false,
			start: [
				{ day: '2027-01-05', part: 'full' },
				{ day: '2027-01-04', part: 'full' },
			],
		});
		expect(gateway.overview).not.toHaveBeenCalled();
		expect(f.month()).toBe('2027-01');
		expect(gateway.personCalendar).toHaveBeenCalledWith('rina', '2026-12-28', '2027-01-31');
		expect([
			find('#lv_cal'),
			find('#lv_rules'),
			find('#lv_reason'),
			find('#lv_balance'),
			find('#lv_person'),
		]).toEqual([null, null, null, null, null]);
		expect(text(find('p.small'))).toBe('lv_from_roster');
		expect(f.rows().map((r) => r.when)).toEqual(['Mon 4 Jan', 'Tue 5 Jan']);
	});

	it('reads the person’s days over the month shown and the days picked, before and after it', async () => {
		const { f, gateway, fixture } = await make({ start: [{ day: '2026-11-20', part: 'full' }] });
		f.month.set('2026-12');
		f.picks.set([
			{ day: '2026-11-20', part: 'full' },
			{ day: '2027-02-02', part: 'full' },
		]);
		fixture.detectChanges();
		await settle(fixture);
		expect(gateway.myCalendar).toHaveBeenLastCalledWith('2026-11-20', '2027-02-02');
	});

	it('picks no type when none may be picked', async () => {
		const { f, find } = await make({ form: { types: [type('CO', { given: 'earned', left: 0, waiting: 0 })] } });
		expect([f.leaveKey(), f.check(), find<HTMLInputElement>('#lv_type_CO')?.disabled]).toEqual(['', null, true]);
	});

	it('stays off while the form is read', async () => {
		const { f } = await make({ form: 'never' });
		expect([f.off(), f.data(), f.type(), f.check()]).toEqual([true, null, null, null]);
	});
});
