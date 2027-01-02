import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { dayLimits, pickDay } from '@core/date-rules/day-limits.testing';
import { NotificationService } from '@data-access/services/notification.service';
import { choose, isList } from '@shared/ui/select/select.testing';

import { ExtraDayArrearsPopup } from './extra-day-arrears-popup';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';
import { RevisePayPopup, nextMonthStart } from './revise-pay-popup';

import type { EmployeeView, SalaryRevisionInputValue, SalaryRevisionPreview } from '@saha-textile/contracts';

/**
 * Revise pay (brief 26 SR2): four ways in, the breakup the API works out as it is typed, heads typed over, the
 * arrears and checks, a decrease's agreement, and Accept.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const ASHA = {
	id: 'e1',
	name: 'Asha Das',
	structure: { basic: 16_000, da: 0, hra: 4_000, special: 2_000, conveyance: 0, other: 0 },
	ctcYearINR: 300_000,
} as unknown as EmployeeView;
const side = (gross: number) => ({
	structure: { basic: 0, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
	grossINR: gross,
	employerINR: 2_000,
	ctcMonthINR: gross + 2_000,
	takeHomeINR: gross - 1_000,
});
const preview = (over: Partial<SalaryRevisionPreview> = {}): SalaryRevisionPreview => ({
	now: side(22_000),
	next: side(23_760),
	lines: [
		{ head: 'basic', nowINR: 16_000, nextINR: 17_280, changeINR: 1_280 },
		{ head: 'hra', nowINR: 4_000, nextINR: 4_320, changeINR: 320 },
	],
	changePct: 8,
	decrease: false,
	arrears: null,
	checks: [],
	insideMonth: null,
	...over,
});

function mount(gateway: Record<string, unknown> = {}) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const active = { close: vi.fn(), dismiss: vi.fn() };
	const days = dayLimits('2026-11-26', { last: { on: '2027-11-26', why: 'beyond_horizon' } });
	const calls = {
		revisionPreview: vi.fn(() => of(preview())),
		reviseSalary: vi.fn(() => of({})),
		...gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			RevisePayPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			days.provider,
			{ provide: PayrollGateway, useValue: calls },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbActiveModal, useValue: active },
		],
	});
	const fixture = TestBed.createComponent(RevisePayPopup);
	fixture.detectChanges();
	const find = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	const enter = async (box: Element | null, value: string) => {
		if (isList(box)) choose(box, value);
		else {
			(box as HTMLInputElement).value = value;
			box?.dispatchEvent(new Event('input'));
		}
		await settle(fixture);
	};
	const pick = async (id: string) => {
		find(id)?.dispatchEvent(new Event('change'));
		await settle(fixture);
	};
	const start = async (day: string) => {
		pickDay(find('#rev_from'), day);
		await settle(fixture);
	};
	const { asked } = days;
	return {
		fixture,
		popup: fixture.componentInstance,
		gateway: calls,
		notifier,
		active,
		asked,
		find,
		enter,
		pick,
		start,
	};
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
const lastInput = (gateway: { revisionPreview: ReturnType<typeof vi.fn> }) =>
	(gateway.revisionPreview.mock.lastCall as unknown as [string, SalaryRevisionInputValue])[1];

describe('a month in words (owner, 5 Dec 2026)', () => {
	it('names the arrears’ months as the payslip does, in the reader’s language with English digits (BN-3)', () => {
		const { popup } = mount();
		expect([popup.monthWords('2026-10'), popup.monthWords('2027-01')]).toEqual(['Oct 2026', 'Jan 2027']);
		vi.spyOn(TestBed.inject(TranslocoService), 'getActiveLang').mockReturnValue('bn');
		expect(popup.monthWords('2026-10')).toBe('অক্টোঃ 2026');
	});
});

describe('the first day of next month', () => {
	it('is next month’s 1st, across the year’s end and from a month’s own last day', () => {
		expect(['2026-11-26', '2026-12-10', '2027-01-31'].map(nextMonthStart)).toEqual([
			'2026-12-01',
			'2027-01-01',
			'2027-02-01',
		]);
	});
});

describe('Revise pay (SR2)', () => {
	beforeEach(() => {
		// The computer's clock is years ahead: every day comes from the API's.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2031-05-20T06:00:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('works nothing out, and accepts nothing, before it is given a person', async () => {
		const { fixture, popup, gateway } = mount();
		await settle(fixture);
		expect([popup.ready(), popup.blocking(), gateway.revisionPreview.mock.calls.length]).toEqual([false, false, 0]);
		await popup.accept();
		expect(gateway.reviseSalary).not.toHaveBeenCalled();
		expect(popup.preview.data()).toBeUndefined();
		// Read without a person, it asks for no one.
		await popup.preview.refetch();
		expect(gateway.revisionPreview).toHaveBeenCalledWith('', popup.input());
	});

	it('starts from the person’s CTC and heads, 8% from next month, and shows the breakup worked out', async () => {
		const { fixture, popup, gateway, find } = mount();
		popup.start(ASHA);
		await settle(fixture);
		expect([popup.ctcYear(), popup.heads()]).toEqual([300_000, ASHA.structure]);
		expect(popup.heads()).not.toBe(ASHA.structure);
		expect(gateway.revisionPreview).toHaveBeenCalledWith('e1', {
			way: { kind: 'percent', pct: 8 },
			from: '2026-12-01',
			typed: {},
			lockCtc: true,
			reason: 'Revision',
			agreed: false,
		});
		expect(text(find('#rev_title'))).toBe('rev_title');
		expect((find('#rev_new_basic') as HTMLInputElement).value).toBe('17280');
		const rows = [...(find('tbody')?.querySelectorAll('tr') ?? [])].map((tr) =>
			[...tr.querySelectorAll('td')].map((td) => text(td)),
		);
		expect(rows).toEqual([
			['payroll_head_basic', '16,000', '', '1,280'],
			['payroll_head_hra', '4,000', '', '320'],
			['rev_gross', '22,000', '23,760', '1,760'],
			['rev_employer', '2,000', '2,000', '0'],
			['rev_ctc', '24,000', '25,760', '1,760 (8%)'],
			['rev_take_home', '21,000', '22,760', '1,760'],
		]);
		expect(text(find('#rev_ctc_new'))).toBe('25,760');
		expect([find('#rev_arrears'), find('#rev_agreed'), find('.alert')]).toEqual([null, null, null]);
		expect(find('#rev_kind_percent')?.checked).toBe(true);
		expect([find('#rev_pct')?.disabled, find('#rev_amount')?.disabled, find('#rev_ctc')?.disabled]).toEqual([
			false,
			true,
			true,
		]);
	});

	it('takes a %, an amount a month or a year, a new CTC above nothing, or the heads themselves', async () => {
		const { fixture, popup, gateway, find, enter, pick } = mount();
		popup.start({ ...ASHA, ctcYearINR: undefined } as unknown as EmployeeView);
		await settle(fixture);
		expect(popup.ctcYear()).toBe(0);
		await enter(find('#rev_pct'), '10');
		expect(lastInput(gateway).way).toEqual({ kind: 'percent', pct: 10 });
		await pick('#rev_kind_amount');
		expect([popup.kind(), find('#rev_pct')?.disabled, find('#rev_amount')?.disabled]).toEqual([
			'amount',
			true,
			false,
		]);
		await enter(find('#rev_amount'), '1500');
		expect(lastInput(gateway).way).toEqual({ kind: 'amount', monthINR: 1_500 });
		await enter(find('#rev_per'), 'year');
		expect(lastInput(gateway).way).toEqual({ kind: 'amount', monthINR: 125 });
		await pick('#rev_kind_ctc');
		// A new CTC of nothing can't be worked out.
		expect(popup.ready()).toBe(false);
		await enter(find('#rev_ctc'), '360000');
		expect([popup.ready(), lastInput(gateway).way]).toEqual([true, { kind: 'ctc', yearINR: 360_000 }]);
		await pick('#rev_kind_heads');
		expect(lastInput(gateway)).toMatchObject({ way: { kind: 'heads', structure: ASHA.structure }, typed: {} });
		expect(find('#rev_lock')).toBeNull();
	});

	it('takes a head typed over the worked-out one, never below nothing, or sets the head itself head by head', async () => {
		const { fixture, popup, gateway, find, enter, pick } = mount();
		popup.start(ASHA);
		await settle(fixture);
		await enter(find('#rev_new_basic'), '18000');
		popup.setHead('hra', -50);
		popup.setHead('special', 'many');
		expect(popup.typed()).toEqual({ basic: 18_000, hra: 0, special: 0 });
		await settle(fixture);
		expect(lastInput(gateway).typed).toEqual({ basic: 18_000, hra: 0, special: 0 });
		const lock = find('#rev_lock') as HTMLInputElement;
		expect(lock.checked).toBe(true);
		lock.click();
		await settle(fixture);
		expect([popup.lockCtc(), lastInput(gateway).lockCtc]).toEqual([false, false]);
		// A new way starts with nothing typed over.
		await pick('#rev_kind_heads');
		expect(popup.typed()).toEqual({});
		popup.setHead('basic', '17500');
		expect([popup.heads().basic, popup.typed()]).toEqual([17_500, {}]);
		popup.typed.set({ basic: 1 });
		await settle(fixture);
		expect(lastInput(gateway).typed).toEqual({});
	});

	it('asks for that person’s limits, and works nothing out for no day or one a pay change can’t start on', async () => {
		const { fixture, popup, asked, find, enter, start } = mount();
		popup.start(ASHA);
		await settle(fixture);
		expect(asked).toEqual([{ field: 'payChange.from', about: 'e1' }]);
		popup.from.set('');
		await settle(fixture);
		expect(popup.ready()).toBe(false);
		await start('2026-10-01');
		expect([popup.ready(), popup.input().from]).toEqual([true, '2026-10-01']);
		await start('2027-11-27');
		expect(popup.ready()).toBe(false);
		// The page's own HTML changed by hand is not a day picked.
		const box = find('#rev_from') as HTMLInputElement;
		box.readOnly = false;
		await enter(box, '2026-10-01');
		expect([popup.from(), popup.ready()]).toEqual(['2027-11-27', false]);
	});

	it('keeps the day picked when India’s day turns while it is open', async () => {
		const { fixture, popup, start } = mount();
		popup.start(ASHA);
		await settle(fixture);
		await start('2026-10-01');
		TestBed.inject(QueryClient).setQueryData(PAYROLL_KEYS.employeeDayRules, { today: '2026-12-01' });
		await settle(fixture);
		expect(popup.from()).toBe('2026-10-01');
	});

	it('shows the arrears and each check, a blocking one in red that stops Accept', async () => {
		const { fixture, popup, find } = mount({
			revisionPreview: vi.fn(() =>
				of(
					preview({
						arrears: {
							inr: 3_520,
							months: ['2026-10', '2026-11'],
							paidIn: '2026-12',
							extraDays: [],
							extraINR: 0,
						},
						checks: [
							{ code: 'below_minimum_wage', blocking: true, inr: 450 },
							{ code: 'wages_under_half', blocking: false, inr: 0 },
						],
					}),
				),
			),
		});
		popup.start(ASHA);
		popup.reason.set('Annual increment');
		await settle(fixture);
		expect(text(find('#rev_arrears'))).toBe('3,520');
		expect(text(find('#rev_arrears')?.previousElementSibling)).toBe('rev_arrears');
		expect(find('#rev_check_below_minimum_wage')?.classList.contains('alert-danger')).toBe(true);
		expect(text(find('#rev_check_below_minimum_wage'))).toBe('rev_check_below_minimum_wage');
		expect(find('#rev_check_wages_under_half')?.classList.contains('alert-warning')).toBe(true);
		expect(find('#rev_check_wages_under_half')?.classList.contains('alert-danger')).toBe(false);
		expect([popup.blocking(), find<HTMLButtonElement>('#rev_accept')?.disabled]).toEqual([true, true]);
	});

	/** A change from 16 October 2026, on the pay before it for 15 days. */
	const insideMonth = {
		from: '2026-10-16',
		daysBefore: 15,
		fullINR: 22_000,
		byDaysINR: 21_032.26,
		starts: ['2026-10-01', '2026-11-01'],
	};
	const INSIDE = shippedWords('en', /^rev_(check_)?(cut|rise)_inside_month/);
	const inside = async (
		check: SalaryRevisionPreview['checks'][number],
		over: Partial<SalaryRevisionPreview['insideMonth']> = {},
	) => {
		const { fixture, popup, find } = mount({
			revisionPreview: vi.fn(() => of(preview({ checks: [check], insideMonth: { ...insideMonth, ...over } }))),
		});
		TestBed.inject(TranslocoService).setTranslation(INSIDE, 'en');
		popup.start(ASHA);
		popup.reason.set('Annual increment');
		await settle(fixture);
		const said = find(`#rev_check_${check.code}`);
		return {
			words: text(said),
			red: said?.classList.contains('alert-danger'),
			accept: !find<HTMLButtonElement>('#rev_accept')?.disabled,
		};
	};
	const RISE = { code: 'rise_inside_month' as const, blocking: false, inr: 967.74 };
	const CUT = { code: 'cut_inside_month' as const, blocking: true, inr: 967.74 };

	it('says that a rise inside a month is paid for the whole month, and what avoids it', async () => {
		expect(await inside(RISE)).toEqual({
			words: 'Oct 2026 is paid whole on the new pay: ₹22,000. By days it would be ₹21,032.26, so ₹967.74 more is paid. To avoid that, start on 1 Nov 2026.',
			red: false,
			accept: true,
		});
		// Someone who leaves in October has no 1 November to start on.
		expect((await inside(RISE, { starts: ['2026-10-01'] })).words).toBe(
			'The whole month is paid on the new pay: ₹967.74 more than by days.',
		);
	});

	it('stops a cut inside a month in red, and names the days it may start on', async () => {
		const cut = { fullINR: 18_000, byDaysINR: 18_967.74 };
		expect(await inside(CUT, cut)).toEqual({
			words: 'A cut starts on the first day of a month: pick 1 Oct 2026 or 1 Nov 2026. From 16 Oct 2026 it would also cut the 15 days before it, and Oct 2026 would be paid ₹967.74 short.',
			red: true,
			accept: false,
		});
		const next = { ...cut, from: '2026-10-02', daysBefore: 1, starts: ['2026-11-01'] };
		expect((await inside(CUT, next)).words).toBe(
			'A cut starts on the first day of a month: pick 1 Nov 2026. From 2 Oct 2026 it would also cut the day before it, and Oct 2026 would be paid ₹967.74 short.',
		);
		expect((await inside(CUT, { ...cut, starts: [] })).words).toBe(
			'A cut starts only on the 1st of a month: from this day the whole month would be paid on the lower pay, ₹967.74 short.',
		);
	});

	it('asks for the person’s agreement to a decrease, and sends it', async () => {
		const { fixture, popup, gateway, find } = mount({
			revisionPreview: vi.fn(() => of(preview({ decrease: true, changePct: -5 }))),
		});
		popup.start(ASHA);
		await settle(fixture);
		const agreed = find('#rev_agreed') as HTMLInputElement;
		expect(agreed.checked).toBe(false);
		agreed.click();
		await settle(fixture);
		expect([popup.agreed(), lastInput(gateway).agreed]).toEqual([true, true]);
		agreed.click();
		expect(popup.agreed()).toBe(false);
	});

	it('accepts only with a breakup read, nothing blocking and a reason of three letters or more', async () => {
		const { fixture, popup, gateway, notifier, active, find, enter } = mount();
		popup.start(ASHA);
		await settle(fixture);
		const accept = find<HTMLButtonElement>('#rev_accept') as HTMLButtonElement;
		expect(accept.disabled).toBe(true);
		await enter(find('#rev_why'), '  ok  ');
		expect(accept.disabled).toBe(true);
		await enter(find('#rev_why'), '  Annual increment  ');
		expect(accept.disabled).toBe(false);
		popup.busy.set(true);
		fixture.detectChanges();
		expect(accept.disabled).toBe(true);
		popup.busy.set(false);
		fixture.detectChanges();
		accept.click();
		await settle(fixture);
		expect(gateway.reviseSalary).toHaveBeenCalledWith('e1', {
			...popup.input(),
			reason: 'Annual increment',
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('rev_accepted');
		expect([active.close.mock.calls, popup.busy()]).toEqual([[[true]], false]);
		// A success message dismisses every open pop-up: the page hears the answer only when this one is closed before it.
		expect(active.close.mock.invocationCallOrder[0]).toBeLessThan(
			notifier.showSuccess.mock.invocationCallOrder[0] ?? 0,
		);
	});

	it('names a refusal and stays open', async () => {
		const { fixture, popup, notifier, active } = mount({
			reviseSalary: vi.fn(() => throwError(() => ({ error: { message: 'revision_not_after_last' } }))),
		});
		popup.start(ASHA);
		popup.reason.set('Annual increment');
		await settle(fixture);
		await popup.accept();
		expect(notifier.showError).toHaveBeenCalledWith('A revision must start after the last one.');
		expect([active.close.mock.calls.length, popup.busy()]).toEqual([0, false]);
	});

	it('holds Accept while the breakup is being worked out, and closes on the cross or Cancel', async () => {
		const { fixture, popup, active, find } = mount({ revisionPreview: vi.fn(() => NEVER) });
		popup.start(ASHA);
		popup.reason.set('Annual increment');
		// The first day comes with the API's own today; only then is the breakup asked for, and it never answers.
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(popup.preview.isFetching()).toBe(true);
		});
		expect(find<HTMLButtonElement>('#rev_accept')?.disabled).toBe(true);
		expect(text(find('tbody'))).toBe('');
		find<HTMLButtonElement>('.btn-close')?.click();
		find<HTMLButtonElement>('.modal-footer .btn-outline')?.click();
		expect(active.dismiss).toHaveBeenCalledTimes(2);
	});

	it('holds Accept and dims the breakup while what is typed can’t be worked out, or only the last one shows', async () => {
		const { fixture, popup, gateway, find, enter, pick, start } = mount();
		popup.start({ ...ASHA, ctcYearINR: undefined } as unknown as EmployeeView);
		popup.reason.set('Annual increment');
		await settle(fixture);
		const accept = find<HTMLButtonElement>('#rev_accept') as HTMLButtonElement;
		const breakup = () => find<HTMLElement>('.table-responsive')?.classList.contains('opacity-50');
		expect([accept.disabled, breakup()]).toEqual([false, false]);
		// "To a CTC" with no figure: the % breakup stays, dimmed, and Accept waits.
		await pick('#rev_kind_ctc');
		expect([popup.ready(), popup.preview.data() !== undefined, accept.disabled, breakup()]).toEqual([
			false,
			true,
			true,
			true,
		]);
		await enter(find('#rev_ctc'), '360000');
		expect([accept.disabled, breakup()]).toEqual([false, false]);
		await start('2027-11-27');
		expect([popup.ready(), accept.disabled, breakup()]).toEqual([false, true, true]);
		await start('2026-12-01');
		expect([accept.disabled, breakup()]).toEqual([false, false]);
		// While a new figure is worked out, the last breakup shows dimmed.
		gateway.revisionPreview.mockReturnValue(NEVER);
		(find('#rev_ctc') as HTMLInputElement).value = '420000';
		find('#rev_ctc')?.dispatchEvent(new Event('input'));
		await new Promise((resolve) => setTimeout(resolve, 0));
		fixture.detectChanges();
		expect([popup.preview.isPlaceholderData(), accept.disabled, breakup()]).toEqual([true, true, true]);
	});
});

describe('arrears for extra days on Accept (extra-day arrears brief, 3 Dec 2026)', () => {
	const extraDay = {
		month: '2026-11',
		day: '2026-11-15',
		reason: 'Festival rush',
		pays: [{ kind: 'multiple' as const, times: 2 }],
		paidINR: 1_066.67,
		nextINR: 1_133.33,
		differenceINR: 66.66,
	};
	const arrears = {
		inr: 2_000,
		months: ['2026-10', '2026-11'],
		paidIn: '2026-12',
		extraDays: [extraDay],
		extraINR: 66.66,
	};

	it('asks how to pay them first, saves nothing on Back, and sends the pick with the rise', async () => {
		const { fixture, popup, gateway } = mount({ revisionPreview: vi.fn(() => of(preview({ arrears }))) });
		const start = vi.fn();
		const open = vi
			.spyOn(TestBed.inject(NgbModal), 'open')
			.mockImplementationOnce(
				() => ({ componentInstance: { start }, result: Promise.reject(new Error('back')) }) as never,
			)
			.mockImplementationOnce(
				() => ({ componentInstance: { start }, result: Promise.resolve('heads_and_extra_days') }) as never,
			);
		popup.start(ASHA);
		popup.reason.set('Annual increment');
		await settle(fixture);
		await popup.accept();
		expect(gateway.reviseSalary).not.toHaveBeenCalled();
		expect(open).toHaveBeenCalledWith(ExtraDayArrearsPopup, { centered: true, size: 'lg' });
		expect(start).toHaveBeenCalledWith({
			people: [{ name: 'Asha Das', headsINR: 2_000, extraINR: 66.66, extraDays: [extraDay] }],
			total: 1,
			from: popup.from(),
			paidIn: '2026-12',
		});
		await popup.accept();
		expect(gateway.reviseSalary).toHaveBeenCalledWith('e1', {
			...popup.input(),
			reason: 'Annual increment',
			arrearsOn: 'heads_and_extra_days',
		});
	});
});
