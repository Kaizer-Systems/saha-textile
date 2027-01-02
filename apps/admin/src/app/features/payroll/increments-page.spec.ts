import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { dayLimits, pickDay } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';
import { choose, isList, optionsOf } from '@shared/ui/select/select.testing';

import { ExtraDayArrearsPopup } from './extra-day-arrears-popup';
import { IncrementsPage, STARTING_BANDS, nextCycleStart } from './increments-page';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';
import { RevisePayPopup } from './revise-pay-popup';

import type {
	EmployeeView,
	IncrementRowPreview,
	IncrementRowsInputValue,
	WageNoticePerson,
	WageNoticeView,
} from '@saha-textile/contracts';

/**
 * Payroll › Increments (brief 26 SR3): a cycle for many people at once: who, the plan (by rating, the same %, the
 * same amount; saved by name), each row worked out with its checks, the year's cost, and Accept for the rows chosen.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const person = (id: string, name: string, over: Record<string, unknown> = {}) =>
	({
		id,
		name,
		locationId: 'l1',
		department: '',
		joinedOn: '2024-05-01',
		leftOn: null,
		...over,
	}) as unknown as EmployeeView;
const STAFF = [
	person('e1', 'Asha Das', { department: 'Sales' }),
	person('e2', 'Rafiq Ali', { locationId: 'l2', department: 'Stores', joinedOn: '2025-11-01' }),
	person('e3', 'Mitali Sen', { joinedOn: '2023-01-01' }),
	person('e4', 'Gone Ghosh', { department: 'Accounts', leftOn: '2026-06-30' }),
];
/** No row here is dated back to a month already paid: no arrears and no extra days (extra-day arrears brief). */
const NONE = { arrearsINR: 0, extraDays: [], extraINR: 0, paidIn: '' };
const ROWS: Record<string, Omit<IncrementRowPreview, 'employeeId'>> = {
	e1: { ctcYearNowINR: 300_000, ctcYearNewINR: 324_000, changeMonthINR: 2_000, changePct: 8, checks: [], ...NONE },
	e2: {
		ctcYearNowINR: 150_000,
		ctcYearNewINR: 154_500,
		changeMonthINR: 375,
		changePct: 3,
		checks: [{ code: 'below_minimum_wage', blocking: true, inr: 450 }],
		...NONE,
	},
	e3: {
		ctcYearNowINR: 240_000,
		ctcYearNewINR: 252_000,
		changeMonthINR: 1_000,
		changePct: 5,
		checks: [{ code: 'wages_under_half', blocking: false, inr: 0 }],
		...NONE,
	},
};
const rowsFor = (input: IncrementRowsInputValue): IncrementRowPreview[] =>
	input.rows.flatMap((r) => (ROWS[r.employeeId] ? [{ employeeId: r.employeeId, ...ROWS[r.employeeId] }] : []));
const PLAN = {
	id: 'p1',
	name: 'FY27 shop',
	kind: 'percent' as const,
	bands: [{ rating: 'X', pct: 9 }],
	pct: 6,
	amountMonthINR: 1_500,
	updatedAt: '2026-11-20T06:00:00.000Z',
};

interface Options {
	permissions?: string[];
	waiting?: boolean;
	gateway?: Record<string, unknown>;
	/** Opened from this minimum-wage notice, with the words the admin ships for it. */
	notice?: string;
	today?: string;
}

async function increments(options: Options = {}) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const popups: { content: unknown; options: unknown; start: ReturnType<typeof vi.fn> }[] = [];
	const gateway = {
		employees: vi.fn(() => of(STAFF)),
		incrementPlans: vi.fn(() => of([PLAN])),
		incrementsPreview: vi.fn((input: IncrementRowsInputValue) => of(rowsFor(input))),
		saveIncrementPlan: vi.fn(() => of(PLAN)),
		acceptIncrements: vi.fn((input: IncrementRowsInputValue) =>
			of(input.rows.map((r) => ({ employeeId: r.employeeId, ok: true, problem: null }))),
		),
		...options.gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			IncrementsPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: options.notice
						? { ...PAYROLL_REFUSALS, ...shippedWords('en', /^(inc_|wn_starts)/) }
						: PAYROLL_REFUSALS,
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{
				provide: ActivatedRoute,
				useValue: {
					snapshot: { queryParamMap: convertToParamMap(options.notice ? { notice: options.notice } : {}) },
				},
			},
			dayLimits(options.today ?? '2026-11-26', { last: { on: '2027-11-26', why: 'beyond_horizon' } }).provider,
			{ provide: PayrollGateway, useValue: gateway },
			{
				provide: LocationsGateway,
				useValue: {
					list: vi.fn(() =>
						of([
							{ id: 'l1', name: 'Barasat', active: true },
							{ id: 'l2', name: 'Sodepur', active: true },
						]),
					),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['payroll.index', 'payroll.edit']) },
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: unknown, opened: unknown) => {
						const start = vi.fn();
						popups.push({ content, options: opened, start });
						return { componentInstance: { start } };
					}),
				},
			},
		],
	});
	TestBed.overrideComponent(IncrementsPage, {
		remove: { imports: [ExportMenu] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(IncrementsPage);
	fixture.detectChanges();
	// A preview that never answers keeps the page from going stable: wait a few turns instead.
	const wait = options.waiting
		? async () => {
				for (let i = 0; i < 4; i++) {
					await new Promise((resolve) => setTimeout(resolve, 0));
					fixture.detectChanges();
				}
			}
		: () => settle(fixture);
	await wait();
	const find = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	const enter = async (box: Element | null, value: string) => {
		if (isList(box)) choose(box, value);
		else {
			(box as HTMLInputElement).value = value;
			box?.dispatchEvent(new Event(box instanceof HTMLSelectElement ? 'change' : 'input'));
		}
		await wait();
	};
	const start = async (box: string, day: string) => {
		pickDay(find(box), day);
		await wait();
	};
	const lastInput = () => (gateway.incrementsPreview.mock.lastCall as unknown as [IncrementRowsInputValue])[0];
	return {
		fixture,
		page: fixture.componentInstance,
		gateway,
		notifier,
		popups,
		find,
		enter,
		start,
		lastInput,
		settle: wait,
	};
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
const values = (list: Element | null) =>
	(isList(list) ? optionsOf(list) : [...((list as HTMLSelectElement | null)?.options ?? [])]).map((o) => o.value);

describe('the start of the next cycle', () => {
	it('is 1 April of the coming financial year', () => {
		// On 1 April itself the next cycle is a year on.
		expect(['2026-11-26', '2027-03-31', '2027-04-01'].map(nextCycleStart)).toEqual([
			'2027-04-01',
			'2027-04-01',
			'2028-04-01',
		]);
		expect(STARTING_BANDS.map((b) => `${b.rating} ${b.pct}`)).toEqual(['A+ 12', 'A 8', 'B 3', 'C 0']);
	});
});

describe('Payroll › Increments (SR3)', () => {
	beforeEach(() => {
		// The computer's clock is years ahead: every day comes from the API's.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2031-05-20T06:00:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('takes everyone still employed from next April, rated A by default, and works each row out', async () => {
		const { page, find, lastInput } = await increments();
		expect([page.from(), page.people().map((e) => e.id)]).toEqual(['2027-04-01', ['e1', 'e2', 'e3']]);
		expect(text(find('small.text-muted'))).toBe('inc_sub');
		// The heading names the cycle's day in words, never as 2027-04-01.
		expect(page.fromWords()).toBe('1 Apr 2027');
		expect(lastInput()).toEqual({
			from: '2027-04-01',
			reason: 'Increment cycle',
			rows: ['e1', 'e2', 'e3'].map((employeeId) => ({
				employeeId,
				way: { kind: 'percent', pct: 8 },
				rating: 'A',
			})),
		});
		const rows = [...(find('tbody')?.querySelectorAll('tr') ?? [])] as HTMLElement[];
		expect(rows.map((tr) => [...tr.querySelectorAll('td')].slice(1, 8).map((td) => text(td)))).toEqual([
			['Asha Das', 'A+ABC', '3,00,000', '', '3,24,000', '2,000', '✓'],
			['Rafiq Ali', 'A+ABC', '1,50,000', '', '1,54,500', '375', 'rev_check_below_minimum_wage'],
			['Mitali Sen', 'A+ABC', '2,40,000', '', '2,52,000', '1,000', 'rev_check_wages_under_half'],
		]);
		expect(find<HTMLSelectElement>('#inc_rating_e1')?.value).toBe('A');
		expect(find<HTMLInputElement>('#inc_pct_e1')?.value).toBe('8');
		expect(rows[1]?.querySelector('.badge')?.classList.contains('bg-danger')).toBe(true);
		expect(rows[2]?.querySelector('.badge')?.classList.contains('bg-warning')).toBe(true);
	});

	it('narrows the cycle by store, department and joining date', async () => {
		const { page, find, enter, start } = await increments();
		expect(values(find('#inc_store'))).toEqual(['', 'l1', 'l2']);
		// Departments of current staff only: Accounts had only a leaver.
		expect(values(find('#inc_department'))).toEqual(['', 'Sales', 'Stores']);
		await enter(find('#inc_store'), 'l1');
		expect(page.people().map((e) => e.id)).toEqual(['e1', 'e3']);
		await enter(find('#inc_department'), 'Sales');
		expect(page.people().map((e) => e.id)).toEqual(['e1']);
		await enter(find('#inc_department'), '');
		await start('#inc_joined', '2024-01-01');
		expect(page.people().map((e) => e.id)).toEqual(['e3']);
		await enter(find('#inc_store'), 'l2');
		expect(page.people()).toEqual([]);
		expect(text(find('td[colspan="9"]'))).toBe('payroll_no_employees');
	});

	it('works nothing out with no one in the cycle or no whole day, and shows dots until a row is worked out', async () => {
		const { page, gateway, find, fixture } = await increments({
			waiting: true,
			gateway: { incrementsPreview: vi.fn(() => NEVER) },
		});
		expect([page.rowOf('e1'), page.blocked('e1'), page.selected('e1')]).toEqual([null, false, true]);
		expect(text(find('tbody tr td:nth-child(4)'))).toBe('…');
		expect(text(find('tbody tr td:nth-child(8)'))).toBe('');
		expect(text(find('#inc_year_cost'))).toBe('—');
		const calls = gateway.incrementsPreview.mock.calls.length;
		page.from.set('');
		fixture.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(gateway.incrementsPreview.mock.calls.length).toBe(calls);
		page.from.set('2027-04-01');
		page.store.set('l9');
		fixture.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(gateway.incrementsPreview.mock.calls.length).toBe(calls);
	});

	it('rates each person, a typed % over their band, and the rating cleared of it when changed', async () => {
		const { page, find, enter, lastInput } = await increments();
		const asha = STAFF[0] as EmployeeView;
		expect(values(find('#inc_rating_e1'))).toEqual(['A+', 'A', 'B', 'C']);
		await enter(find('#inc_rating_e1'), 'A+');
		expect([page.ratingOf(asha), page.pctOf(asha)]).toEqual(['A+', 12]);
		await enter(find('#inc_pct_e1'), '10');
		expect(lastInput().rows[0]).toEqual({ employeeId: 'e1', way: { kind: 'percent', pct: 10 }, rating: 'A+' });
		page.setPct('e3', 'lots');
		expect(page.typedPct()).toEqual({ e1: 10, e3: 0 });
		await enter(find('#inc_rating_e1'), 'B');
		expect([page.typedPct(), page.pctOf(asha)]).toEqual([{ e3: 0 }, 3]);
		// A rating no band has any more gives nothing.
		page.ratings.set({ e1: 'Z' });
		expect(page.pctOf(asha)).toBe(0);
	});

	it('edits the rating bands, and rates from what is left: the second band, else the first, else none', async () => {
		const { page, find, enter, settle, lastInput } = await increments();
		const mitali = STAFF[2] as EmployeeView;
		await enter(find('#inc_band_rating_0'), 'S');
		await enter(find('#inc_band_pct_0'), '15');
		find<HTMLButtonElement>('#inc_band_add')?.click();
		await settle();
		expect(page.bands()).toEqual([
			{ rating: 'S', pct: 15 },
			{ rating: 'A', pct: 8 },
			{ rating: 'B', pct: 3 },
			{ rating: 'C', pct: 0 },
			{ rating: 'R5', pct: 0 },
		]);
		expect(find('#inc_band_remove_0')?.title).toBe('remove');
		for (let i = 0; i < 3; i++) {
			find<HTMLButtonElement>('#inc_band_remove_1')?.click();
			await settle();
		}
		expect([page.bands().map((b) => b.rating), page.ratingOf(mitali)]).toEqual([['S', 'R5'], 'R5']);
		find<HTMLButtonElement>('#inc_band_remove_1')?.click();
		await settle();
		expect([page.ratingOf(mitali), page.pctOf(mitali)]).toEqual(['S', 15]);
		find<HTMLButtonElement>('#inc_band_remove_0')?.click();
		await settle();
		expect([page.ratingOf(mitali), page.pctOf(mitali)]).toEqual(['', 0]);
		expect(lastInput().rows[0]?.rating).toBeNull();
	});

	it('gives everyone the same % or the same amount, a % typed for one person going by % instead', async () => {
		const { page, find, enter, lastInput } = await increments();
		await enter(find('#inc_kind'), 'percent');
		expect([find('#inc_band_add'), find('#inc_amount'), find('#inc_rating_e1')]).toEqual([null, null, null]);
		expect(text(find('tbody tr td:nth-child(3)'))).toBe('—');
		await enter(find('#inc_pct'), '6');
		expect(lastInput().rows.map((r) => r.way)).toEqual([
			{ kind: 'percent', pct: 6 },
			{ kind: 'percent', pct: 6 },
			{ kind: 'percent', pct: 6 },
		]);
		await enter(find('#inc_kind'), 'amount');
		expect(find('#inc_pct')).toBeNull();
		await enter(find('#inc_amount'), '1500');
		expect(lastInput().rows[0]?.way).toEqual({ kind: 'amount', monthINR: 1_500 });
		// The % box shows what the amount comes to.
		expect(find<HTMLInputElement>('#inc_pct_e1')?.value).toBe('8');
		await enter(find('#inc_pct_e1'), '9');
		expect(lastInput().rows.map((r) => r.way)).toEqual([
			{ kind: 'percent', pct: 9 },
			{ kind: 'amount', monthINR: 1_500 },
			{ kind: 'amount', monthINR: 1_500 },
		]);
		expect(page.pctOf(STAFF[1] as EmployeeView)).toBe(6);
	});

	it('shows a nought for a row’s % on an amount until it is worked out', async () => {
		const { find, enter } = await increments({ waiting: true, gateway: { incrementsPreview: vi.fn(() => NEVER) } });
		await enter(find('#inc_kind'), 'amount');
		expect(find<HTMLInputElement>('#inc_pct_e1')?.value).toBe('0');
	});

	it('leaves a row with a blocking check out, any other by hand, and counts the year’s cost of those chosen', async () => {
		const { page, find, settle } = await increments();
		const pick = (id: string) => find<HTMLInputElement>(`#inc_pick_${id}`) as HTMLInputElement;
		expect([pick('e1').checked, pick('e2').checked, pick('e2').disabled, pick('e3').checked]).toEqual([
			true,
			false,
			true,
			true,
		]);
		expect([page.chosen().map((e) => e.id), page.yearCost()]).toEqual([['e1', 'e3'], 36_000]);
		expect(text(find('#inc_year_cost'))).toBe('36,000');
		// In one cell with its words, so a card never shows the year's figure as the change a month.
		expect(text(find('#inc_year_cost')?.closest('td') as HTMLElement)).toContain('inc_year_cost');
		pick('e1').click();
		await settle();
		expect([page.chosen().map((e) => e.id), page.yearCost(), pick('e1').checked]).toEqual([['e3'], 12_000, false]);
		expect(text(find('#inc_accept'))).toBe('inc_accept');
		pick('e1').click();
		await settle();
		expect(page.selected('e1')).toBe(true);
	});

	it('reuses a saved plan, and saves the plan on screen by name', async () => {
		const { page, gateway, notifier, find, enter } = await increments();
		expect(values(find('#inc_plan_pick'))).toEqual(['', 'p1']);
		await enter(find('#inc_plan_pick'), 'p1');
		expect([page.planName(), page.kind(), page.bands(), page.pct(), page.amountMonth()]).toEqual([
			'FY27 shop',
			'percent',
			[{ rating: 'X', pct: 9 }],
			6,
			1_500,
		]);
		expect(page.bands()[0]).not.toBe(PLAN.bands[0]);
		page.usePlan('gone');
		expect(page.planName()).toBe('FY27 shop');
		const save = find<HTMLButtonElement>('#inc_plan_save') as HTMLButtonElement;
		await enter(find('#inc_plan_name'), ' F ');
		expect(save.disabled).toBe(true);
		await enter(find('#inc_plan_name'), '  FY28 shop  ');
		expect(save.disabled).toBe(false);
		save.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(gateway.saveIncrementPlan).toHaveBeenCalledWith({
			name: 'FY28 shop',
			kind: 'percent',
			bands: [{ rating: 'X', pct: 9 }],
			pct: 6,
			amountMonthINR: 1_500,
			expectedUpdatedAt: null,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('inc_plan_saved');
		gateway.saveIncrementPlan.mockReturnValueOnce(
			throwError(() => ({ error: { message: 'increment_rating_twice' } })),
		);
		await page.savePlan();
		expect(notifier.showError).toHaveBeenCalledWith('Each rating can have one band.');
	});

	it('names the copy of the plan it replaces: the one picked or saved here, else the one the page lists', async () => {
		const { page, gateway, notifier, find, enter } = await increments();
		const copies = () =>
			(gateway.saveIncrementPlan.mock.calls as unknown as [{ expectedUpdatedAt: string | null }][]).map(
				([write]) => write.expectedUpdatedAt,
			);
		// A name typed that a saved plan has already, whatever its case.
		await enter(find('#inc_plan_name'), 'fy27 SHOP');
		await page.savePlan();
		await enter(find('#inc_plan_pick'), 'p1');
		const own = { ...PLAN, pct: 7, updatedAt: '2026-11-21T06:00:00.000Z' };
		const theirs = { ...PLAN, pct: 9, updatedAt: '2026-11-22T06:00:00.000Z' };
		gateway.saveIncrementPlan.mockReturnValueOnce(of(own));
		// Somebody else's save is in the list that is read after this one.
		gateway.incrementPlans.mockReturnValue(of([theirs]));
		await page.savePlan();
		page.setPlanPct(8);
		const older = { code: 'stale_revision', message: 'Someone else saved this first', path: ['expectedUpdatedAt'] };
		gateway.saveIncrementPlan.mockReturnValueOnce(throwError(() => ({ error: { error: { issues: [older] } } })));
		await page.savePlan();
		expect(copies()).toEqual([PLAN.updatedAt, PLAN.updatedAt, own.updatedAt]);
		expect(notifier.showError).toHaveBeenCalledWith('ship_err_stale_revision');
		expect([page.planName(), page.pct()]).toEqual(['FY27 shop', 8]);
	});

	it('opens a person’s own Revise pay from their row', async () => {
		const { find, popups } = await increments();
		const eye = find<HTMLButtonElement>('#inc_open_e3') as HTMLButtonElement;
		expect(eye.title).toBe('payroll_revise_pay');
		eye.click();
		expect(popups).toEqual([
			{ content: RevisePayPopup, options: { centered: true, size: 'xl' }, start: expect.any(Function) },
		]);
		expect(popups[0]?.start).toHaveBeenCalledWith(STAFF[2]);
	});

	it('accepts the rows chosen with the reason typed, counting those saved and naming each refused', async () => {
		const { page, gateway, notifier, find, enter } = await increments({
			gateway: {
				acceptIncrements: vi.fn(() =>
					of([
						{ employeeId: 'e1', ok: true, problem: null },
						{ employeeId: 'e3', ok: false, problem: 'revision_not_after_last' },
						{ employeeId: 'e9', ok: false, problem: null },
					]),
				),
			},
		});
		const accept = find<HTMLButtonElement>('#inc_accept') as HTMLButtonElement;
		expect(accept.disabled).toBe(true);
		await enter(find('#inc_why'), '  FY27 cycle  ');
		expect(accept.disabled).toBe(false);
		accept.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(gateway.acceptIncrements).toHaveBeenCalledWith({
			from: '2027-04-01',
			reason: 'FY27 cycle',
			rows: [
				{ employeeId: 'e1', way: { kind: 'percent', pct: 8 }, rating: 'A' },
				{ employeeId: 'e3', way: { kind: 'percent', pct: 8 }, rating: 'A' },
			],
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('inc_accepted');
		expect(notifier.showError.mock.calls).toEqual([
			['Mitali Sen: A revision must start after the last one.'],
			["e9: That didn't go through. Try again."],
		]);
		expect(page.busy()).toBe(false);
	});

	it('names a refusal of the whole cycle', async () => {
		const { page, notifier } = await increments({
			gateway: {
				acceptIncrements: vi.fn(() =>
					throwError(() => ({ error: { message: 'Too big: expected array to have <=200 items' } })),
				),
			},
		});
		page.reason.set('FY27 cycle');
		await page.accept();
		expect(notifier.showError).toHaveBeenCalledWith("That didn't go through. Try again.");
		expect(page.busy()).toBe(false);
	});

	it('names each person before the staff list is read by their id', async () => {
		const { page, find } = await increments({ waiting: true, gateway: { employees: vi.fn(() => NEVER) } });
		expect(text(find('#inc_year_cost'))).toBe('—');
		expect([page.name('e1'), page.people(), page.departments()]).toEqual(['e1', [], []]);
	});

	it('offers no Accept or plan saving to someone who may not edit', async () => {
		const { find } = await increments({ permissions: ['payroll.index'] });
		expect([find('#inc_accept'), find('#inc_plan_save')]).toEqual([null, null]);
	});

	it('writes the cycle for the Export menu: each row worked out and whether it is chosen', async () => {
		const { page } = await increments({ waiting: true, gateway: { incrementsPreview: vi.fn(() => NEVER) } });
		expect(page.exportSource()?.rows[0]).toEqual(['Asha Das', 'A', null, null, null, null, 'yes']);
		const read = await increments();
		read.page.toggle('e1');
		const source = read.page.exportSource();
		expect(source).toMatchObject({
			fileName: 'increments-2027-04-01',
			title: 'payroll_increments',
			area: 'accounts',
			filters: [{ label: 'rev_from', date: '2027-04-01' }],
			header: [
				'payroll_col_name',
				'inc_rating',
				'inc_ctc_now',
				'%',
				'inc_ctc_new',
				'inc_change_month',
				'inc_selected',
			],
		});
		expect(source?.rows).toEqual([
			['Asha Das', 'A', 300_000, 8, 324_000, 2_000, 'no'],
			['Rafiq Ali', 'A', 150_000, 3, 154_500, 375, 'no'],
			['Mitali Sen', 'A', 240_000, 5, 252_000, 1_000, 'yes'],
		]);
	});

	it('accepts only a breakup of what is typed now, dimming one still to come, kept from before, or from a day that can’t be', async () => {
		const waiting = await increments({ waiting: true, gateway: { incrementsPreview: vi.fn(() => NEVER) } });
		waiting.page.reason.set('FY27 cycle');
		await waiting.settle();
		const dimmed = (find: typeof waiting.find) => find('.table-responsive')?.classList.contains('opacity-50');
		expect([
			waiting.page.current(),
			dimmed(waiting.find),
			waiting.find<HTMLButtonElement>('#inc_accept')?.disabled,
		]).toEqual([false, true, true]);
		const { page, gateway, find, start, settle, fixture } = await increments();
		page.reason.set('FY27 cycle');
		await settle();
		const accept = find<HTMLButtonElement>('#inc_accept') as HTMLButtonElement;
		expect([page.current(), dimmed(find), accept.disabled]).toEqual([true, false, false]);
		// A day no cycle can start on: the rows kept from before stay, dimmed, and Accept waits.
		await start('#inc_from', '2027-11-27');
		expect([page.preview.data() !== undefined, page.current(), dimmed(find), accept.disabled]).toEqual([
			true,
			false,
			true,
			true,
		]);
		await start('#inc_from', '2027-04-01');
		expect([page.current(), accept.disabled]).toEqual([true, false]);
		// While a new plan is worked out, the last rows show dimmed.
		gateway.incrementsPreview.mockReturnValue(NEVER);
		page.pct.set(7);
		page.kind.set('percent');
		await new Promise((resolve) => setTimeout(resolve, 0));
		fixture.detectChanges();
		expect([page.preview.isPlaceholderData(), page.current(), dimmed(find), accept.disabled]).toEqual([
			true,
			false,
			true,
			true,
		]);
	});

	it('names a new band by the next number not already used', async () => {
		const { page } = await increments();
		page.addBand();
		page.removeBand(0);
		expect(page.bands().map((b) => b.rating)).toEqual(['A', 'B', 'C', 'R5']);
		page.addBand();
		expect(page.bands().map((b) => b.rating)).toEqual(['A', 'B', 'C', 'R5', 'R6']);
	});

	it('takes a cleared % box back to the band or the plan’s %', async () => {
		const { page, find, enter } = await increments();
		const asha = STAFF[0] as EmployeeView;
		await enter(find('#inc_pct_e1'), '10');
		expect(page.pctOf(asha)).toBe(10);
		await enter(find('#inc_pct_e1'), '');
		expect([page.typedPct(), page.pctOf(asha)]).toEqual([{}, 8]);
		page.kind.set('percent');
		for (const cleared of ['', null, undefined]) {
			page.setPct('e1', 4);
			page.setPct('e1', cleared);
			expect(page.pctOf(asha)).toBe(5);
		}
	});
});

describe('opened from a minimum-wage notice', () => {
	const heads = (basic: number) => ({ basic, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 });
	const below = (
		employeeId: string,
		raise: Partial<NonNullable<WageNoticePerson['raise']>> | null,
		over: Partial<WageNoticePerson> = {},
	): WageNoticePerson => ({
		employeeId,
		name: STAFF.find(({ id }) => id === employeeId)?.name ?? employeeId,
		place: 'Barasat',
		skillLevel: 'unskilled',
		nowINR: 10_000,
		leastINR: 10_400,
		raise: raise && {
			from: '2027-01-01',
			structure: heads(10_400),
			pct: 4,
			moreINR: 400,
			months: ['2027-01'],
			owedINR: 400,
			...raise,
		},
		byHand: null,
		...over,
	});
	const viewed = (over: Partial<WageNoticeView> = {}): WageNoticeView => ({
		id: 'wn_19_2027-01-01',
		stateCode: '19',
		dated: '2027-02-20',
		number: '12/MW/2W-1/2027',
		from: '2027-01-01',
		paidIn: '2027-02',
		months: ['2027-01'],
		owedINR: 400,
		byHandINR: 0,
		people: [below('e1', {})],
		unrated: [],
		replaces: null,
		...over,
	});
	const opened = (view: WageNoticeView, more: Record<string, unknown> = {}) => {
		const wageNotice = vi.fn(() => of(view));
		return increments({
			notice: view.id,
			today: '2027-02-22',
			gateway: { wageNotice, ...more },
		}).then((page) => ({ ...page, wageNotice }));
	};

	it('holds only who is below it, each raised to the least pay from its day, with the reason and what is owed', async () => {
		const { page, find, lastInput, wageNotice, gateway, settle } = await opened(viewed());
		expect(wageNotice).toHaveBeenCalledWith('wn_19_2027-01-01');
		expect(text(find('#inc_notice'))).toBe(
			"From the minimum-wage notice of 20 Feb 2027. People below it: 1. Jan 2027 is already paid, so ₹400 goes with Feb 2027's pay.",
		);
		expect([page.from(), page.reason(), page.kind(), page.pct()]).toEqual([
			'2027-01-01',
			'Minimum-wage notice of 20 Feb 2027',
			'percent',
			4,
		]);
		expect(find<HTMLInputElement>('#inc_pct_e1')?.value).toBe('4');
		const row = { employeeId: 'e1', way: { kind: 'heads', structure: heads(10_400) }, rating: 'A' };
		expect(lastInput()).toEqual({
			from: '2027-01-01',
			reason: 'Minimum-wage notice of 20 Feb 2027',
			rows: [row],
		});
		// Accepted, the notice is read again: whoever was raised is no longer in it, and what is typed stays.
		page.reason.set('West Bengal notice');
		wageNotice.mockReturnValue(of(viewed({ people: [], months: [], paidIn: null, owedINR: 0 })));
		await page.accept();
		expect(gateway.acceptIncrements).toHaveBeenCalledWith(
			expect.objectContaining({ reason: 'West Bengal notice', rows: [row] }),
		);
		await settle();
		expect([page.people(), page.reason()]).toEqual([[], 'West Bengal notice']);
		expect(text(find('#inc_notice'))).toBe('From the minimum-wage notice of 20 Feb 2027. People below it: 0.');
	});

	it('starts a person’s own raise on their own day, takes who is leaving, and names what is paid by hand', async () => {
		const { page, find, lastInput, start } = await opened(
			viewed({
				months: ['2027-01', '2027-02'],
				paidIn: '2027-03',
				owedINR: 1_200.5,
				byHandINR: 400,
				people: [
					below('e4', { months: ['2027-01', '2027-02'], owedINR: 800 }),
					below('e2', { from: '2027-01-16', pct: 3, owedINR: 400.5 }),
					below('e3', null, { byHand: { why: 'changed', on: '2027-02-01', months: ['2027-01'], inr: 400 } }),
				],
			}),
		);
		expect(page.people().map(({ id }) => id)).toEqual(['e2', 'e4']);
		expect(text(find('#inc_notice'))).toBe(
			"From the minimum-wage notice of 20 Feb 2027. People below it: 2. Jan 2027 and Feb 2027 are already paid, so ₹1,200.5 goes with Mar 2027's pay. To be paid by hand: Mitali Sen (₹400).",
		);
		expect(text(find('tbody tr td:nth-child(2)'))).toBe('Rafiq Ali from 16 Jan 2027');
		const days = () => lastInput().rows.map((row) => [row.employeeId, row.from]);
		expect(days()).toEqual([
			['e2', '2027-01-16'],
			['e4', undefined],
		]);
		// The whole cycle moved past that day: one day for everybody again.
		await start('#inc_from', '2027-03-01');
		expect(days()).toEqual([
			['e2', undefined],
			['e4', undefined],
		]);
	});

	it('has nobody to raise where the only one below it is paid by hand', async () => {
		const byHand = { why: 'changed' as const, on: '2027-02-01', months: ['2027-01'], inr: 400 };
		const people = [below('e3', null, { byHand })];
		const { page, find } = await opened(viewed({ people, paidIn: null, months: [], owedINR: 0, byHandINR: 400 }));
		expect([page.people(), page.kind(), page.pct(), page.from()]).toEqual([[], 'percent', 0, '2027-01-01']);
		expect(text(find('#inc_notice'))).toBe(
			'From the minimum-wage notice of 20 Feb 2027. People below it: 0. To be paid by hand: Mitali Sen (₹400).',
		);
	});

	it('gives way to a % typed for one person, and to another plan for everybody', async () => {
		const two = viewed({ people: [below('e1', {}), below('e3', { pct: 6, structure: heads(10_600) })] });
		const ways = (input: IncrementRowsInputValue) => input.rows.map((row) => row.way);
		const least = (basic: number) => ({ kind: 'heads', structure: heads(basic) });
		const first = await opened(two);
		await first.enter(first.find('#inc_pct_e1'), '7');
		expect(ways(first.lastInput())).toEqual([{ kind: 'percent', pct: 7 }, least(10_600)]);
		await first.enter(first.find('#inc_pct_e1'), '');
		expect(ways(first.lastInput())).toEqual([least(10_400), least(10_600)]);
		await first.enter(first.find('#inc_pct'), '9');
		expect(ways(first.lastInput())).toEqual([
			{ kind: 'percent', pct: 9 },
			{ kind: 'percent', pct: 9 },
		]);
		await first.enter(first.find('#inc_pct'), '');
		expect(first.page.pct()).toBe(0);
		const second = await opened(two);
		await second.enter(second.find('#inc_kind'), 'amount');
		expect(ways(second.lastInput())[0]).toEqual({ kind: 'amount', monthINR: 1_000 });
		const third = await opened(two);
		await third.enter(third.find('#inc_plan_pick'), 'p1');
		expect(ways(third.lastInput())[0]).toEqual({ kind: 'percent', pct: 6 });
	});
});

describe('arrears for extra days on Accept (extra-day arrears brief, 3 Dec 2026, XA-D2)', () => {
	it('asks once for the cycle when a selected row has extra days to top up, and sends the pick; Back saves nothing', async () => {
		const extraDay = {
			month: '2026-11',
			day: '2026-11-15',
			reason: 'Festival rush',
			pays: [{ kind: 'multiple' as const, times: 2 }],
			paidINR: 1_066.67,
			nextINR: 1_133.33,
			differenceINR: 66.66,
		};
		const { page, gateway, find, enter } = await increments({
			gateway: {
				incrementsPreview: vi.fn((input: IncrementRowsInputValue) =>
					of(
						rowsFor(input).map((r) =>
							r.employeeId === 'e1'
								? { ...r, arrearsINR: 2_000, extraDays: [extraDay], extraINR: 66.66, paidIn: '2026-12' }
								: r,
						),
					),
				),
			},
		});
		await enter(find('#inc_why'), 'FY27 cycle');
		const modal = TestBed.inject(NgbModal) as unknown as { open: ReturnType<typeof vi.fn> };
		const start = vi.fn();
		modal.open
			.mockImplementationOnce(() => ({ componentInstance: { start }, result: Promise.reject(new Error('back')) }))
			.mockImplementationOnce(() => ({ componentInstance: { start }, result: Promise.resolve('heads') }));
		await page.accept();
		expect(gateway.acceptIncrements).not.toHaveBeenCalled();
		expect(modal.open).toHaveBeenCalledWith(ExtraDayArrearsPopup, { centered: true, size: 'lg' });
		expect(start).toHaveBeenCalledWith({
			people: [{ name: 'Asha Das', headsINR: 2_000, extraINR: 66.66, extraDays: [extraDay] }],
			total: 2,
			from: '2027-04-01',
			paidIn: '2026-12',
		});
		await page.accept();
		expect(gateway.acceptIncrements).toHaveBeenCalledWith(expect.objectContaining({ arrearsOn: 'heads' }));
	});
});
