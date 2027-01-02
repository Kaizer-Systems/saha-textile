import { HttpErrorResponse } from '@angular/common/http';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttendanceGateway } from '@core/accounts/attendance.gateway';
import { AuthStore } from '@core/state/auth.store';

import { CalHeader } from './calendars/cal-header';
import { PersonCalendar } from './calendars/person-calendar';
import { EmployeeCalendarPage } from './employee-calendar-page';
import { LeavePanel } from './leave/leave-panel';

import type { PersonCalendar as PersonCalendarData } from '@saha-textile/contracts';

/**
 * Section 14 (K A): Employees › a person › Calendar: the person's header and tabs, the shared header with them picked,
 * their calendar; days picked go to Apply leave or Ask for a change on the attendance page.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const EMPLOYEE = {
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
};

async function page(
	options: { employee?: Partial<typeof EMPLOYEE>; fails?: unknown; seasons?: unknown[]; noStores?: boolean } = {},
) {
	TestBed.resetTestingModule();
	const params = new BehaviorSubject(convertToParamMap({ id: 'rina' }));
	const gateway = {
		personCalendar: vi.fn(() =>
			options.fails
				? throwError(() => options.fails)
				: of({ employee: { ...EMPLOYEE, ...options.employee } } as unknown as PersonCalendarData),
		),
		stores: vi.fn(() => (options.noStores ? NEVER : of([{ id: 'g', name: 'Gariahat store' }]))),
		overview: vi.fn(() =>
			of({
				departments: ['Sales'],
				people: [
					{ id: 'rina', name: 'Rina Das', code: 'ST-002', locationId: 'g' },
					{ id: 'x', name: 'Someone', code: '', locationId: 'zz' },
				],
				seasons: options.seasons ?? [
					{
						id: 'wed',
						name: { en: 'Wedding season 2026–27', bn: 'বিয়ের মরসুম' },
						from: '2026-11-15',
						to: '2027-02-15',
					},
					{ id: 'odd', name: {}, from: '2025-01-01', to: '2025-01-02' },
				],
			}),
		),
	};
	TestBed.configureTestingModule({
		imports: [
			EmployeeCalendarPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {}, bn: {} },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })),
			provideRouter([]),
			{ provide: ActivatedRoute, useValue: { paramMap: params } },
			{ provide: AttendanceGateway, useValue: gateway },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['attendance.index']), isSuperAdmin: signal(false) },
			},
		],
	});
	// The shared header and the person's calendar are their own components (calendars/*.spec.ts).
	TestBed.overrideComponent(EmployeeCalendarPage, {
		remove: { imports: [CalHeader, PersonCalendar] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(EmployeeCalendarPage);
	fixture.detectChanges();
	await settle(fixture);
	// A failed reading is asked for again first: the page speaks when that is over.
	if (options.fails) await vi.waitFor(() => expect(fixture.componentInstance.cal.isError()).toBe(true));
	fixture.detectChanges();
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const find = <T extends HTMLElement = HTMLElement>(s: string) => fixture.nativeElement.querySelector(s) as T | null;
	return { fixture, p: fixture.componentInstance, gateway, navigate, find, params };
}
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();

describe('Employees › a person › Calendar (K A)', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-02T05:35:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('heads the page with the person: initials, what they do, their store and shift, when they joined', async () => {
		const { p, find, gateway } = await page();
		expect(gateway.personCalendar).toHaveBeenCalledWith('rina', '2026-12-01', '2026-12-31');
		expect([text(find('#cal_person_initials')), text(find('#cal_person_name')), p.line()]).toEqual([
			'RD',
			'Rina Das',
			'Sales associate · ST-002 · Gariahat store · Day shift 10:30–19:30 · cal_joined',
		]);
		expect([text(find('#cal_tab_calendar')), find('#cal_tab_details')?.getAttribute('href')]).toEqual([
			'cal_tab_calendar',
			'/payroll/employees?employeeId=rina',
		]);
		expect(p.people()).toEqual([
			{ id: 'rina', name: 'Rina Das', sub: 'Gariahat store · ST-002' },
			{ id: 'x', name: 'Someone', sub: '' },
		]);
		expect([p.picks(), p.season(), p.label(), p.seasons().map((s) => s.name)]).toEqual([
			['g'],
			'wed',
			'December 2026',
			['Wedding season 2026–27', ''],
		]);
		TestBed.inject(TranslocoService).setActiveLang('bn');
		expect(p.seasons()[0]?.name).toBe('বিয়ের মরসুম');
	});

	it('names a shift of the person’s own times by its hours, and shows one clean line when they cannot be read', async () => {
		const own = await page({
			employee: {
				shift: { key: null, name: '', start: '09:00', end: '18:00', graceMinutes: 0 },
				designation: '',
			},
		});
		expect(own.p.line()).toBe('ST-002 · Gariahat store · 09:00–18:00 · cal_joined');
		const refused = await page({ fails: new HttpErrorResponse({ status: 403 }) });
		expect([text(refused.find('#cal_person_none h4')), refused.p.line(), refused.p.initials()]).toEqual([
			'att_no_access',
			'',
			'',
		]);
		refused.p.applyLeave();
		refused.p.askChange();
		expect(refused.navigate).not.toHaveBeenCalled();
	});

	it('says that the person is gone, or that the reading failed, instead of that attendance is closed to the reader', async () => {
		const said = async (status: number) => {
			const { find } = await page({ fails: new HttpErrorResponse({ status }) });
			return text(find('#cal_person_none h4'));
		};
		expect(await said(404)).toBe('payroll_problem_employee_not_found');
		expect(await said(500)).toBe('something_went_wrong_please_try_again');
	});

	it('moves by month or year, picks a season, and opens the organisation calendar for the other views', async () => {
		const { p, navigate, find, fixture } = await page();
		// On a phone the month's own calendar names the month; the year's doesn't, so the header does.
		const labelBelow = () => (find('app-cal-header') as HTMLElement & { labelBelow: boolean }).labelBelow;
		expect(labelBelow()).toBe(false);
		p.move(-1);
		expect(p.anchor()).toBe('2026-11-01');
		p.view.set('year');
		await settle(fixture);
		expect(labelBelow()).toBe(true);
		p.move(1);
		expect(p.anchor()).toBe('2027-11-01');
		p.move(0);
		expect(p.anchor()).toBe('2026-12-02');
		p.setView('month');
		p.setView('year');
		expect(p.view()).toBe('year');
		p.setView('week');
		expect(navigate).toHaveBeenCalledWith(['/payroll/attendance'], {
			queryParams: { view: 'calendar', month: '2026-12', locationId: 'g' },
		});
		p.seasonPick.set('');
		expect(p.season()).toBe('');
		p.seasonPick.set(null);
		p.anchor.set('2026-06-01');
		expect(p.season()).toBe('');
	});

	it('picks another person (their calendar), or none (Employees); stores and a team for the list', async () => {
		const { p, navigate, gateway, fixture } = await page();
		p.picked.set(['2026-12-05']);
		p.pickPerson('x');
		expect([navigate.mock.calls[0]?.[0], p.picked()]).toEqual([['/payroll/employees', 'x', 'calendar'], []]);
		p.pickPerson('');
		expect(navigate.mock.calls[1]?.[0]).toEqual(['/payroll/employees']);
		p.places.set(['g', 's']);
		p.team.set('Sales');
		fixture.detectChanges();
		await settle(fixture);
		expect(gateway.overview).toHaveBeenLastCalledWith({
			from: '2026-12-01',
			to: '2026-12-31',
			locationIds: ['g', 's'],
			department: 'Sales',
		});
	});

	it('opens Apply leave for someone with the person when no day is picked, Ask for a change on today', async () => {
		const { navigate, find } = await page();
		find('#cal_person_leave')?.click();
		find('#cal_person_change')?.click();
		expect(navigate.mock.calls.map((c) => c.slice(0, 2))).toEqual([
			[['/payroll/attendance/leave'], { queryParams: { employeeId: 'rina' } }],
			[
				['/payroll/attendance'],
				{ queryParams: { month: '2026-12', locationId: 'g', employeeId: 'rina', day: '2026-12-02' } },
			],
		]);
	});

	it('opens the leave panel with the days picked (L A, P14); saved, they are no longer picked', async () => {
		const { p, navigate } = await page();
		let settleRef: (value: unknown) => void = () => undefined;
		let dismissRef: (reason: unknown) => void = () => undefined;
		const show = vi.fn();
		const open = vi.spyOn(TestBed.inject(NgbOffcanvas), 'open').mockImplementation(
			() =>
				({
					componentInstance: { show },
					result: new Promise((ok, no) => {
						settleRef = ok;
						dismissRef = no;
					}),
				}) as never,
		);
		p.picked.set(['2026-12-14', '2026-12-16']);
		p.applyLeave();
		expect(open).toHaveBeenCalledWith(
			LeavePanel,
			expect.objectContaining({ position: 'end', panelClass: 'cal-leave-panel' }),
		);
		expect(show).toHaveBeenCalledWith({
			title: 'lv_panel_ask',
			titleDirect: 'lv_panel_apply',
			titleParams: { name: 'Rina Das' },
			note: 'lv_from_calendar',
			mode: 'someone',
			employeeId: 'rina',
			picker: false,
			days: [
				{ day: '2026-12-14', part: 'full' },
				{ day: '2026-12-16', part: 'full' },
			],
			withReason: true,
		});
		dismissRef('closed');
		await Promise.resolve();
		await Promise.resolve();
		expect(p.picked()).toEqual(['2026-12-14', '2026-12-16']);
		p.applyLeave({ from: '2026-12-18', to: '2026-12-19', days: ['2026-12-18', '2026-12-19'] });
		settleRef(undefined);
		await Promise.resolve();
		await Promise.resolve();
		expect(p.picked()).toEqual([]);
		expect(show.mock.calls[1]?.[0].days).toEqual([
			{ day: '2026-12-18', part: 'full' },
			{ day: '2026-12-19', part: 'full' },
		]);
		expect(navigate).not.toHaveBeenCalled();
	});

	it('lists people by their staff code alone until the stores are read', async () => {
		const { p } = await page({ noStores: true });
		expect(p.people()[0]).toEqual({ id: 'rina', name: 'Rina Das', sub: 'ST-002' });
	});

	it('reads the person named by the address', async () => {
		const { p, params, fixture, gateway } = await page();
		params.next(convertToParamMap({}));
		fixture.detectChanges();
		expect(p.employeeId()).toBe('');
		params.next(convertToParamMap({ id: 'gopal' }));
		fixture.detectChanges();
		await settle(fixture);
		expect(gateway.personCalendar).toHaveBeenLastCalledWith('gopal', '2026-12-01', '2026-12-31');
	});
});
