import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { addDays } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttendanceGateway, type OverviewAsk } from '@core/accounts/attendance.gateway';
import { InsightsGateway } from '@core/insights/insights.gateway';
import { AuthStore } from '@core/state/auth.store';

import { CalHeader } from './cal-header';
import { daysThrough, monthOf, weekdayOf } from './calendar-model';
import { OrgCalendar, type RosterPick, byCode, byRow, quarterMonths, unmarkedFirst } from './org-calendar';

import type { AttendanceDay, AttendanceMonthGrid, AttendanceOverview } from '@saha-textile/contracts';

/**
 * Section 14 (K A): the organisation calendar: month, week, day, the day's panel, quarter, year and a custom range, with
 * Locations, Team, Find a person and the festival season; the owner's sales mark; a day's buttons ask the page.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();
const rec = (employeeId: string, day: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `${employeeId}_${day}`,
	employeeId,
	day,
	locationId: 'g',
	status: 'present',
	leaveKey: null,
	inAt: at(day, '10:25'),
	outAt: at(day, '19:38'),
	lateMinutes: 0,
	markedBy: `adm_${employeeId}`,
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
const STORES = [
	{ id: 'g', name: 'Gariahat store' },
	{ id: 's', name: 'Siliguri store' },
];
const SEASONS = [
	{ id: 'puja', name: { en: 'Puja shopping 2026', bn: 'পুজো 2026' }, from: '2026-09-23', to: '2026-10-21' },
	{ id: 'wed', name: { en: 'Wedding season 2026–27' }, from: '2026-11-15', to: '2027-02-15' },
	// A season named in no language the page knows (the API always sends English; the page still copes).
	{ id: 'old', name: {} as { en: string }, from: '2025-04-01', to: '2025-04-15' },
];
const RULES = [{ pay: { kind: 'multiple' as const, times: 2 }, who: 'all' as const, employeeIds: [] }];

/** The organisation calendar's days for a range, as the API counts them. */
function overview(ask: OverviewAsk): AttendanceOverview {
	return {
		from: ask.from,
		to: ask.to,
		today: '2026-12-02',
		locations: STORES,
		departments: ['Sales', 'Warehouse'],
		people: [
			{ id: 'rina', name: 'Rina Das', code: 'ST-002', locationId: 'g' },
			{ id: 'pradip', name: 'Pradip Roy', code: '', locationId: 'x' },
		],
		leaveTypes: [
			{ key: 'CL', name: 'Casual leave', onRequest: false },
			{ key: 'ML', name: 'Maternity leave', onRequest: true },
		],
		seasons: SEASONS,
		days: daysThrough(ask.from, ask.to).map((day) => {
			const sunday = weekdayOf(day) === 6;
			return {
				day,
				holiday: day === '2026-10-02' ? 'Gandhi Jayanti' : null,
				closures: day === '2026-10-31' ? [{ locationId: 's', reason: 'Town bandh', paid: true }] : [],
				extraDays: day === '2026-10-18' ? [{ locationId: 'g', reason: 'Puja rush', rules: RULES }] : [],
				off: sunday && day !== '2026-10-18',
				expected: sunday && day !== '2026-10-18' ? 0 : 6,
				in: day > '2026-12-02' ? 0 : 5,
				late: 0,
				half: 0,
				absent: day === '2026-10-05' ? 1 : 0,
				unmarked: day === '2026-10-06' ? 1 : 0,
				asked: 0,
				leave: day === '2026-10-07' ? { CL: 1 } : {},
			};
		}),
		months: [...new Set(daysThrough(ask.from, ask.to).map(monthOf))].map((month) => ({
			month,
			locked: month <= '2026-11',
			run: month === '2026-10' ? ('paid' as const) : month === '2026-11' ? ('posted' as const) : null,
			paidOn: month === '2026-10' ? '2026-11-07' : null,
		})),
	};
}

const SHIFT = { key: 'DAY', name: 'Day shift', start: '10:30', end: '19:30', graceMinutes: 10 };
/** A store's month: Rina in on the days she marked, Moumita without marks, Tapas on sick leave on 2 Dec. */
function grid(month: string, locationId: string): AttendanceMonthGrid {
	const days = daysThrough(`${month}-01`, `${month}-${month === '2026-11' ? '30' : '31'}`);
	return {
		month,
		locationId,
		today: '2026-12-02',
		lockedAt: month === '2026-11' ? '2026-12-01T05:30:00.000Z' : null,
		lockBlockers: [],
		changeFrom: null,
		offDays: days.filter((d) => weekdayOf(d) === 6),
		holidays: [],
		closures: [],
		extraDays: [],
		leaveTypes: [{ key: 'CL', name: 'Casual leave' }],
		people:
			locationId === 'g'
				? [
						{
							employeeId: 'rina',
							name: 'Rina Das',
							code: 'ST-002',
							shift: SHIFT,
							department: 'Sales',
							joinedOn: '2019-03-11',
							leftOn: null,
							days: [
								rec('rina', '2026-11-30'),
								rec('rina', '2026-12-02', {
									status: 'incomplete',
									outAt: null,
									inAt: at('2026-12-02', '10:52'),
									lateMinutes: 12,
								}),
							].filter((d) => d.day.startsWith(month)),
							paidDays: 0,
							leaveByType: {},
							withoutPay: 0,
							lateMarks: 0,
							unmarked: 0,
							unmarkedDays: [],
						},
						{
							employeeId: 'moumita',
							name: 'Moumita Ghosh',
							code: 'ST-003',
							shift: SHIFT,
							department: 'Sales',
							joinedOn: '2019-03-11',
							leftOn: null,
							days: [
								rec('moumita', '2026-11-30', { status: 'half', outAt: at('2026-11-30', '15:30') }),
							].filter((d) => d.day.startsWith(month)),
							paidDays: 0,
							leaveByType: {},
							withoutPay: 0,
							lateMarks: 0,
							unmarked: 0,
							unmarkedDays: [],
						},
						{
							employeeId: 'tapas',
							name: 'Tapas Pal',
							code: 'ST-004',
							department: 'Warehouse',
							joinedOn: '2026-12-02',
							days: [
								rec('tapas', '2026-12-02', {
									status: 'leave',
									leaveKey: 'CL',
									inAt: null,
									outAt: null,
									markedBy: null,
									changedBy: 'o',
								}),
							].filter((d) => d.day.startsWith(month)),
							paidDays: 0,
							leaveByType: {},
							withoutPay: 0,
							lateMarks: 0,
							unmarked: 0,
							unmarkedDays: [],
						},
					].filter((p) => p.employeeId !== 'tapas' || month >= '2026-12')
				: [],
	};
}

interface Options {
	permissions?: string[];
	month?: string;
	mayAsk?: boolean;
	mayEdit?: boolean;
	bare?: boolean;
	/** The oldest day the reader may change; none unless a test says so. */
	changeFrom?: string;
}

async function calendar(options: Options = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.cal-test-panel').forEach((n) => n.remove());
	const gateway = {
		stores: vi.fn(() => of(STORES)),
		overview: vi.fn((ask: OverviewAsk) => of(overview(ask))),
		grid: vi.fn((month: string, locationId: string) =>
			of({ ...grid(month, locationId), changeFrom: options.changeFrom ?? null }),
		),
	};
	const insights = {
		read: vi.fn(() =>
			of({
				from: '2025-12-03',
				to: '2026-12-02',
				days: [
					{ day: '2026-10-05', sales: 125_000 },
					{ day: '2026-10-18', sales: 390_000 },
				],
			}),
		),
	};
	const panels: { result: Promise<unknown>; dismiss: () => void }[] = [];
	const offcanvas = {
		dismiss: vi.fn(),
		open: vi.fn((content: TemplateRef<unknown>) => {
			let close: (v: unknown) => void = () => undefined;
			const result = new Promise((_, reject) => (close = reject));
			const ref = { result, dismiss: () => close('dismissed') };
			const view = content.createEmbeddedView({ $implicit: ref });
			TestBed.inject(ApplicationRef).attachView(view);
			view.detectChanges();
			const holder = document.createElement('div');
			holder.className = 'cal-test-panel';
			holder.append(...(view.rootNodes as Node[]));
			document.body.append(holder);
			panels.push(ref);
			return ref;
		}),
	};
	TestBed.configureTestingModule({
		imports: [
			OrgCalendar,
			TranslocoTestingModule.forRoot({
				langs: { en: {}, bn: {} },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: AttendanceGateway, useValue: gateway },
			{ provide: InsightsGateway, useValue: insights },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['attendance.index', 'insights.index']) },
			},
			{ provide: NgbOffcanvas, useValue: offcanvas },
		],
	});
	// The header is its own component (cal-header.spec.ts); the calendar drives it.
	TestBed.overrideComponent(OrgCalendar, {
		remove: { imports: [CalHeader] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	if (options.bare) TestBed.overrideComponent(OrgCalendar, { set: { template: '' } });
	const fixture = TestBed.createComponent(OrgCalendar);
	fixture.componentRef.setInput('month', options.month ?? '2026-10');
	fixture.componentRef.setInput('mayAsk', options.mayAsk ?? true);
	fixture.componentRef.setInput('mayEdit', options.mayEdit ?? true);
	fixture.detectChanges();
	await settle(fixture);
	const c = fixture.componentInstance;
	const acts: unknown[] = [];
	const months: string[] = [];
	c.act.subscribe((a) => acts.push(a));
	c.monthChange.subscribe((m) => months.push(m));
	const find = <T extends HTMLElement = HTMLElement>(s: string) => fixture.nativeElement.querySelector(s) as T | null;
	const all = (s: string) => [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(s)];
	const go = async (fn: () => void) => {
		fn();
		fixture.detectChanges();
		await settle(fixture);
	};
	return { fixture, c, gateway, insights, offcanvas, panels, acts, months, find, all, go };
}
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
const inPanel = (s: string) =>
	[...document.querySelectorAll('.cal-test-panel')].at(-1)?.querySelector<HTMLElement>(s) ?? null;

/**
 * Each test draws the whole organisation calendar; on a loaded machine (the coverage run saw load averages of 75 to 114) a test passed
 * Vitest's 5 s, and a test cut off keeps running under the next one. 20 s, as the attendance page's and the console's.
 */
describe('the organisation calendar (K A)', { timeout: 20_000 }, () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
		vi.setSystemTime(new Date('2026-12-02T05:35:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('orders people by staff code, the day’s rows by what they need, the panel’s stores by days to answer', () => {
		expect([
			byCode({ code: 'ST-2', name: 'b' }, { code: 'ST-1', name: 'a' }) > 0,
			byCode({ name: 'a' }, { name: 'b' }) < 0,
		]).toEqual([true, true]);
		const row = (order: number, sub: string, name: string) => ({ order, sub, name }) as never;
		expect([
			byRow(row(1, 'a', 'x'), row(0, 'a', 'x')) > 0,
			byRow(row(0, 'b', 'x'), row(0, 'a', 'x')) > 0,
			byRow(row(0, 'a', 'y'), row(0, 'a', 'x')) > 0,
		]).toEqual([true, true, true]);
		expect([{ unmarked: 0 }, { unmarked: 2 }].sort(unmarkedFirst)).toEqual([{ unmarked: 2 }, { unmarked: 0 }]);
	});

	it('finds the financial year’s quarter of a day', () => {
		expect([quarterMonths('2026-10-05'), quarterMonths('2027-02-01'), quarterMonths('2026-06-30')]).toEqual([
			['2026-10', '2026-11', '2026-12'],
			['2027-01', '2027-02', '2027-03'],
			['2026-04', '2026-05', '2026-06'],
		]);
	});

	it('opens at the page’s month: each day’s people, leave, banners, the season band, the owner’s sales, the panel', async () => {
		const { c, find, all, gateway, insights } = await calendar();
		expect(gateway.overview).toHaveBeenCalledWith({
			from: '2026-09-28',
			to: '2026-11-01',
			locationIds: [],
			department: '',
		});
		expect([c.view(), c.anchor(), c.label(), c.season(), c.bands().map((b) => b.id)]).toEqual([
			'month',
			'2026-10-01',
			'October 2026',
			'puja',
			['puja'],
		]);
		expect(all('#cal_org thead th').map((th) => text(th))).toEqual([
			'payroll_weekday_1',
			'payroll_weekday_2',
			'payroll_weekday_3',
			'payroll_weekday_4',
			'payroll_weekday_5',
			'payroll_weekday_6',
			'payroll_weekday_0',
		]);
		expect(text(find('#cal_org_2026-10-01 .cal-band-label'))).toBe('Puja shopping');
		expect(find('#cal_org_2026-10-02')?.className).toContain('table-info');
		expect(text(find('#cal_org_2026-10-02 .fw-semibold'))).toBe('Gandhi Jayanti');
		expect(text(find('#cal_org_2026-10-04 .text-muted'))).toBe('cal_kind_off');
		expect(text(find('#cal_org_2026-10-05 small'))).toBe('cal_in 5 / 6');
		expect(all('#cal_org_2026-10-05 .badge').map((b) => text(b))).toEqual(['cal_absent_letter 1']);
		expect(text(find('#cal_org_2026-10-06 .text-danger'))).toBe('cal_unmarked_n');
		expect(text(find('#cal_org_2026-10-18 .alert-light'))).toBe('cal_extra_day Gariahat');
		expect(text(find('#cal_org_2026-10-31 .alert-primary'))).toBe('cal_closed_at');
		expect(find('#cal_org_2026-10-18 .ri-alarm-warning-line')).not.toBeNull();
		expect(find('#cal_org_2026-10-05 .cal-sales i')?.style.height).toBe('32%');
		expect(find('#cal_org_2026-10-05 .cal-lock')).not.toBeNull();
		expect(insights.read).toHaveBeenCalledWith('sales/calendar');
		expect(find('.ri-bar-chart-fill')).not.toBeNull();
		const panel = c.panel();
		expect([panel?.rate, panel?.unmarked, panel?.locked, text(find('#cal_month_panel h6'))]).toEqual([
			92,
			1,
			'cal_locked_note',
			'cal_this_month',
		]);
		expect([c.dayName('2026-10-05'), c.seasonShort('Wedding season 2026–27')]).toEqual([
			'Mon, 5 Oct 2026',
			'Wedding season',
		]);
	});

	it('shows no sales without Insights, and no panel or busy mark for a custom range', async () => {
		const { c, find, insights, go } = await calendar({ permissions: ['attendance.export'] });
		expect([c.salesShown(), find('.cal-sales'), find('.ri-bar-chart-fill'), insights.read]).toEqual([
			false,
			null,
			null,
			insights.read,
		]);
		expect(insights.read).not.toHaveBeenCalled();
		await go(() => c.setRange({ from: '2026-10-05', to: '2026-10-08' }));
		await go(() => c.setView('custom'));
		expect([c.label(), c.panel() === null, find('#cal_month_panel')]).toEqual(['5–8 Oct 2026', false, null]);
		expect(find('#cal_org_2026-10-11')?.className).toContain('cal-other');
		await go(() => c.move(1));
		expect(c.custom()).toEqual({ from: '2026-10-09', to: '2026-10-12' });
		await go(() => c.move(-1));
		expect(c.custom()).toEqual({ from: '2026-10-05', to: '2026-10-08' });
		await go(() => c.move(0));
		expect([c.custom(), c.anchor()]).toEqual([null, '2026-12-02']);
		expect(c.range()).toEqual({ from: '2026-12-01', to: '2026-12-31' });
	});

	it('moves by its view’s length, comes back to today, and tells the page the month', async () => {
		const { c, months, go } = await calendar();
		await go(() => c.move(1));
		expect([c.anchor(), months.at(-1)]).toEqual(['2026-11-01', '2026-11']);
		await go(() => c.setView('day'));
		await go(() => c.move(1));
		expect(c.anchor()).toBe('2026-11-02');
		await go(() => c.setView('week'));
		await go(() => c.move(-1));
		expect([c.anchor(), c.range()]).toEqual(['2026-10-26', { from: '2026-10-26', to: '2026-11-01' }]);
		await go(() => c.setView('quarter'));
		await go(() => c.move(1));
		expect([c.anchor(), c.label()]).toEqual(['2027-01-01', 'Jan – Mar 2027']);
		await go(() => c.setView('year'));
		await go(() => c.move(-1));
		expect([c.anchor(), c.label(), c.season()]).toEqual(['2026-01-01', 'Apr 2025 – Mar 2026', '']);
		await go(() => c.move(0));
		expect(c.anchor()).toBe('2026-12-02');
		await go(() => c.openMonth('2026-10-18'));
		expect([c.view(), c.anchor(), months.at(-1)]).toEqual(['month', '2026-10-18', '2026-10']);
	});

	it('follows the page’s month, opening this month at today', async () => {
		const { c, fixture } = await calendar({ month: 'nonsense' });
		expect(c.anchor()).toBe('2026-12-02');
		fixture.componentRef.setInput('month', '2026-11');
		fixture.detectChanges();
		expect(c.anchor()).toBe('2026-11-01');
		fixture.componentRef.setInput('month', '2026-12');
		fixture.detectChanges();
		expect(c.anchor()).toBe('2026-12-02');
		c.anchor.set('2026-12-09');
		fixture.componentRef.setInput('month', '2026-12');
		fixture.detectChanges();
		expect(c.anchor()).toBe('2026-12-09');
	});

	it('picks stores and a team, finds a person (their own calendar), and a season (every one, or one)', async () => {
		const { c, gateway, go } = await calendar();
		const router = TestBed.inject(Router);
		const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
		expect(c.people()).toEqual([
			{ id: 'rina', name: 'Rina Das', sub: 'Gariahat store · ST-002' },
			{ id: 'pradip', name: 'Pradip Roy', sub: '' },
		]);
		await go(() => c.picked.set(['g']));
		await go(() => c.team.set('Sales'));
		expect(gateway.overview).toHaveBeenLastCalledWith({
			from: '2026-09-28',
			to: '2026-11-01',
			locationIds: ['g'],
			department: 'Sales',
		});
		c.openPerson('');
		c.openPerson('rina');
		expect(navigate).toHaveBeenCalledTimes(1);
		expect(navigate).toHaveBeenCalledWith(['/payroll/employees', 'rina', 'calendar']);
		await go(() => c.seasonPick.set(''));
		expect(c.bands().map((b) => b.id)).toEqual(['puja', 'wed', 'old']);
		await go(() => c.seasonPick.set('wed'));
		expect(c.bands().map((b) => b.id)).toEqual(['wed']);
		await go(() => c.seasonPick.set(null));
		await go(() => c.move(1));
		await go(() => c.move(1));
		expect(c.season()).toBe('wed');
		for (let i = 0; i < 4; i++) await go(() => c.move(1));
		expect(c.season()).toBe('');
	});

	it('names the seasons in the page’s language, else in English', async () => {
		const { c, fixture } = await calendar();
		const { TranslocoService } = await import('@jsverse/transloco');
		TestBed.inject(TranslocoService).setActiveLang('bn');
		fixture.detectChanges();
		expect(c.seasons().map((s) => s.name)).toEqual(['পুজো 2026', 'Wedding season 2026–27', '']);
	});

	it('turns kinds off with the legend', async () => {
		const { c, find, go } = await calendar();
		expect(c.legend().flatMap((r) => r.items.map((i) => ('kind' in i ? i.kind : `[${i.label}]`)))).toEqual([
			'present',
			'extra',
			'[cal_group_not_worked]',
			'absent',
			'unmarked',
			'leave:CL',
			'off',
			'holiday',
			'closed',
			'today',
			'upcoming',
			'locked',
		]);
		await go(() => c.hidden.set(['present', 'holiday', 'absent']));
		expect([
			find('#cal_org_2026-10-05 small')?.className,
			find('#cal_org_2026-10-02')?.className,
			find('#cal_org_2026-10-05 .badge')?.className,
		]).toEqual(['d-block cal-dim', expect.stringContaining('cal-dim'), expect.stringContaining('cal-dim')]);
	});

	it('opens a month’s day as its panel: each store, not marked first; its buttons ask the page', async () => {
		const { c, find, go, acts, offcanvas, panels } = await calendar({ month: '2026-12' });
		await go(() => find('#cal_org_2026-12-02')?.click());
		expect(offcanvas.open).toHaveBeenCalledWith(expect.anything(), {
			position: 'end',
			panelClass: 'cal-roster',
			ariaLabelledBy: 'cal_roster_title',
		});
		expect(c.rosterDay()).toBe('2026-12-02');
		const roster = c.roster();
		expect([
			roster?.title,
			roster?.chips.map((p) => p.text),
			roster?.stores.map((s) => [s.name, s.unmarked, s.marked, s.off]),
		]).toEqual(['Wed, 2 Dec 2026', ['cal_in_of'], [['Gariahat store', 1, null, false]]]);
		expect(roster?.stores[0]?.rows.map((r) => r.name)).toEqual(['Moumita Ghosh', 'Rina Das', 'Tapas Pal']);
		panels[0]?.dismiss();
		await go(() => undefined);
		expect(c.rosterDay()).toBe('');
		await go(() => c.openDay('2026-12-02'));
		await go(() => undefined);
		(inPanel('#cal_roster_mark_moumita') as HTMLElement).click();
		(inPanel('#cal_roster_leave_moumita') as HTMLElement).click();
		(inPanel('#cal_roster_change_rina') as HTMLElement).click();
		expect(acts).toEqual([
			{ kind: 'mark', locationId: 'g', day: '2026-12-02', employeeId: 'moumita' },
			{ kind: 'leave', locationId: 'g', day: '2026-12-02', employeeId: 'moumita' },
			{ kind: 'change', locationId: 'g', day: '2026-12-02', employeeId: 'rina' },
		]);
		expect(offcanvas.dismiss).toHaveBeenCalledTimes(3);
		c.ask('everyone', 'g', '2026-12-01');
		expect(acts.at(-1)).toEqual({ kind: 'everyone', locationId: 'g', day: '2026-12-01' });
	});

	it('offers a store’s day actions in the panel: everyone present, closed, an extra day, a mark taken off', async () => {
		const { c, go } = await calendar();
		await go(() => c.openDay('2026-10-04'));
		expect(c.roster()?.stores[0]).toMatchObject({ off: true, marked: null });
		const none = await calendar({ month: '2026-12' });
		// Both of Gariahat's people unmarked on 1 Dec (Tapas joined the day after: not listed).
		await none.go(() => none.c.openDay('2026-12-01'));
		expect([none.c.roster()?.stores[0]?.unmarked, none.c.roster()?.stores[0]?.rows.length]).toEqual([2, 2]);
		expect(inPanel('#cal_roster_everyone_g')).not.toBeNull();
		(inPanel('#cal_roster_closed_g') as HTMLElement).click();
		(inPanel('#cal_roster_everyone_g') as HTMLElement).click();
		expect(none.acts.map((a) => (a as { kind: string }).kind)).toEqual(['closed', 'everyone']);
	});

	it('shows marked days’ actions to someone who may edit, none to the read-only', async () => {
		const { c, go } = await calendar();
		c.picked.set(['g']);
		await go(() => c.openDay('2026-10-18'));
		expect(c.roster()?.stores[0]?.marked).toBe('extra');
		expect(inPanel('#cal_roster_unmark_g')).not.toBeNull();
		await go(() => c.openDay('2026-10-04'));
		expect(inPanel('#cal_roster_extra_g')).not.toBeNull();
		const closed = await calendar();
		closed.c.picked.set(['s']);
		await closed.go(() => closed.c.openDay('2026-10-31'));
		expect(closed.c.roster()?.stores).toEqual([]);
		const reader = await calendar({ mayAsk: false, mayEdit: false, month: '2026-12' });
		await reader.go(() => reader.c.openDay('2026-12-02'));
		expect([
			inPanel('#cal_roster_mark_moumita'),
			inPanel('#cal_roster_everyone_g'),
			inPanel('.ri-pencil-line'),
		]).toEqual([null, null, null]);
	});

	it('draws the week as a roster, the person column fixed, a day opened by a click; the store’s line under it', async () => {
		const { c, find, all, go, acts } = await calendar({ month: '2026-12' });
		await go(() => c.setView('week'));
		expect(c.range()).toEqual({ from: '2026-11-30', to: '2026-12-06' });
		expect(all('#cal_week thead th').map((th) => text(th))).toEqual([
			'cal_person_col',
			'payroll_weekday_1 30 Nov',
			'payroll_weekday_2 1',
			'payroll_weekday_3 2',
			'payroll_weekday_4 3',
			'payroll_weekday_5 4',
			'payroll_weekday_6 5',
			'payroll_weekday_0 6',
		]);
		expect(all('#cal_week tbody tr td:first-child b').map((b) => text(b))).toEqual([
			'Rina Das',
			'Moumita Ghosh',
			'Tapas Pal',
		]);
		expect(text(find('#cal_week_rina_2026-12-02'))).toBe('cal_late_n 10:52 –');
		expect(find('#cal_week_rina_2026-11-30 .cal-lock')).not.toBeNull();
		expect(all('#cal_week tbody tr:last-child td').map((td) => text(td))).toEqual([
			'Gariahat store',
			'cal_in_of',
			'cal_in_of',
			'cal_in_so_far',
			'cal_on_roster',
			'cal_on_roster',
			'cal_on_roster',
			'—',
		]);
		find('#cal_week_moumita_2026-12-01')?.click();
		find('#cal_week_tapas_2026-11-30')?.click();
		expect(acts).toEqual([{ kind: 'change', locationId: 'g', day: '2026-12-01', employeeId: 'moumita' }]);
		// Tapas joined on 1 Dec: November's month does not list him, so his 30 Nov is empty.
		expect(find('#cal_week tbody tr:nth-child(3) td:nth-child(2)')?.textContent?.trim()).toBe('');
		await go(() => c.team.set('Warehouse'));
		expect(all('#cal_week tbody tr td:first-child b').map((b) => text(b))).toEqual(['Tapas Pal']);
		// One month's week: no month names in the head.
		await go(() => c.move(1));
		expect(c.weekHead('2026-12-07')).toBe('payroll_weekday_1 7');
	});

	it('picks days dragged along a person’s row for Apply leave (L A, P14b); a click alone still opens the day', async () => {
		const { c, find, go, acts } = await calendar({ month: '2026-12' });
		await go(() => c.setView('week'));
		const press = (id: string) =>
			find(id)?.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, cancelable: true }));
		const over = (id: string) => find(id)?.dispatchEvent(new PointerEvent('pointerenter'));
		const letGo = () => document.dispatchEvent(new PointerEvent('pointerup'));
		// A press and let-go on one day picks nothing (the click opens the day).
		press('#cal_week_moumita_2026-12-03');
		letGo();
		expect(c.rosterPick()).toBeNull();
		// Another row passed over is not this person's.
		press('#cal_week_moumita_2026-12-04');
		over('#cal_week_rina_2026-12-02');
		over('#cal_week_moumita_2026-12-02');
		letGo();
		await go(() => undefined);
		expect(c.rosterPick()).toEqual({
			employeeId: 'moumita',
			name: 'Moumita Ghosh',
			locationId: 'g',
			days: ['2026-12-02', '2026-12-03', '2026-12-04'],
		});
		expect(find('#cal_week_moumita_2026-12-03')?.className).toContain('cal-pick');
		expect([c.isRosterPicked('rina', '2026-12-03'), text(find('#cal_week_picked'))]).toEqual([
			false,
			'lv_person_picked',
		]);
		find('#cal_week_apply')?.click();
		expect(acts.at(-1)).toEqual({
			kind: 'leave',
			locationId: 'g',
			day: '2026-12-02',
			employeeId: 'moumita',
			days: ['2026-12-02', '2026-12-03', '2026-12-04'],
			from: 'roster',
		});
		// One day dragged onto the next, forwards.
		press('#cal_week_rina_2026-12-03');
		over('#cal_week_rina_2026-12-04');
		letGo();
		await go(() => undefined);
		expect(c.rosterPick()?.days).toEqual(['2026-12-03', '2026-12-04']);
		c.rosterPick.set({ ...(c.rosterPick() as RosterPick), days: ['2026-12-04'] });
		await go(() => undefined);
		expect(text(find('#cal_week_picked'))).toBe('lv_person_picked_one');
		// Nothing picked, nothing asked; the read-only can't drag.
		c.rosterPick.set(null);
		const before = acts.length;
		c.applyPicked();
		expect(acts.length).toBe(before);
		const reader = await calendar({ month: '2026-12', mayAsk: false });
		await reader.go(() => reader.c.setView('week'));
		reader.c.startPick('g', 'rina', 'Rina Das', '2026-12-03', new PointerEvent('pointerdown'));
		reader.c.overPick('rina', '2026-12-04');
		reader.c.endPick();
		expect(reader.c.rosterPick()).toBeNull();
	});

	it('a day too old for its reader opens and drags nothing, and says from which day on they may change days', async () => {
		const { c, find, all, go, acts } = await calendar({ month: '2026-12', changeFrom: '2026-12-02' });
		await go(() => c.setView('week'));
		const old = find('#cal_week_moumita_2026-12-01');
		old?.click();
		expect([acts, old?.title, old?.className.includes('cal-click')]).toEqual([[], 'cal_change_from', false]);
		expect(find('#cal_week_moumita_2026-12-02')?.title).toBe('');
		const press = (id: string) =>
			find(id)?.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, cancelable: true }));
		const over = (id: string) => find(id)?.dispatchEvent(new PointerEvent('pointerenter'));
		const letGo = () => document.dispatchEvent(new PointerEvent('pointerup'));
		press('#cal_week_moumita_2026-12-01');
		over('#cal_week_moumita_2026-12-03');
		letGo();
		expect(c.rosterPick()).toBeNull();
		// Dragged back over old days: only the days still open are picked.
		press('#cal_week_moumita_2026-12-03');
		over('#cal_week_moumita_2026-12-01');
		letGo();
		expect(c.rosterPick()?.days).toEqual(['2026-12-02', '2026-12-03']);

		await go(() => c.setView('day'));
		expect(find('#cal_day_mark_moumita')).not.toBeNull();
		await go(() => c.move(-1));
		expect([c.anchor(), find('#cal_day button')]).toEqual(['2026-12-01', null]);
		// The line under the table; the ones above it are each row's shift.
		expect(all('small.text-muted.d-block').at(-1)?.textContent).toContain('cal_change_from');

		// The panel: closing the location is not limited, marking its people is.
		await go(() => c.openDay('2026-12-01'));
		expect([
			text(inPanel('#cal_roster_too_old')),
			inPanel('#cal_roster_mark_moumita'),
			inPanel('#cal_roster_everyone_g'),
			inPanel('#cal_roster_closed_g')?.tagName,
		]).toEqual(['cal_change_from', null, null, 'BUTTON']);
		await go(() => c.openDay('2026-12-02'));
		expect([inPanel('#cal_roster_too_old'), inPanel('#cal_roster_mark_moumita')?.tagName]).toEqual([
			null,
			'BUTTON',
		]);
		// Who changes nothing is told nothing about it.
		const reader = await calendar({ month: '2026-12', mayAsk: false, changeFrom: '2026-12-02' });
		expect(reader.c.tooOldNote('2026-12-01')).toBeNull();
	});

	it('draws the day as a timeline: not marked first, the red line now, a row’s buttons asking the page', async () => {
		const { c, find, all, go, acts } = await calendar({ month: '2026-12' });
		await go(() => c.setView('day'));
		expect([c.label(), c.nowClock(), c.hours(), c.hourMarks().length]).toEqual([
			'Wed, 2 Dec 2026',
			'11:05',
			{ from: 9, to: 21 },
			13,
		]);
		expect(c.dayRows().map((r) => [r.name, r.order])).toEqual([
			['Moumita Ghosh', 0],
			['Rina Das', 1],
			['Tapas Pal', 3],
		]);
		expect(c.dayChipList().map((p) => p.text)).toEqual(['cal_in_of', 'cal_n_not_marked', 'CL 1']);
		expect(c.nowAt()).toBeCloseTo((125 / 720) * 100);
		expect(text(find('#cal_day thead th:nth-child(3)'))).toBe('cal_today_col');
		expect(all('.cal-tl-now').length).toBe(3);
		find('#cal_day_mark_moumita')?.click();
		find('#cal_day_leave_moumita')?.click();
		find('#cal_day_change_rina')?.click();
		expect(acts.map((a) => (a as { kind: string }).kind)).toEqual(['mark', 'leave', 'change']);
		expect(c.legend()[0]?.items.map((i) => ('kind' in i ? i.kind : ''))).toEqual(['late', 'unmarked', 'leave:CL']);
		await go(() => c.move(-1));
		expect([text(find('#cal_day thead th:nth-child(3)')), find('.cal-tl-now')]).toEqual(['cal_the_day', null]);
		await go(() => c.picked.set(['s']));
		// Under the table, which scrolls sideways on a phone.
		expect(find('#cal_day tbody tr')).toBeNull();
		expect(text(find('.table-responsive:has(#cal_day) + p'))).toBe('payroll_no_employees');
		const reader = await calendar({ month: '2026-12', mayAsk: false });
		await reader.go(() => reader.c.setView('day'));
		expect(reader.find('#cal_day button')).toBeNull();
	});

	it('draws the quarter as three months of dots with their lines, a dot opening its day’s month', async () => {
		const { c, find, all, go } = await calendar();
		await go(() => c.setView('quarter'));
		expect([c.label(), c.quarter().map((m) => m.name)]).toEqual([
			'Oct – Dec 2026',
			['October 2026', 'November 2026', 'December 2026'],
		]);
		expect(c.quarter().map((m) => m.foot?.badge.text)).toEqual(['cal_run_paid', 'cal_run_posted', 'cal_run_none']);
		// Each month names its own season, whichever is picked (P05: Puja picked, November and December weddings).
		expect(c.quarter().map((m) => m.season?.id)).toEqual(['puja', 'wed', 'wed']);
		expect(all('.cal-mini').length).toBe(3);
		expect(c.rateLegend().map((r) => r.label)).toEqual(['cal_group_came_in', 'cal_group_days']);
		(all('.cal-dot').find((d) => d.textContent?.trim() === '5') as HTMLElement).click();
		await go(() => undefined);
		expect([c.view(), c.anchor()]).toEqual(['month', '2026-10-05']);
		expect(find('.cal-mini')).toBeNull();
	});

	it('draws the year as twelve small months by attendance rate or leave load, a month opening it', async () => {
		const { c, find, all, go } = await calendar();
		await go(() => c.setView('year'));
		expect([
			c.label(),
			c
				.year()
				.map((m) => m.name)
				.slice(0, 2),
			c.year()[5]?.name,
		]).toEqual(['Apr 2026 – Mar 2027', ['Apr 2026', 'May 2026'], 'Sep 2026']);
		expect(all('.cal-mini-sm').length).toBe(12);
		find('#cal_by_load')?.click();
		await go(() => undefined);
		expect([c.colourBy(), c.rateLegend()[0]?.label]).toEqual(['leave', 'cal_group_on_leave']);
		find('#cal_by_rate')?.click();
		expect(c.colourBy()).toBe('rate');
		// A small month's dots open nothing on their own; the month does (a dot's click is the month's).
		find('#cal_year_2026-10')?.click();
		await go(() => undefined);
		expect([c.view(), c.anchor()]).toEqual(['month', '2026-10-01']);
		await go(() => c.setView('year'));
		(find('#cal_year_2026-11') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(c.anchor()).toBe('2026-11-01');
	});

	it('reads September (locked, never run), a half day in the legend, stores it does not know, days it has not read', async () => {
		const { c, go } = await calendar({ month: '2026-12' });
		await go(() => c.anchor.set('2026-09-10'));
		expect(c.panel()?.locked).toBe('cal_locked_note');
		await go(() => c.setView('day'));
		await go(() => c.anchor.set('2026-11-30'));
		expect(c.dayRows().map((r) => r.ks)).toEqual(['present', 'half']);
		expect(c.legend()[0]?.items.map((i) => ('kind' in i ? i.kind : ''))).toEqual(['present']);
		await go(() => c.picked.set(['zz']));
		expect(c.weekRows()).toEqual([]);
		await go(() => c.openDay('2025-01-01'));
		expect([c.roster()?.chips.map((p) => p.text), c.roster()?.stores]).toEqual([['cal_in_of'], []]);
		await go(() => c.picked.set([]));
		await go(() => c.openMonth('2026-10-06'));
		await go(() => c.openDay('2026-10-06'));
		expect(c.roster()?.chips.map((p) => p.text)).toEqual(['cal_in_of', 'cal_n_not_marked']);
	});

	it('reads the clock each minute, and stops when it goes', async () => {
		const { c, fixture } = await calendar();
		vi.advanceTimersByTime(60_000);
		expect(c.nowClock()).toBe('11:06');
		fixture.destroy();
	});

	it('opens a month’s day from the keyboard, and opens nothing before its panel is there', async () => {
		const { c, find, offcanvas } = await calendar();
		find('#cal_org_2026-10-05')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(offcanvas.open).toHaveBeenCalledTimes(1);
		expect(c.rosterDay()).toBe('2026-10-05');
		const bare = await calendar({ bare: true });
		bare.c.openDay('2026-10-05');
		expect([bare.c.rosterDay(), bare.offcanvas.open.mock.calls.length]).toEqual(['2026-10-05', 0]);
		expect(addDays('2026-10-05', 1)).toBe('2026-10-06');
	});
});
