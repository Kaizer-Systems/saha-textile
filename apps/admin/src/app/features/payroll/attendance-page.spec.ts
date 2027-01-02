import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal, NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttendanceGateway } from '@core/accounts/attendance.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';
import { PeriodPicker } from '@shared/ui/period-picker/period-picker';
import { pickRow, timeIn } from '@shared/ui/time-box/time-box.testing';

import { AttendancePage, blankRule, currentMonth } from './attendance-page';
import { AttendancePenalties } from './attendance-penalties';
import { OrgCalendar } from './calendars/org-calendar';
import { LeavePanel } from './leave/leave-panel';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';

import type { AttendanceDay, AttendanceMonthGrid } from '@saha-textile/contracts';

/**
 * Payroll › Attendance (brief 26 AT2, AT3): a store's month day by day, each person's totals, the reports in the
 * Export menu, Lock the month, and the day pop-up that saves a change or asks for it.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const refusal = (code: string) => ({ error: { message: code } });
const IN_AT = '2026-11-02T04:42:00.000Z';
const OUT_AT = '2026-11-02T13:35:00.000Z';
const rec = (over: Partial<AttendanceDay>): AttendanceDay => ({
	id: `att_${over.day}`,
	employeeId: 'emp_1',
	day: '2026-11-02',
	locationId: 'loc_b',
	status: 'present',
	leaveKey: null,
	inAt: null,
	outAt: null,
	lateMinutes: 0,
	markedBy: null,
	changedBy: null,
	reason: null,
	pending: null,
	version: 1,
	...over,
});
type Person = AttendanceMonthGrid['people'][number];
const ASHA: Person = {
	employeeId: 'emp_1',
	name: 'Asha Das',
	days: [
		rec({ day: '2026-11-02', inAt: IN_AT, outAt: OUT_AT, lateMinutes: 12, markedBy: 'usr_1' }),
		rec({ day: '2026-11-03', status: 'absent', changedBy: 'adm_1' }),
		rec({ day: '2026-11-04', status: 'leave', leaveKey: 'CL', changedBy: 'adm_1' }),
		rec({
			day: '2026-11-05',
			inAt: IN_AT,
			markedBy: 'usr_1',
			pending: {
				status: 'leave',
				leaveKey: 'SL',
				inAt: null,
				outAt: null,
				reason: 'Was unwell',
				askedBy: 'adm_2',
				askedAt: '2026-11-06T06:00:00.000Z',
			},
		}),
		// A record nobody marked or set counts as not set.
		rec({ day: '2026-11-06', status: 'absent' }),
		rec({ day: '2026-11-09', status: 'incomplete', inAt: IN_AT, markedBy: 'usr_1' }),
		rec({ day: '2026-11-10', status: 'half', lateMinutes: 30, changedBy: 'adm_1' }),
	],
	paidDays: 22.5,
	leaveByType: { CL: 1, SL: 2 },
	withoutPay: 1,
	lateMarks: 2,
	unmarked: 3,
	// The days on her roll nobody marked, as the API names them; the 27th is still to come.
	unmarkedDays: ['2026-11-06', '2026-11-07', '2026-11-27'],
};
const RAFIQ: Person = {
	employeeId: 'emp_2',
	name: 'Rafiq Ali',
	days: [],
	paidDays: 26,
	leaveByType: {},
	withoutPay: 0,
	lateMarks: 0,
	unmarked: 0,
	unmarkedDays: [],
};
const grid = (over: Partial<AttendanceMonthGrid> = {}): AttendanceMonthGrid => ({
	month: '2026-11',
	locationId: 'loc_b',
	people: [ASHA, RAFIQ],
	offDays: ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29'],
	holidays: [{ day: '2026-11-14', name: 'Children’s Day' }],
	leaveTypes: [
		{ key: 'EL', name: 'Earned leave' },
		{ key: 'CL', name: 'Casual leave' },
	],
	closures: [],
	extraDays: [],
	lockedAt: null,
	lockBlockers: [],
	changeFrom: null,
	...over,
});
const STORES = [
	{ id: 'loc_b', name: 'Barasat' },
	{ id: 'loc_s', name: 'Sodepur' },
];

interface Options {
	stores?: unknown;
	grid?: AttendanceMonthGrid | null;
	permissions?: string[];
	confirm?: boolean | 'dismissed';
	/** The reason typed into a reason pop-up, which then runs its action. */
	reason?: string;
	gateway?: Record<string, unknown>;
	/** The route the page was opened by (the worklist's Open), when not the router's own. */
	route?: unknown;
	/** The page with no template, so its day pop-up is never there to open. */
	bare?: boolean;
}

async function attendance(options: Options = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.att-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const asked: unknown[] = [];
	const refs: { close: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> }[] = [];
	const views: { detectChanges: () => void }[] = [];
	const gateway = {
		stores: vi.fn(() => (options.stores === null ? NEVER : of(options.stores ?? STORES))),
		grid: vi.fn((month: string, locationId: string) =>
			options.grid === null ? NEVER : of(options.grid ?? grid({ month, locationId })),
		),
		lock: vi.fn(() => of({})),
		change: vi.fn(() => of({})),
		markDay: vi.fn(() => of({})),
		unmarkDay: vi.fn(() => of({})),
		markEveryone: vi.fn(() => of({})),
		...options.gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			AttendancePage,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			...(options.route === undefined ? [] : [{ provide: ActivatedRoute, useValue: options.route }]),
			{ provide: AttendanceGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['attendance.index', 'attendance.edit']) },
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: unknown) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						if (!(content instanceof TemplateRef)) {
							let given: { act?: (reason: string) => Promise<unknown> } | undefined;
							// A reason pop-up runs its action with the reason typed; a question answers as told.
							const result = (async () => {
								await Promise.resolve();
								if (options.confirm === 'dismissed') throw new Error('dismissed');
								return given?.act
									? given.act(options.reason ?? 'Everyone came in')
									: (options.confirm ?? true);
							})();
							return {
								componentInstance: {
									start: (ask: typeof given) => {
										given = ask;
										asked.push(ask);
									},
								},
								result,
							};
						}
						refs.push(ref);
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'att-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						views.push(view);
						return ref;
					}),
				},
			},
		],
	});
	// The Export menu is its own component; this page hands it the source.
	TestBed.overrideComponent(AttendancePage, {
		// The Export menu and the Penalties tab are their own components; this page hands them what they show.
		// Payfix: the theme's searchable select and the admin's period picker likewise.
		remove: { imports: [ExportMenu, AttendancePenalties, AdvancedDropdown, PeriodPicker, OrgCalendar] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	if (options.bare) TestBed.overrideComponent(AttendancePage, { set: { template: '' } });
	const fixture = TestBed.createComponent(AttendancePage);
	fixture.detectChanges();
	// A month that never arrives keeps the page from going stable: wait a few turns instead.
	const wait =
		options.grid === null
			? async () => {
					for (let i = 0; i < 4; i++) {
						await new Promise((resolve) => setTimeout(resolve, 0));
						fixture.detectChanges();
					}
				}
			: () => settle(fixture);
	await wait();
	const redraw = async () => {
		views.at(-1)?.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		views.at(-1)?.detectChanges();
	};
	const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	return {
		fixture,
		page: fixture.componentInstance,
		gateway,
		notifier,
		asked,
		refs,
		redraw,
		find,
		settle: wait,
	};
}

const inModal = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
	[...document.querySelectorAll('.att-test-modal')].at(-1)?.querySelector(selector) as T | null;
const enter = async (redraw: () => Promise<void>, box: Element | null | undefined, value: string) => {
	(box as HTMLInputElement).value = value;
	box?.dispatchEvent(new Event(box instanceof HTMLSelectElement ? 'change' : 'input'));
	await redraw();
};
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();

/**
 * Each test below renders the whole attendance page (grid, calendar, worklist): at most 1.2 s alone, but up to 5.7 s
 * in a full coverage run on a loaded machine, past Vitest's 5 s. They get 20 s, as the biometric upload's tests do.
 */
const PAGE_RENDERS = { timeout: 20_000 };

describe('the month in India', () => {
	it('is already the new month in the small hours of the 1st', () => {
		expect(currentMonth(new Date('2026-11-30T19:00:00.000Z'))).toBe('2026-12');
		expect(currentMonth(new Date('2026-11-30T18:00:00.000Z'))).toBe('2026-11');
	});
});

describe('Payroll › Attendance (AT2, AT3)', PAGE_RENDERS, () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-26T06:00:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('opens this month at the first store in the user’s charge, and reads another store or month on picking', async () => {
		const { page, gateway, find, settle } = await attendance();
		expect([page.month(), page.locationId()]).toEqual(['2026-11', 'loc_b']);
		expect(gateway.grid).toHaveBeenCalledWith('2026-11', 'loc_b');
		expect([...(find<HTMLSelectElement>('#att_store')?.options ?? [])].map((o) => [o.value, text(o)])).toEqual([
			['loc_b', 'Barasat'],
			['loc_s', 'Sodepur'],
		]);
		const store = find<HTMLSelectElement>('#att_store') as HTMLSelectElement;
		store.value = 'loc_s';
		store.dispatchEvent(new Event('change'));
		await settle();
		expect(gateway.grid).toHaveBeenLastCalledWith('2026-11', 'loc_s');
		// The first store is taken only while none is picked.
		expect(page.locationId()).toBe('loc_s');
		// Payfix: the month is picked from the admin's period picker's month list, a year back and one ahead.
		expect(page.monthChoices()).toHaveLength(14);
		expect([page.monthChoices()[0], page.monthChoices()[1], page.monthName('2026-10')]).toEqual([
			'2026-12',
			'2026-11',
			'October 2026',
		]);
		page.month.set('2026-10');
		await settle();
		expect(gateway.grid).toHaveBeenLastCalledWith('2026-10', 'loc_s');
		expect(page.days()).toHaveLength(31);
		const calls = gateway.grid.mock.calls.length;
		page.month.set('2026-1');
		await settle();
		expect([page.days(), gateway.grid.mock.calls.length]).toEqual([[], calls]);
	});

	it('reads no month without a store, and names a store it does not know by its id', async () => {
		const none = await attendance({ stores: [] });
		expect([none.page.locationId(), none.gateway.grid.mock.calls.length]).toEqual(['', 0]);
		// Under the days, which scroll sideways on a phone.
		expect(none.find('#att_grid tbody tr')).toBeNull();
		expect(text(none.find('.table-responsive:has(#att_grid) + p'))).toBe('payroll_no_employees');
		expect(none.page.exportSource()).toBeNull();
		const loading = await attendance({ stores: null });
		expect([loading.page.storeName('loc_b'), loading.page.unmarked(), loading.page.locked()]).toEqual([
			'loc_b',
			0,
			false,
		]);
		const read = await attendance();
		expect([read.page.storeName('loc_s'), read.page.storeName('loc_gone')]).toEqual(['Sodepur', 'loc_gone']);
	});

	it('shows each person’s day: a change waiting, their record, a holiday, a weekly off, or nothing', async () => {
		const { page, find } = await attendance();
		const cell = (day: string) => page.cell(ASHA, day);
		expect(cell('2026-11-02')).toEqual({
			day: '2026-11-02',
			letter: 'P',
			tone: 'bg-success',
			waiting: false,
			record: ASHA.days[0],
			kind: 'present',
			open: true,
		});
		expect([cell('2026-11-03').letter, cell('2026-11-03').tone]).toEqual(['A', 'bg-danger']);
		expect([cell('2026-11-04').letter, cell('2026-11-04').tone]).toEqual(['CL', 'bg-info text-dark']);
		expect(cell('2026-11-05')).toEqual({
			day: '2026-11-05',
			letter: '?',
			tone: 'bg-light text-dark border border-warning',
			waiting: true,
			record: ASHA.days[3],
			kind: 'waiting',
			open: true,
		});
		// A past day nobody marked needs an answer; a day nobody has marked yet that is not listed is still to come.
		expect(cell('2026-11-06')).toEqual({
			day: '2026-11-06',
			letter: '·',
			tone: 'bg-light text-danger border border-danger',
			waiting: false,
			record: null,
			kind: 'unmarked',
			open: true,
		});
		expect([cell('2026-11-28').letter, cell('2026-11-28').kind]).toEqual(['', 'upcoming']);
		expect([cell('2026-11-09').letter, cell('2026-11-09').tone]).toEqual(['?', 'bg-warning text-dark']);
		expect([cell('2026-11-10').letter, cell('2026-11-10').tone]).toEqual(['½', 'bg-warning text-dark']);
		expect(cell('2026-11-14')).toEqual({
			day: '2026-11-14',
			letter: 'H',
			tone: 'bg-light text-info border border-info',
			waiting: false,
			record: null,
			kind: 'holiday',
			open: true,
		});
		expect([cell('2026-11-08').letter, cell('2026-11-08').tone]).toEqual(['WO', 'bg-light text-dark border']);
		const button = (day: string) => find(`#att_cell_emp_1_${day}`) as HTMLButtonElement;
		expect([button('2026-11-05').title, text(button('2026-11-05'))]).toEqual([
			'Asha Das · Thu, 5 Nov 2026 · att_waiting',
			'?',
		]);
		expect([button('2026-11-06').title, text(button('2026-11-06'))]).toEqual([
			'Asha Das · Fri, 6 Nov 2026 · att_not_marked',
			'·',
		]);
		const classes = (day: string) => [...(button(day).querySelector('span')?.classList ?? [])].sort();
		expect(classes('2026-11-06')).toEqual(['badge', 'bg-light', 'border', 'border-danger', 'text-danger']);
		expect(classes('2026-11-02')).toEqual(['badge', 'bg-success']);
		expect(classes('2026-11-28')).toEqual(['badge', 'text-muted']);
		// Before the month is read, a day with no record is blank.
		const loading = await attendance({ grid: null });
		expect(loading.page.cell(RAFIQ, '2026-11-14').letter).toBe('');
	});

	it('totals each person: paid days, leave by type (a dash for none), without pay, late marks, not marked', async () => {
		const { page, find } = await attendance();
		expect([page.leaveLine(ASHA), page.leaveLine(RAFIQ)]).toEqual(['CL 1 · SL 2', '']);
		expect(text(find('#att_paid_emp_1'))).toBe('22.5');
		const rows = [...(find('#att_paid_emp_1')?.closest('tbody')?.querySelectorAll('tr') ?? [])] as HTMLElement[];
		expect(rows.map((r) => [...r.querySelectorAll('td')].map((td) => text(td)))).toEqual([
			['Asha Das', '22.5', 'CL 1 · SL 2', '1', '2', '3'],
			['Rafiq Ali', '26', '—', '0', '0', '0'],
		]);
		expect([page.unmarked(), page.dayNumber('2026-11-09')]).toEqual([3, 9]);
		// K2 A: the state in full, its first word ready for a phone, and in full on hover.
		expect([
			text(find('#att_month_state [toolWide]')),
			text(find('#att_month_state [toolNarrow]')),
			find('#att_month_state')?.title,
		]).toEqual(['att_month_open', 'att_month_open_short', 'att_month_open']);
	});

	it('writes the month grid for the Export menu, or nothing before the month is read', async () => {
		const { page } = await attendance();
		const source = page.exportSource();
		expect(source).toMatchObject({
			fileName: 'attendance-grid-2026-11-loc_b',
			title: 'payroll_attendance: att_report_grid',
			area: 'accounts',
			filters: [
				{ label: 'att_month', date: '2026-11' },
				{ label: 'location', value: 'Barasat' },
			],
		});
		expect(source?.header).toEqual(['payroll_col_name', ...Array.from({ length: 30 }, (_, i) => String(i + 1))]);
		expect(source?.rows[0]?.slice(0, 11)).toEqual([
			'Asha Das',
			'WO',
			'P',
			'A',
			'CL',
			'?',
			'·',
			'·',
			'WO',
			'?',
			'½',
		]);
		expect(source?.rows[1]?.[14]).toBe('H');
		const loading = await attendance({ grid: null });
		expect(loading.page.exportSource()).toBeNull();
	});

	it('writes the late marks, the absences and the totals as their reports', async () => {
		const { page, find, settle } = await attendance();
		const report = find<HTMLSelectElement>('#att_report') as HTMLSelectElement;
		expect([...report.options].map((o) => o.value)).toEqual(['grid', 'late', 'absences', 'leave']);
		report.value = 'late';
		report.dispatchEvent(new Event('change'));
		await settle();
		expect(page.exportSource()).toMatchObject({
			fileName: 'attendance-late-2026-11-loc_b',
			header: ['payroll_col_name', 'date', 'att_in', 'att_late_minutes'],
			rows: [
				['Asha Das', '2026-11-02', '10:12', 12],
				['Asha Das', '2026-11-10', '', 30],
			],
			// A person's days stay in one file of a long report.
			groups: ['emp_1', 'emp_1'],
		});
		page.report.set('absences');
		const absences = page.exportSource();
		expect(absences?.header).toEqual(['payroll_col_name', 'date', 'att_day']);
		// Days marked absent, and the days nobody marked up to today: none still to come or off the roll.
		expect(absences?.rows).toEqual([
			['Asha Das', '2026-11-03', 'att_status_absent'],
			['Asha Das', '2026-11-06', 'att_not_marked'],
			['Asha Das', '2026-11-07', 'att_not_marked'],
		]);
		expect(absences?.groups).toEqual(['emp_1', 'emp_1', 'emp_1']);
		page.report.set('leave');
		expect(page.exportSource()).toMatchObject({
			title: 'payroll_attendance: att_report_leave',
			header: [
				'payroll_col_name',
				'att_paid_days',
				'att_leave_by_type',
				'att_without_pay',
				'att_late_marks',
				'att_unmarked',
			],
			rows: [
				['Asha Das', 22.5, 'CL 1 · SL 2', 1, 2, 3],
				['Rafiq Ali', 26, '', 0, 0, 0],
			],
		});
	});

	it('never locks while days wait for an answer (brief 26 N8): the button is off and lock() does nothing', async () => {
		const { page, gateway, asked, find } = await attendance();
		expect(page.blockers().length).toBeGreaterThan(0);
		expect(find<HTMLButtonElement>('#att_lock')?.disabled).toBe(true);
		await page.lock();
		expect([asked.length, gateway.lock.mock.calls.length]).toEqual([0, 0]);
	});

	it('locks a month everyone marked without asking, and names a refusal', async () => {
		const marked = grid({ people: [RAFIQ] });
		const clean = await attendance({ grid: marked });
		await clean.page.lock();
		expect([clean.asked, clean.gateway.lock.mock.calls.length]).toEqual([[], 1]);
		const refused = await attendance({
			grid: marked,
			gateway: { lock: vi.fn(() => throwError(() => refusal('attendance_requests_waiting'))) },
		});
		await refused.page.lock();
		expect(refused.notifier.showError).toHaveBeenCalledWith(
			'Some changes still wait for approval. Approve or turn them down first.',
		);
		expect(refused.page.busy()).toBe(false);
	});

	it('offers no Lock on a locked month, nor to someone who may not edit, nor before the month is read', async () => {
		const locked = await attendance({ grid: grid({ lockedAt: '2026-12-01T06:00:00.000Z' }) });
		expect([locked.page.locked(), locked.find('#att_lock')]).toEqual([true, null]);
		expect(text(locked.find('#att_month_state [toolWide]'))).toBe('att_month_locked');
		expect(text(locked.find('#att_month_state [toolNarrow]'))).toBe('att_month_locked_short');
		const viewer = await attendance({ permissions: ['attendance.index'] });
		expect([viewer.page.mayEdit(), viewer.find('#att_lock')]).toEqual([false, null]);
		const loading = await attendance({ grid: null });
		expect(loading.find<HTMLButtonElement>('#att_lock')?.disabled).toBe(true);
	});

	it('opens a day with what it holds: a marked day’s times, a leave day’s type, a blank day as present', async () => {
		const { page, find, redraw } = await attendance();
		find<HTMLButtonElement>('#att_cell_emp_1_2026-11-02')?.click();
		await redraw();
		expect(page.form()).toEqual({
			person: ASHA,
			day: '2026-11-02',
			status: 'present',
			leaveKey: 'EL',
			inTime: '10:12',
			outTime: '19:05',
			reason: '',
			was: 'att_status_present',
			version: 1,
		});
		expect(text(inModal('.modal-title'))).toBe('Asha Das · Mon, 2 Nov 2026 · att_status_present');
		expect([timeIn(inModal('#att_day_in')), timeIn(inModal('#att_day_out'))]).toEqual(['10:12', '19:05']);
		expect(inModal('#att_day_leave')).toBeNull();
		find<HTMLButtonElement>('#att_cell_emp_1_2026-11-04')?.click();
		await redraw();
		expect(page.form()).toMatchObject({ status: 'leave', leaveKey: 'CL', inTime: '', outTime: '' });
		expect([...(inModal<HTMLSelectElement>('#att_day_leave')?.options ?? [])].map((o) => text(o))).toEqual([
			'Earned leave (EL)',
			'Casual leave (CL)',
		]);
		expect(inModal('#att_day_in')).toBeNull();
		expect(inModal('#att_day_status')?.parentElement?.className).toBe('col-6');
		find<HTMLButtonElement>('#att_cell_emp_1_2026-11-09')?.click();
		await redraw();
		expect(page.form()).toMatchObject({
			status: 'present',
			inTime: '10:12',
			outTime: '',
			was: 'att_status_incomplete',
		});
		// A blank day says what the grid shows: a holiday, a weekly off, or not marked.
		find<HTMLButtonElement>('#att_cell_emp_2_2026-11-14')?.click();
		await redraw();
		expect(page.form()).toMatchObject({ status: 'present', leaveKey: 'EL', was: 'att_status_holiday' });
		expect(inModal('#att_day_status')?.parentElement?.className).toBe('col-12');
		find<HTMLButtonElement>('#att_cell_emp_2_2026-11-08')?.click();
		await redraw();
		expect(page.form()?.was).toBe('att_status_weekly_off');
		find<HTMLButtonElement>('#att_cell_emp_1_2026-11-07')?.click();
		await redraw();
		expect(page.form()?.was).toBe('att_not_marked');
		// Payfix: a day still to come says so, and a closure says it was closed.
		find<HTMLButtonElement>('#att_cell_emp_2_2026-11-28')?.click();
		await redraw();
		expect(page.form()?.was).toBe('att_cal_kind_upcoming');
	});

	it('opens a day with no leave type where the store’s State has none', async () => {
		const { page, find, redraw } = await attendance({ grid: grid({ leaveTypes: [] }) });
		find<HTMLButtonElement>('#att_cell_emp_2_2026-11-03')?.click();
		await redraw();
		expect(page.form()?.leaveKey).toBe('');
	});

	it('shows a day too old for its reader to change, and opens nothing on it (date rules)', async () => {
		const { page, find, refs, redraw } = await attendance({ grid: grid({ changeFrom: '2026-11-03' }) });
		const old = find('#att_cell_emp_1_2026-11-02') as HTMLElement;
		expect([old.tagName, old.parentElement?.title]).toEqual([
			'SPAN',
			'Asha Das · Mon, 2 Nov 2026 · att_status_present · att_change_from',
		]);
		page.openDay({} as TemplateRef<unknown>, ASHA, '2026-11-02');
		expect([page.form(), refs.length]).toEqual([null, 0]);
		const open = find<HTMLButtonElement>('#att_cell_emp_1_2026-11-03');
		expect(open?.title).toBe('Asha Das · Tue, 3 Nov 2026 · att_status_absent');
		open?.click();
		await redraw();
		expect(page.form()?.day).toBe('2026-11-03');
	});

	it('offers a day still to come only as a day off, with no times to type (date rules)', async () => {
		const { page, find, redraw, gateway } = await attendance();
		find<HTMLButtonElement>('#att_cell_emp_2_2026-11-27')?.click();
		await redraw();
		expect([...(inModal<HTMLSelectElement>('#att_day_status')?.options ?? [])].map((o) => text(o))).toEqual([
			'att_status_leave',
			'att_status_half',
			'att_status_weekly_off',
			'att_status_holiday',
		]);
		page.setForm({ status: 'half', leaveKey: 'CL', inTime: '10:00', reason: 'Bank work' });
		await redraw();
		expect(inModal('#att_day_in')).toBeNull();
		await page.saveDay();
		expect(gateway.change).toHaveBeenCalledWith('emp_2', '2026-11-27', {
			status: 'half',
			leaveKey: 'CL',
			inAt: null,
			outAt: null,
			reason: 'Bank work',
			version: null,
		});
		// Today itself was worked, or is being worked.
		find<HTMLButtonElement>('#att_cell_emp_2_2026-11-26')?.click();
		await redraw();
		expect([page.form()?.status, inModal('#att_day_in')]).toEqual(['present', expect.anything()]);
	});

	it('opens a locked month’s day only for someone who may edit', async () => {
		const locked = grid({ lockedAt: '2026-12-01T06:00:00.000Z' });
		const manager = await attendance({ grid: locked, permissions: ['attendance.index'] });
		manager.find<HTMLButtonElement>('#att_cell_emp_1_2026-11-02')?.click();
		await manager.redraw();
		expect([manager.page.form(), manager.refs.length]).toEqual([null, 0]);
		const editor = await attendance({ grid: locked });
		editor.find<HTMLButtonElement>('#att_cell_emp_1_2026-11-02')?.click();
		await editor.redraw();
		expect([editor.page.form()?.day, editor.refs.length]).toEqual(['2026-11-02', 1]);
		// An open month opens for a manager too.
		const open = await attendance({ permissions: ['attendance.index'] });
		open.find<HTMLButtonElement>('#att_cell_emp_1_2026-11-02')?.click();
		await open.redraw();
		expect(open.refs.length).toBe(1);
	});

	it('saves a worked day’s times, a half day’s type with them, and a leave day’s type alone, for someone who may edit', async () => {
		const { page, find, redraw, gateway, notifier, refs } = await attendance();
		find<HTMLButtonElement>('#att_cell_emp_1_2026-11-02')?.click();
		await redraw();
		expect(text(inModal('.modal-body small.text-muted'))).toBe('att_edit_note');
		expect(inModal('.alert-warning')).toBeNull();
		const save = inModal<HTMLButtonElement>('#att_day_save') as HTMLButtonElement;
		expect([text(save), save.disabled]).toEqual(['save', true]);
		pickRow(inModal('#att_day_in_minute'), '00');
		await enter(redraw, inModal('#att_day_reason'), '  Phone was off  ');
		expect(save.disabled).toBe(false);
		save.click();
		await redraw();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(gateway.change).toHaveBeenLastCalledWith('emp_1', '2026-11-02', {
			status: 'present',
			leaveKey: null,
			inAt: '2026-11-02T04:30:00.000Z',
			outAt: OUT_AT,
			reason: 'Phone was off',
			version: 1,
		});
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('att_day_saved');
		expect(refs.at(-1)?.close).toHaveBeenCalled();
		await enter(redraw, inModal('#att_day_status'), 'half');
		expect(inModal<HTMLSelectElement>('#att_day_leave')).not.toBeNull();
		await enter(redraw, inModal('#att_day_leave'), 'CL');
		// No hour is no time at all: nobody was marked out that day.
		pickRow(inModal('#att_day_out'), '');
		await page.saveDay();
		expect(gateway.change).toHaveBeenLastCalledWith('emp_1', '2026-11-02', {
			status: 'half',
			leaveKey: 'CL',
			inAt: '2026-11-02T04:30:00.000Z',
			outAt: null,
			reason: 'Phone was off',
			version: 1,
		});
		page.setForm({ status: 'leave', leaveKey: '' });
		await page.saveDay();
		expect(gateway.change).toHaveBeenLastCalledWith('emp_1', '2026-11-02', {
			status: 'leave',
			leaveKey: null,
			inAt: null,
			outAt: null,
			reason: 'Phone was off',
			version: 1,
		});
		page.setForm({ status: 'absent', leaveKey: 'CL' });
		await page.saveDay();
		expect(gateway.change).toHaveBeenLastCalledWith('emp_1', '2026-11-02', {
			status: 'absent',
			leaveKey: null,
			inAt: null,
			outAt: null,
			reason: 'Phone was off',
			version: 1,
		});
		expect([page.needsLeave('weekly_off'), page.worked({ status: 'holiday', day: '2026-11-02' })]).toEqual([
			false,
			false,
		]);
	});

	it('asks for the change, with its warning, for a manager; and names a refusal', async () => {
		const { page, find, redraw, gateway, notifier } = await attendance({
			permissions: ['attendance.index'],
			gateway: { change: vi.fn(() => of({})) },
		});
		find<HTMLButtonElement>('#att_cell_emp_1_2026-11-03')?.click();
		await redraw();
		expect(text(inModal('.alert-warning'))).toBe('att_ask_note');
		expect(text(inModal('#att_day_save'))).toBe('att_ask_change');
		page.setForm({ reason: 'Was at the bank for the shop' });
		await page.saveDay();
		expect(gateway.change).toHaveBeenCalledTimes(1);
		expect(notifier.showSuccess).toHaveBeenCalledWith('att_change_asked');
		gateway.change.mockReturnValueOnce(throwError(() => refusal('attendance_locked')));
		await page.saveDay();
		expect(notifier.showError).toHaveBeenCalledWith("This month's attendance is locked.");
		expect(page.busy()).toBe(false);
	});

	it('goes over the day as it was opened, one shown as not marked too, and keeps what was typed when it is older', async () => {
		const { page, find, redraw, gateway, notifier, refs } = await attendance();
		// Kept (a request that was turned down), though nobody marked or set it.
		find<HTMLButtonElement>('#att_cell_emp_1_2026-11-06')?.click();
		await redraw();
		page.setForm({ status: 'absent', reason: 'No call, no show' });
		gateway.change.mockReturnValueOnce(throwError(() => refusal('attendance_day_changed')));
		await page.saveDay();
		expect(gateway.change).toHaveBeenLastCalledWith(
			'emp_1',
			'2026-11-06',
			expect.objectContaining({ status: 'absent', version: 1 }),
		);
		expect(notifier.showError).toHaveBeenCalledWith('Someone changed that day meanwhile. Open it again.');
		expect([page.form()?.reason, refs.at(-1)?.close.mock.calls.length]).toEqual(['No call, no show', 0]);
	});

	it('asks for a change to the reader’s own day, though they may edit, and opens none of them once locked', async () => {
		const people = [{ ...ASHA, own: true }, RAFIQ];
		const { page, find, redraw, notifier } = await attendance({ grid: grid({ people }) });
		find<HTMLButtonElement>('#att_cell_emp_1_2026-11-03')?.click();
		await redraw();
		expect([text(inModal('.alert-warning')), text(inModal('#att_day_save'))]).toEqual([
			'att_ask_note',
			'att_ask_change',
		]);
		page.setForm({ reason: 'Was at the bank for the shop' });
		await page.saveDay();
		expect(notifier.showSuccess).toHaveBeenCalledWith('att_change_asked');
		const locked = await attendance({ grid: grid({ people, lockedAt: '2026-12-01T06:00:00.000Z' }) });
		for (const id of ['emp_1', 'emp_2']) locked.find<HTMLButtonElement>(`#att_cell_${id}_2026-11-03`)?.click();
		await locked.redraw();
		expect(locked.refs.length).toBe(1);
		expect(locked.page.form()?.person.employeeId).toBe('emp_2');
	});

	it('saves nothing with no day open, and saves a day set without its pop-up', async () => {
		const { page, gateway, notifier } = await attendance();
		page.setForm({ reason: 'Nothing open' });
		await page.saveDay();
		expect([page.form(), gateway.change.mock.calls.length]).toEqual([null, 0]);
		page.form.set({
			person: RAFIQ,
			day: '2026-11-03',
			status: 'absent',
			leaveKey: '',
			inTime: '',
			outTime: '',
			reason: 'No call, no show',
			was: '',
			version: null,
		});
		await page.saveDay();
		expect([gateway.change.mock.calls.length, notifier.showSuccess.mock.calls.length]).toEqual([1, 1]);
	});

	it('lands from the worklist on the month, the store and the day asked for, opening that day once', async () => {
		const query = { month: '2026-10', locationId: 'loc_s', employeeId: 'emp_1', day: '2026-10-02' };
		const { page, gateway, refs, settle } = await attendance({
			route: { snapshot: { queryParamMap: convertToParamMap(query) } },
		});
		expect([page.month(), page.locationId()]).toEqual(['2026-10', 'loc_s']);
		expect(gateway.grid).toHaveBeenCalledWith('2026-10', 'loc_s');
		expect([page.form()?.person.employeeId, page.form()?.day, refs.length]).toEqual(['emp_1', '2026-10-02', 1]);
		page.month.set('2026-11');
		await settle();
		expect(refs.length).toBe(1);
	});

	it('lands from a person’s calendar (K A) on the Calendar view', async () => {
		const calendar = await attendance({
			route: { snapshot: { queryParamMap: convertToParamMap({ view: 'calendar', month: '2026-11' }) } },
		});
		expect(calendar.page.view()).toBe('calendar');
	});

	it('does what a calendar’s day asks (K A), at that day’s store and month', async () => {
		const h = await attendance();
		h.page.calAct({ kind: 'change', locationId: 'loc_s', day: '2026-10-05', employeeId: 'emp_1' });
		await h.settle();
		expect([h.page.locationId(), h.page.month(), h.page.form()?.day]).toEqual(['loc_s', '2026-10', '2026-10-05']);
		h.page.calAct({ kind: 'mark', locationId: 'loc_b', day: '2026-11-06' });
		await h.settle();
		// L A (P14b): a day's Apply leave, or the roster's days dragged, open the leave panel with the person picked.
		const show = vi.fn();
		const outcomes: { ok: (v: unknown) => void; no: (v: unknown) => void }[] = [];
		const open = vi.spyOn(TestBed.inject(NgbOffcanvas), 'open').mockImplementation(
			() =>
				({
					componentInstance: { show },
					result: new Promise((ok, no) => outcomes.push({ ok, no })),
				}) as never,
		);
		h.page.calAct({ kind: 'leave', locationId: 'loc_b', day: '2026-11-09', employeeId: 'emp_1' });
		h.page.calAct({ kind: 'leave', locationId: 'loc_b', day: '2026-11-09' });
		h.page.calAct({
			kind: 'leave',
			locationId: 'loc_b',
			day: '2026-11-09',
			employeeId: 'emp_1',
			days: ['2026-11-09', '2026-11-10'],
			from: 'roster',
		});
		expect(open).toHaveBeenCalledWith(LeavePanel, expect.objectContaining({ panelClass: 'cal-leave-panel' }));
		expect(show.mock.calls.map((c) => [c[0].employeeId, c[0].note, c[0].days.length, c[0].withReason])).toEqual([
			['emp_1', 'lv_from_day', 1, true],
			['', 'lv_from_day', 1, true],
			['emp_1', 'lv_from_roster', 2, false],
		]);
		expect(show.mock.calls[0]?.[0]).toMatchObject({ title: 'att_leave_for', mode: 'someone', picker: true });
		// Saved, the roster's days are no longer picked; dismissed, they stay.
		const roster = { rosterPick: { set: vi.fn() } };
		Object.assign(h.page, { orgCalendar: () => roster });
		outcomes[1]?.no('closed');
		outcomes[2]?.ok(undefined);
		await h.settle();
		expect(roster.rosterPick.set).toHaveBeenCalledTimes(1);
		expect(roster.rosterPick.set).toHaveBeenCalledWith(null);
		Object.assign(h.page, { orgCalendar: () => undefined });
		outcomes[0]?.ok(undefined);
		await h.settle();
		open.mockRestore();
		h.page.calAct({ kind: 'closed', locationId: 'loc_b', day: '2026-11-10' });
		await h.redraw();
		expect(h.page.closure()?.day).toBe('2026-11-10');
		h.page.calAct({ kind: 'extra', locationId: 'loc_b', day: '2026-11-15' });
		await h.redraw();
		expect(h.page.extra()?.day).toBe('2026-11-15');
		h.page.calAct({ kind: 'unmark', locationId: 'loc_b', day: '2026-11-16' });
		await h.settle();
		expect(h.gateway.unmarkDay).toHaveBeenCalledWith('loc_b', '2026-11-16');
		const opened = h.asked.length;
		h.page.calAct({ kind: 'everyone', locationId: 'loc_b', day: '2026-11-27' });
		await h.redraw();
		// Mark everyone present asks for its reason first (its own pop-up).
		expect(h.asked.length).toBe(opened + 1);
		// Without the page's pop-ups (no template), a closure or an extra day opens nothing.
		const bare = await attendance({ bare: true });
		bare.page.calAct({ kind: 'closed', locationId: 'loc_b', day: '2026-11-10' });
		bare.page.calAct({ kind: 'extra', locationId: 'loc_b', day: '2026-11-15' });
		expect([bare.page.closure(), bare.page.extra()]).toEqual([null, null]);
	});

	it('opens no day for someone not in the month, nor without both a person and a day', async () => {
		const stranger = await attendance({
			route: {
				snapshot: { queryParamMap: convertToParamMap({ employeeId: 'emp_9', day: '2026-11-02' }) },
			},
		});
		expect([stranger.page.form(), stranger.refs.length, stranger.page.locationId()]).toEqual([null, 0, 'loc_b']);
		// The first month read settles the link: a later month or store with the person in it opens nothing.
		stranger.gateway.grid.mockImplementation((month: string, locationId: string) =>
			of(grid({ month, locationId, people: [{ ...ASHA, employeeId: 'emp_9' }] })),
		);
		stranger.page.locationId.set('loc_s');
		await stranger.settle();
		expect([stranger.page.form(), stranger.refs.length]).toEqual([null, 0]);
		const noDay = await attendance({
			route: { snapshot: { queryParamMap: convertToParamMap({ month: '2026-09', employeeId: 'emp_1' }) } },
		});
		expect([noDay.page.month(), noDay.page.form(), noDay.refs.length]).toEqual(['2026-09', null, 0]);
		const bare = await attendance({
			bare: true,
			route: {
				snapshot: { queryParamMap: convertToParamMap({ employeeId: 'emp_1', day: '2026-11-02' }) },
			},
		});
		expect([bare.page.form(), bare.refs.length]).toEqual([null, 0]);
	});

	it('opens this month at the first store for a route with nothing asked', async () => {
		for (const route of [{}, { snapshot: {} }]) {
			const { page, refs } = await attendance({ route });
			expect([page.month(), page.locationId(), refs.length]).toEqual(['2026-11', 'loc_b', 0]);
		}
	});

	it('shows the month as a grid of days or as its penalties, on its chips', async () => {
		const { page, find, settle } = await attendance();
		const grid = find<HTMLButtonElement>('#att_view_grid') as HTMLButtonElement;
		const penalties = find<HTMLButtonElement>('#att_view_penalties') as HTMLButtonElement;
		expect([
			page.view(),
			grid.classList.contains('btn-theme'),
			penalties.classList.contains('btn-outline'),
		]).toEqual(['grid', true, true]);
		expect([find('#att_cell_emp_1_2026-11-02') === null, find('app-attendance-penalties')]).toEqual([false, null]);
		penalties.click();
		await settle();
		const tab = find('app-attendance-penalties') as HTMLElement & { month: string; locationId: string };
		expect([page.view(), tab.month, tab.locationId, find('#att_cell_emp_1_2026-11-02')]).toEqual([
			'penalties',
			'2026-11',
			'loc_b',
			null,
		]);
		expect(penalties.classList.contains('btn-theme')).toBe(true);
		grid.click();
		await settle();
		expect([page.view(), find('app-attendance-penalties')]).toEqual(['grid', null]);
	});

	it('opens on the penalties when the link asks for them', async () => {
		const asked = await attendance({
			route: { snapshot: { queryParamMap: convertToParamMap({ tab: 'penalties' }) } },
		});
		expect(asked.page.view()).toBe('penalties');
		const other = await attendance({ route: { snapshot: { queryParamMap: convertToParamMap({ tab: 'grid' }) } } });
		expect(other.page.view()).toBe('grid');
	});

	describe('the calendar, the lock’s open days, closures and extra days (N5-N8)', () => {
		const nobodyOn27 = () => grid({ people: [ASHA, { ...RAFIQ, unmarkedDays: ['2026-11-27'] }] });
		// K A: the organisation calendar replaced the store's month calendar; its day's pop-up of actions stays (listed
		// for the end-of-project clean-up) and is opened here as the old calendar opened it.
		const actions = async (h: Awaited<ReturnType<typeof attendance>>, day: string) => {
			const node = h.fixture.debugElement.queryAllNodes((n) => !!n.references['actionsModal'])[0];
			h.page.pickDay(node?.references['actionsModal'] as TemplateRef<unknown>, {
				day,
				number: Number(day.slice(8)),
				kind: h.page.grid.data()?.closures.some((c) => c.day === day) ? 'closed' : 'open_some',
				label: '',
			});
			await h.redraw();
		};

		it('shows the month as a calendar on its chip, and names the days that wait for an answer', async () => {
			const h = await attendance({ grid: nobodyOn27() });
			expect(h.page.blockers().map((b) => [b.day, b.nobody, b.names])).toEqual([
				['2026-11-06', false, 'Asha Das'],
				['2026-11-07', false, 'Asha Das'],
				['2026-11-27', true, 'Asha Das, Rafiq Ali'],
			]);
			expect(text(h.find('#att_blockers b'))).toBe('att_blockers_title');
			expect([h.find('#att_blocker_closed_2026-11-06'), h.find('#att_blocker_open_2026-11-06') === null]).toEqual(
				[null, false],
			);
			expect([
				h.find('#att_blocker_closed_2026-11-27') === null,
				h.find('#att_blocker_everyone_2026-11-27') === null,
			]).toEqual([false, false]);
			// The day's buttons wrap on a phone and a tablet, and keep to one row on a desktop.
			const row = h.find('#att_blocker_everyone_2026-11-27')?.parentElement;
			expect([row?.classList.contains('flex-wrap'), row?.classList.contains('flex-xl-nowrap')]).toEqual([
				true,
				true,
			]);
			h.find<HTMLButtonElement>('#att_view_calendar')?.click();
			await h.settle();
			// K A: the Calendar view is the organisation calendar; the month-end notes stay with the days.
			expect([
				h.page.view(),
				h.find('app-org-calendar') === null,
				h.find('#att_cell_emp_1_2026-11-02'),
				h.find('#att_blockers'),
			]).toEqual(['calendar', false, null, null]);
			const loading = await attendance({ grid: null });
			expect(loading.page.blockers()).toEqual([]);
			const locked = await attendance({ grid: grid({ lockedAt: '2026-12-01T05:30:00.000Z' }) });
			expect(locked.find('#att_blockers')).toBeNull();
			const manager = await attendance({ grid: nobodyOn27(), permissions: ['attendance.index'] });
			expect([
				manager.find('#att_blocker_closed_2026-11-27'),
				manager.find('#att_blocker_open_2026-11-27') === null,
			]).toEqual([null, false]);
		});

		it('offers a day clicked on the calendar to open, or to mark closed or extra, or to take a mark off', async () => {
			const h = await attendance({
				grid: grid({ closures: [{ day: '2026-11-16', reason: 'Flooded', paid: true }] }),
			});
			await actions(h, '2026-11-02');
			expect(h.page.picked()?.day).toBe('2026-11-02');
			expect([
				inModal('#att_action_open') === null,
				inModal('#att_action_closed') === null,
				inModal('#att_action_extra') === null,
				inModal('#att_action_unmark'),
			]).toEqual([false, false, false, null]);
			await actions(h, '2026-11-16');
			expect([inModal('#att_action_unmark') === null, inModal('#att_action_closed')]).toEqual([false, null]);
			(inModal('#att_action_unmark') as HTMLButtonElement).click();
			await h.settle();
			expect(h.gateway.unmarkDay).toHaveBeenCalledWith('loc_b', '2026-11-16');
			expect(h.notifier.showSuccess).toHaveBeenCalledWith('att_cal_unmarked');
			h.gateway.unmarkDay.mockReturnValueOnce(throwError(() => refusal('attendance_locked')));
			await h.page.unmark('2026-11-16');
			expect(h.notifier.showError).toHaveBeenCalledWith("This month's attendance is locked.");
			expect(h.page.busy()).toBe(false);
		});

		it('opens a waiting day in the grid with its first unmarked person, else the first person', async () => {
			const h = await attendance();
			await actions(h, '2026-11-06');
			(inModal('#att_action_open') as HTMLButtonElement).click();
			await h.settle();
			expect([h.page.view(), h.page.form()?.person.employeeId, h.page.form()?.day]).toEqual([
				'grid',
				'emp_1',
				'2026-11-06',
			]);
			expect(h.refs[0]?.close).toHaveBeenCalled();
			h.page.openInGrid('2026-11-02');
			expect(h.page.form()?.person.employeeId).toBe('emp_1');
			h.find<HTMLButtonElement>('#att_blocker_open_2026-11-07')?.click();
			expect(h.page.form()?.day).toBe('2026-11-07');
			const loading = await attendance({ grid: null });
			loading.page.openInGrid('2026-11-02');
			expect(loading.page.form()).toBeNull();
			const bare = await attendance({ bare: true });
			bare.page.openInGrid('2026-11-02');
			expect(bare.page.form()).toBeNull();
		});

		it('marks a day closed by the company, paid or not, at the stores ticked, with its reason', async () => {
			const h = await attendance({ grid: nobodyOn27() });
			h.find<HTMLButtonElement>('#att_blocker_closed_2026-11-27')?.click();
			await h.redraw();
			expect(h.page.closure()).toEqual({ day: '2026-11-27', reason: '', paid: true, locationIds: ['loc_b'] });
			expect(text(inModal('.modal-title'))).toBe('att_closure_title');
			const save = inModal<HTMLButtonElement>('#att_closure_save') as HTMLButtonElement;
			expect(save.disabled).toBe(true);
			await enter(h.redraw, inModal('#att_closure_reason'), '  Flooded  ');
			expect(save.disabled).toBe(false);
			(inModal('#att_closure_store_loc_b') as HTMLInputElement).click();
			await h.redraw();
			expect([h.page.closure()?.locationIds, save.disabled]).toEqual([[], true]);
			(inModal('#att_closure_store_loc_s') as HTMLInputElement).click();
			(inModal('#att_closure_store_loc_b') as HTMLInputElement).click();
			await enter(h.redraw, inModal('#att_closure_paid'), 'unpaid');
			save.click();
			await h.settle();
			expect(h.gateway.markDay).toHaveBeenCalledWith('2026-11-27', {
				kind: 'closed',
				locationIds: ['loc_s', 'loc_b'],
				reason: 'Flooded',
				paid: false,
			});
			expect(h.notifier.showSuccess).toHaveBeenCalledWith('att_cal_saved');
			h.gateway.markDay.mockReturnValueOnce(throwError(() => refusal('calendar_day_changed')));
			await h.page.saveClosure();
			expect(h.notifier.showError).toHaveBeenCalledWith(
				'Someone else changed that day meanwhile. Open it again.',
			);
			await actions(h, '2026-11-02');
			(inModal('#att_action_closed') as HTMLButtonElement).click();
			expect(h.page.closure()?.day).toBe('2026-11-02');
		});

		it('marks an extra working day with its pay rules, each kind of pay and for whom', async () => {
			const h = await attendance();
			await actions(h, '2026-11-02');
			(inModal('#att_action_extra') as HTMLButtonElement).click();
			await h.redraw();
			expect(h.page.extra()).toEqual({ day: '2026-11-02', reason: '', rules: [blankRule()] });
			expect(blankRule()).toEqual({ kind: 'multiple', value: 2, leaveKey: '', who: 'all', employeeIds: [] });
			const save = inModal<HTMLButtonElement>('#att_extra_save') as HTMLButtonElement;
			expect([save.disabled, inModal('#att_extra_rule_remove_0'), inModal('app-advanced-dropdown')]).toEqual([
				true,
				null,
				null,
			]);
			await enter(h.redraw, inModal('#att_extra_reason'), ' Wedding season ');
			expect(save.disabled).toBe(false);
			for (let i = 0; i < 3; i++) (inModal('#att_extra_rule_add') as HTMLButtonElement).click();
			await h.redraw();
			await enter(h.redraw, inModal('#att_extra_kind_1'), 'fixed');
			await enter(h.redraw, inModal('#att_extra_value_1'), '500');
			await enter(h.redraw, inModal('#att_extra_kind_2'), 'percent');
			await enter(h.redraw, inModal('#att_extra_value_2'), '150');
			await enter(h.redraw, inModal('#att_extra_kind_3'), 'comp_off');
			expect(inModal('#att_extra_leave_0')).toBeNull();
			await enter(h.redraw, inModal('#att_extra_leave_3'), 'CL');
			await enter(h.redraw, inModal('#att_extra_value_3'), '1');
			(inModal('#att_extra_who_3_only') as HTMLInputElement).click();
			await h.redraw();
			expect(inModal('app-advanced-dropdown')).not.toBeNull();
			h.page.pickPeople(3, ['emp_1', 2]);
			h.page.setExtraRule(0, { who: 'except', employeeIds: ['emp_2'] });
			h.page.setExtraRule(0, { who: 'all' });
			await h.page.saveExtra();
			expect(h.gateway.markDay).toHaveBeenLastCalledWith('2026-11-02', {
				kind: 'extra',
				locationId: 'loc_b',
				reason: 'Wedding season',
				rules: [
					{ pay: { kind: 'multiple', times: 2 }, who: 'all', employeeIds: [] },
					{ pay: { kind: 'fixed', amountINR: 500 }, who: 'all', employeeIds: [] },
					{ pay: { kind: 'percent', percent: 150 }, who: 'all', employeeIds: [] },
					{ pay: { kind: 'comp_off', leaveKey: 'CL', days: 1 }, who: 'only', employeeIds: ['emp_1', '2'] },
				],
			});
			(inModal('#att_extra_rule_remove_3') as HTMLButtonElement).click();
			expect(h.page.extra()?.rules).toHaveLength(3);
			for (const i of [0, 0, 0]) h.page.removeExtraRule(i);
			expect(h.page.extra()?.rules).toHaveLength(1);
		});

		it('changes nothing with no closure or extra day open', async () => {
			const h = await attendance();
			h.page.toggleClosureStore('loc_s');
			h.page.setClosure({ reason: 'x' });
			h.page.setExtra({ reason: 'x' });
			h.page.addExtraRule();
			h.page.removeExtraRule(0);
			h.page.setExtraRule(0, { value: 3 });
			await h.page.saveClosure();
			await h.page.saveExtra();
			expect([h.page.closure(), h.page.extra(), h.gateway.markDay.mock.calls.length]).toEqual([null, null, 0]);
		});

		it('marks everyone not yet marked present on a day, with a reason', async () => {
			const h = await attendance({ grid: nobodyOn27(), reason: 'Stock-taking, everyone in' });
			h.find<HTMLButtonElement>('#att_blocker_everyone_2026-11-27')?.click();
			await h.settle();
			expect(h.asked[0]).toMatchObject({
				title: 'att_everyone_title',
				body: 'att_everyone_body',
				label: 'att_reason',
				confirm: 'att_everyone_confirm',
			});
			expect(h.gateway.markEveryone).toHaveBeenCalledWith('loc_b', '2026-11-27', {
				status: 'present',
				reason: 'Stock-taking, everyone in',
			});
		});

		it('offers the people at the location by name, and writes a day short', async () => {
			const h = await attendance();
			expect(h.page.peopleOptions()).toEqual([
				{ id: 'emp_1', name: 'Asha Das' },
				{ id: 'emp_2', name: 'Rafiq Ali' },
			]);
			expect(h.page.shortDay('2026-11-02')).toBe(shortDate('2026-11-02'));
			const loading = await attendance({ grid: null });
			expect(loading.page.peopleOptions()).toEqual([]);
		});
	});
});

describe(
	'Payroll › Attendance: the roll, closures, days to come and what holds the lock (payfix)',
	PAGE_RENDERS,
	() => {
		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(new Date('2026-11-26T06:00:00.000Z'));
		});
		afterEach(() => vi.useRealTimers());

		const GOPAL: Person = {
			...RAFIQ,
			employeeId: 'emp_3',
			name: 'Gopal Hazra',
			code: 'ST-013',
			joinedOn: '2026-11-12',
		};
		const GONE: Person = {
			...RAFIQ,
			employeeId: 'emp_4',
			name: 'Gone Before',
			joinedOn: '2020-01-01',
			leftOn: '2026-11-10',
		};
		const blocker = (locationId: string, name: string, over: Record<string, number> = {}) => ({
			locationId,
			name,
			unmarked: 0,
			upcoming: 0,
			waiting: 0,
			incomplete: 0,
			...over,
		});
		const month = (over: Partial<AttendanceMonthGrid> = {}) =>
			grid({
				people: [GOPAL, GONE],
				today: '2026-11-26',
				closures: [{ day: '2026-11-26', reason: 'Stock-taking', paid: true }],
				extraDays: [{ day: '2026-11-22', reason: 'Wedding sale' }],
				lockBlockers: [
					blocker('loc_b', 'Barasat'),
					blocker('loc_s', 'Sodepur', { unmarked: 1, waiting: 2, incomplete: 1 }),
					blocker('loc_x', '', { unmarked: 3, upcoming: 4 }),
				],
				...over,
			});

		it('draws a day off the roll as not theirs, a closure as C, an extra day not worked as a weekly off', async () => {
			const { page, find, redraw } = await attendance({ grid: month() });
			expect(page.cell(GOPAL, '2026-11-10')).toMatchObject({ kind: 'not_employed', letter: '', open: false });
			expect(page.cell(GONE, '2026-11-12')).toMatchObject({ kind: 'not_employed', open: false });
			expect(page.cell(GONE, '2026-11-09').kind).toBe('upcoming');
			expect(page.cell(GOPAL, '2026-11-26')).toMatchObject({ kind: 'closed', letter: 'C', tone: 'bg-dark' });
			expect(page.cell(GOPAL, '2026-11-22')).toMatchObject({ kind: 'weekly_off', letter: 'WO' });
			const off = find('#att_cell_emp_3_2026-11-10') as HTMLElement;
			expect([off.tagName, text(off), off.title]).toEqual([
				'SPAN',
				'—',
				'Gopal Hazra · Tue, 10 Nov 2026 · att_not_employed',
			]);
			expect((find('#att_cell_emp_3_2026-11-26') as HTMLElement).title).toBe(
				'Gopal Hazra · Thu, 26 Nov 2026 · att_cal_kind_closed',
			);
			expect((find('#att_cell_emp_3_2026-11-14') as HTMLElement).title).toBe(
				'Gopal Hazra · Sat, 14 Nov 2026 · att_status_holiday',
			);
			expect((find('#att_cell_emp_3_2026-11-27') as HTMLElement).title).toBe(
				'Gopal Hazra · Fri, 27 Nov 2026 · att_cal_kind_upcoming',
			);
			// The name with the staff code under it, the day's weekday under its number, today marked.
			expect(text(find('#att_grid tbody td'))).toBe('Gopal Hazra ST-013');
			expect(page.weekday('2026-11-26')).toBe('payroll_weekday_4');
			expect(find('#att_grid thead th.text-danger')?.textContent).toContain('26');
			// A day off the roll opens nothing; a closure opens as closed.
			page.openDay({} as TemplateRef<unknown>, GOPAL, '2026-11-10');
			expect(page.form()).toBeNull();
			find<HTMLButtonElement>('#att_cell_emp_3_2026-11-26')?.click();
			await redraw();
			expect(page.form()?.was).toBe('att_cal_kind_closed');
			// The legend: each letter in its colour, and the dash for a day off the roll.
			expect([...(find('#att_legend')?.querySelectorAll('.badge') ?? [])].map((b) => text(b))).toEqual(
				page.legend.map((l) => l.letter),
			);
			expect(text(find('#att_legend'))).toContain('att_not_employed');
		});

		it('names what holds the lock at the other locations, opens their month, and says when the month can lock', async () => {
			const { page, find, settle } = await attendance({ grid: month() });
			expect(page.elsewhere().map((b) => b.locationId)).toEqual(['loc_s', 'loc_x']);
			expect(page.elsewhereLine(page.elsewhere()[0] as never)).toBe(
				'att_elsewhere_unmarked · att_elsewhere_waiting · att_elsewhere_incomplete',
			);
			expect(page.elsewhereLine(page.elsewhere()[1] as never)).toBe('att_elsewhere_unmarked');
			expect(page.elsewhereLine(blocker('loc_y', 'Y', { waiting: 1 }))).toBe('att_elsewhere_waiting');
			expect([page.upcoming(), page.lockable(), page.lockWhy(), page.lastDay()]).toEqual([
				4,
				false,
				'att_lock_why_elsewhere',
				'Mon, 30 Nov 2026',
			]);
			expect(find<HTMLButtonElement>('#att_lock')?.disabled).toBe(true);
			expect(find('#att_lock')?.title).toBe('att_lock_why_elsewhere');
			expect(text(find('#att_elsewhere'))).toContain('att_elsewhere_other');
			expect(find('#att_elsewhere_open_loc_x')).toBeNull();
			expect(find('#att_upcoming_note')).not.toBeNull();
			find<HTMLButtonElement>('#att_elsewhere_open_loc_s')?.click();
			await settle();
			expect(page.locationId()).toBe('loc_s');
		});

		it('offers Lock only when no location holds it, and says why not otherwise', async () => {
			const clear = await attendance({ grid: month({ lockBlockers: [blocker('loc_b', 'Barasat')] }) });
			expect([clear.page.lockable(), clear.page.lockWhy(), clear.find('#att_elsewhere')]).toEqual([
				true,
				'',
				null,
			]);
			// K2 A: with nothing in the way, its own name on hover (it may show as its lock alone).
			expect(clear.find('#att_lock')?.title).toBe('att_lock');
			const waitingHere = await attendance({
				grid: month({ lockBlockers: [blocker('loc_b', 'Barasat', { waiting: 1 })] }),
			});
			expect(waitingHere.page.lockWhy()).toBe('att_lock_why_here');
			const incompleteHere = await attendance({
				grid: month({ lockBlockers: [blocker('loc_b', 'Barasat', { incomplete: 1 })] }),
			});
			expect(incompleteHere.page.lockWhy()).toBe('att_lock_why_here');
			const toCome = await attendance({
				grid: month({ lockBlockers: [blocker('loc_b', 'Barasat', { upcoming: 2 })] }),
			});
			expect([toCome.page.lockWhy(), toCome.find('#att_upcoming_note') !== null]).toEqual([
				'att_lock_why_upcoming',
				true,
			]);
			const unanswered = await attendance({ grid: grid({ lockBlockers: [blocker('loc_b', 'Barasat')] }) });
			expect(unanswered.page.lockWhy()).toBe('att_lock_why_here');
			const loading = await attendance({ grid: null });
			expect([
				loading.page.lockable(),
				loading.page.lockWhy(),
				loading.page.upcoming(),
				loading.page.elsewhere(),
				loading.page.today(),
			]).toEqual([false, 'att_lock_why_upcoming', 0, [], '2026-11-26']);
			const lockedMonth = await attendance({ grid: month({ lockedAt: '2026-12-01T05:00:00.000Z' }) });
			expect([lockedMonth.page.lockable(), lockedMonth.find('#att_elsewhere')]).toEqual([false, null]);
		});
	},
);

describe('Payroll › Attendance: who may see it, and its toolbar always on one line (K2 A, AC A)', PAGE_RENDERS, () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-26T06:00:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('shows one clean line to someone who may not see attendance, and asks the API nothing', async () => {
		const h = await attendance({ permissions: ['attendance.use', 'accounts.index'] });
		expect(h.page.mayView()).toBe(false);
		expect(text(h.find('#att_no_access'))).toBe('att_no_access');
		expect([h.find('#att_toolbar'), h.find('#att_title_row'), h.find('#att_grid')]).toEqual([null, null, null]);
		expect([h.gateway.stores.mock.calls.length, h.gateway.grid.mock.calls.length]).toEqual([0, 0]);
	});

	it('shows the month read only to someone who may only see and export it (the accountant)', async () => {
		const h = await attendance({ permissions: ['attendance.export'] });
		expect([h.page.mayView(), h.page.mayAsk(), h.page.mayEdit()]).toEqual([true, false, false]);
		expect(h.find('#att_no_access')).toBeNull();
		// No Apply leave, no month actions; the month, the store, the report list, the view and Export stay.
		expect([h.find('#att_leave_for'), h.find('#att_bio_open'), h.find('#att_lock')]).toEqual([null, null, null]);
		expect(
			['#att_month', '#att_store', '#att_report', '#att_view_grid', '#att_export'].map((s) => !!h.find(s)),
		).toEqual([true, true, true, true, true]);
		// Each day shows as it is, named on hover, and opens nothing.
		const day = h.find('#att_cell_emp_1_2026-11-02') as HTMLElement;
		expect([day.tagName, day.parentElement?.title, text(day)]).toEqual([
			'SPAN',
			'Asha Das · Mon, 2 Nov 2026 · att_status_present',
			'P',
		]);
		expect(h.find('#att_cell_emp_1_2026-11-02')?.classList.contains('pe-none')).toBe(true);
		expect(h.find('#att_cell_emp_1_2026-11-27')?.tagName).toBe('SPAN');
		const modals = TestBed.inject(NgbModal);
		h.page.openDay({} as TemplateRef<unknown>, h.page.grid.data()?.people[0] as never, '2026-11-02');
		h.page.pickDay({} as TemplateRef<unknown>, { day: '2026-11-02' } as never);
		expect([vi.mocked(modals.open).mock.calls.length, h.page.picked(), h.page.form()]).toEqual([0, null, null]);
		// The days still to answer are listed, without Open the day.
		expect(h.find('#att_blockers')).not.toBeNull();
		expect(h.find('#att_blocker_open_2026-11-06')).toBeNull();
	});

	it('puts the month’s state beside the title and the owner’s month actions on the title row', async () => {
		const h = await attendance();
		const title = h.find('#att_title_row') as HTMLElement;
		expect(title.classList.contains('title-header')).toBe(true);
		expect(text(title.querySelector('h5'))).toBe('payroll_attendance');
		expect(['#att_month_state', '#att_bio_open', '#att_lock'].map((s) => !!title.querySelector(s))).toEqual([
			true,
			true,
			true,
		]);
		expect(h.find('#att_lock')?.getAttribute('aria-label')).toBe('att_lock');
		const bar = h.find('#att_toolbar') as HTMLElement;
		expect(
			['#att_month', '#att_store', '#att_report', '#att_view_grid', '#att_export', '#att_leave_for'].map(
				(s) => !!bar.querySelector(s),
			),
		).toEqual([true, true, true, true, true, true]);
		// The report list's longest choice is short enough for the row; the export keeps its whole name.
		const options = [...(h.find('#att_report')?.querySelectorAll('option') ?? [])].map((o) => text(o));
		expect(options).toEqual([
			'att_report_grid',
			'att_report_late',
			'att_report_absences',
			'att_report_leave_short',
		]);
		h.page.report.set('leave');
		expect(h.page.exportSource()?.title).toBe('payroll_attendance: att_report_leave');
		expect([h.page.monthShort('2026-11'), h.page.reportWords('late')]).toEqual(['Nov 2026', 'att_report_late']);
	});

	it('lists each part in More as its own lines, the current choice marked, each doing what the part does', async () => {
		const h = await attendance();
		expect(h.page.storeEntries()).toEqual([
			expect.objectContaining({ id: 'att_more_store_loc_b', text: 'Barasat', active: true }),
			expect.objectContaining({ id: 'att_more_store_loc_s', text: 'Sodepur', active: false }),
		]);
		h.page.storeEntries()[1]?.run();
		expect(h.page.locationId()).toBe('loc_s');
		expect(h.page.reportEntries().map((e) => [e.label, e.active])).toEqual([
			['att_report_grid', true],
			['att_report_late', false],
			['att_report_absences', false],
			['att_report_leave_short', false],
		]);
		h.page.reportEntries()[2]?.run();
		expect(h.page.report()).toBe('absences');
		expect(h.page.viewEntries().map((e) => [e.id, e.active])).toEqual([
			['att_more_view_grid', true],
			['att_more_view_calendar', false],
			['att_more_view_penalties', false],
		]);
		h.page.viewEntries()[2]?.run();
		expect(h.page.view()).toBe('penalties');
		// Export's own three, run by the Export menu itself.
		const run = vi.fn();
		Object.assign(h.page, { exporter: () => ({ run }) });
		expect(h.page.exportEntries().map((e) => e.label)).toEqual([
			'export_as_csv',
			'export_as_xlsx',
			'export_as_pdf',
		]);
		h.page.exportEntries()[1]?.run();
		expect(run).toHaveBeenCalledWith('xlsx');
		Object.assign(h.page, { exporter: () => undefined });
		h.page.exportEntries()[0]?.run();
		expect(run).toHaveBeenCalledOnce();
	});

	it('opens Apply leave and the biometric upload from More, and offers Lock there greyed with why', async () => {
		const h = await attendance();
		const modals = TestBed.inject(NgbModal);
		expect(h.page.leaveEntries()[0]).toMatchObject({ icon: 'ri-user-add-line', disabled: false });
		// L A: Apply leave for someone is its own page (P12).
		const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
		h.page.leaveEntries()[0]?.run();
		h.find<HTMLButtonElement>('#att_leave_for')?.click();
		expect(navigate.mock.calls).toEqual([[['/payroll/attendance/leave']], [['/payroll/attendance/leave']]]);
		expect(h.page.bioEntries()[0]).toMatchObject({ icon: 'ri-fingerprint-line', disabled: false });
		h.page.bioEntries()[0]?.run();
		expect(h.page.bio()?.fileName).toBe('');
		expect(vi.mocked(modals.open).mock.calls.length).toBe(1);
		expect(h.page.lockEntries()[0]).toMatchObject({
			label: 'att_lock',
			disabled: true,
			title: 'att_lock_why_here',
			titleParams: { day: 'Mon, 30 Nov 2026' },
		});
		h.page.lockEntries()[0]?.run();
		expect(h.gateway.lock).not.toHaveBeenCalled();
		const clear = await attendance({
			grid: grid({ people: [RAFIQ], lockBlockers: [] }),
		});
		expect(clear.page.lockEntries()[0]).toMatchObject({ disabled: false, title: undefined });
		const loading = await attendance({ grid: null });
		expect(loading.page.leaveEntries()[0]?.disabled).toBe(true);
	});

	it('opens nothing from More while the page has no pop-ups to open', async () => {
		const h = await attendance({ bare: true });
		h.page.bioEntries()[0]?.run();
		expect(vi.mocked(TestBed.inject(NgbModal).open)).not.toHaveBeenCalled();
	});
});
