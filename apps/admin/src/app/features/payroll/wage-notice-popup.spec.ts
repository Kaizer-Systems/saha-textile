import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { dayLimits, pickDay, writeInto } from '@core/date-rules/day-limits.testing';
import { NotificationService } from '@data-access/services/notification.service';

import { WageNoticePopup } from './wage-notice-popup';

import type { PayrollRulesVersion, WageNoticePerson, WageNoticeView, WageNoticeWrite } from '@saha-textile/contracts';

/**
 * Settings › Payroll rules › Add a minimum-wage notice, with the brief's example: a notice of 20 Feb 2027 raises the
 * least pay from ₹10,000 to ₹10,400 from 1 January, January is already paid, and one person is below it.
 */

const WORDS = shippedWords('en', /^(wn_|inc_change_month|payroll_(problem|skill|col_name)|save$)/);
const SHANTI: WageNoticePerson = {
	employeeId: 'e1',
	name: 'Shanti Mondal',
	place: 'Hatibagan store',
	skillLevel: 'unskilled',
	nowINR: 10_000,
	leastINR: 10_400,
	raise: {
		from: '2027-01-01',
		structure: { basic: 10_400, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
		pct: 4,
		moreINR: 400,
		months: ['2027-01'],
		owedINR: 400,
	},
	byHand: null,
};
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
	people: [SHANTI],
	unrated: [],
	replaces: null,
	...over,
});
const wages = (from: string, unskilled: number) => ({ from, levels: { unskilled } });
const VERSIONS = [
	{ states: [{ stateCode: '19', minimumWages: [wages('2026-01-01', 9_000_00)] }, { stateCode: '27' }] },
	{
		states: [
			{
				stateCode: '19',
				minimumWages: [
					wages('2027-07-01', 11_000_00),
					{ from: '2026-07-01', levels: { unskilled: 10_000_00, skilled: 12_000_50 } },
				],
			},
		],
	},
] as unknown as PayrollRulesVersion[];

/** A preview that never answers would keep the window from going stable: a few turns instead. */
const settle = async (fixture: { detectChanges: () => void }) => {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		fixture.detectChanges();
	}
};

async function notice(gateway: Record<string, unknown> = {}, versions = VERSIONS) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const active = { close: vi.fn(), dismiss: vi.fn() };
	const router = { navigate: vi.fn(async () => true) };
	const days = dayLimits('2027-02-22');
	const calls = {
		wageNoticePreview: vi.fn((_write: WageNoticeWrite) => of(viewed())),
		saveWageNotice: vi.fn((_write: WageNoticeWrite) => of(viewed())),
		...gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			WageNoticePopup,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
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
			{ provide: Router, useValue: router },
		],
	});
	const fixture = TestBed.createComponent(WageNoticePopup);
	fixture.componentInstance.start(versions);
	fixture.detectChanges();
	await settle(fixture);
	const find = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	const enter = async (selector: string, value: string) => {
		const box = find<HTMLInputElement | HTMLSelectElement>(selector) as HTMLInputElement;
		box.value = value;
		box.dispatchEvent(new Event(selector === '#wn_state' ? 'change' : 'input'));
		await settle(fixture);
	};
	const pick = async (selector: string, day: string) => {
		pickDay(find(selector), day);
		await settle(fixture);
	};
	/** The example, whole. */
	const fill = async () => {
		await pick('#wn_dated', '2027-02-20');
		await pick('#wn_from', '2027-01-01');
		await enter('#wn_number', ' 12/MW/2W-1/2027 ');
		await enter('#wn_unskilled', '10400');
	};
	const save = () => find<HTMLButtonElement>('#wn_save') as HTMLButtonElement;
	return {
		fixture,
		popup: fixture.componentInstance,
		calls,
		notifier,
		active,
		router,
		days,
		find,
		enter,
		pick,
		fill,
		save,
	};
}
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
const cells = (row: Element | null | undefined) => [...(row?.querySelectorAll('td') ?? [])].map(text);

describe('a minimum-wage notice', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2027-02-22T06:00:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('offers each State as its newest version has it, with the least pay in force today under each box', async () => {
		const { find, enter, popup } = await notice();
		expect([...(find('#wn_state')?.querySelectorAll('option') ?? [])].map(text)).toEqual([
			'West Bengal',
			'Maharashtra',
		]);
		const now = () => [...(find('.modal-body')?.querySelectorAll('.col-6 small') ?? [])].map(text);
		expect(now()).toEqual(['Now ₹10,000', 'Now —', 'Now ₹12,000.5', 'Now —']);
		await enter('#wn_state', '27');
		expect(now()).toEqual(['Now —', 'Now —', 'Now —', 'Now —']);
		expect(popup.state()).toBe('27');
		expect((await notice({}, [])).popup.state()).toBe('');
	});

	it('lists who is below the new least pay once it is whole, then saves it and opens Increments', async () => {
		const { calls, days, find, fill, save, enter, active, router, notifier } = await notice();
		expect([save().disabled, text(save()), find('#wn_below')]).toEqual([true, 'Save and open Increments', null]);
		await fill();
		// Each day is judged by its own rule.
		expect(days.asked.map(({ field }) => field)).toEqual(['payrollRules.noticeDated', 'payrollRules.wagesFrom']);
		const sent = {
			stateCode: '19',
			dated: '2027-02-20',
			number: '12/MW/2W-1/2027',
			from: '2027-01-01',
			levels: { unskilled: 10_400_00 },
		};
		expect(calls.wageNoticePreview.mock.calls).toEqual([[sent]]);
		expect(text(find('#wn_below h6'))).toBe('Below the new least pay: 1');
		expect(cells(find('#wn_below tbody tr'))).toEqual([
			'Shanti Mondal Hatibagan store',
			'Unskilled',
			'₹10,000',
			'₹10,400',
			'₹400',
			'Jan 2027',
			'₹400',
		]);
		expect(cells(find('#wn_below tfoot tr'))).toEqual(["Goes with Feb 2027's pay", '₹400']);
		expect(text(find('#wn_below'))).toContain('Saving raises nobody yet');
		expect([find('#wn_replaces'), find('#wn_unrated'), find('#wn_by_hand_total')]).toEqual([null, null, null]);
		// A level with paise, one typed as nothing, and one emptied again.
		await enter('#wn_skilled', '12345.67');
		await enter('#wn_semi_skilled', '0');
		expect(calls.wageNoticePreview.mock.lastCall?.[0].levels).toEqual({ unskilled: 10_400_00, skilled: 12_345_67 });
		await enter('#wn_skilled', '');
		expect(save().disabled).toBe(false);
		save().click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls.saveWageNotice.mock.calls).toEqual([[sent]]);
		expect(active.close).toHaveBeenCalledWith(true);
		expect(notifier.showSuccess).toHaveBeenCalledWith('Notice saved');
		expect(router.navigate).toHaveBeenCalledWith(['/payroll/increments'], {
			queryParams: { notice: 'wn_19_2027-01-01' },
		});
	});

	it('names what is paid by hand, a raise that starts later, who has no skill level, and the notice it replaces', async () => {
		const raise = { ...(SHANTI.raise as NonNullable<WageNoticePerson['raise']>), from: '2027-02-11', owedINR: 0 };
		const { find, fill } = await notice({
			wageNoticePreview: vi.fn(() =>
				of(
					viewed({
						byHandINR: 800,
						people: [
							SHANTI,
							{
								...SHANTI,
								employeeId: 'e2',
								name: 'Bina Roy',
								raise: null,
								byHand: { why: 'left', on: '2027-01-31', months: ['2027-01'], inr: 400 },
							},
							{
								...SHANTI,
								employeeId: 'e3',
								name: 'Dolon Sen',
								raise: { ...raise, months: ['2027-02'] },
								byHand: { why: 'changed', on: '2027-02-10', months: ['2027-01'], inr: 400 },
							},
						],
						unrated: ['Arup Das', 'Mitali Sen'],
						replaces: '11/MW/2W-1/2027',
					}),
				),
			),
		});
		await fill();
		const rows = [...(find('#wn_below')?.querySelectorAll('tbody tr') ?? [])].map((row) => cells(row).slice(4));
		expect(rows).toEqual([
			['₹400', 'Jan 2027', '₹400'],
			['—', 'Jan 2027', '₹400 to be paid by hand: left on 31 Jan 2027'],
			[
				'₹400 from 11 Feb 2027',
				'Jan 2027, Feb 2027',
				'₹0 ₹400 to be paid by hand: the present pay starts on 10 Feb 2027',
			],
		]);
		expect(text(find('#wn_by_hand_total'))).toBe('₹800');
		expect(text(find('#wn_replaces'))).toBe(
			'This takes the place of notice 11/MW/2W-1/2027, which starts on the same day.',
		);
		expect(text(find('#wn_unrated'))).toBe('No skill level yet, so not compared: Arup Das, Mitali Sen');
	});

	it('with nobody to raise only saves and closes', async () => {
		const nobody = viewed({ people: [], months: [], paidIn: null, owedINR: 0 });
		const { find, fill, save, router, active } = await notice({
			wageNoticePreview: vi.fn(() => of(nobody)),
			saveWageNotice: vi.fn(() => of(nobody)),
		});
		await fill();
		expect([text(find('#wn_below')), text(save())]).toEqual(['Below the new least pay: 0', 'Save']);
		save().click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(active.close).toHaveBeenCalledWith(true);
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('shows no months and no total while none is paid', async () => {
		const raise = { ...(SHANTI.raise as NonNullable<WageNoticePerson['raise']>), months: [], owedINR: 0 };
		const { find, fill } = await notice({
			wageNoticePreview: vi.fn(() =>
				of(viewed({ people: [{ ...SHANTI, raise }], months: [], paidIn: null, owedINR: 0 })),
			),
		});
		await fill();
		expect(cells(find('#wn_below tbody tr')).slice(4)).toEqual(['₹400', '—', '₹0']);
		expect(find('#wn_below tfoot')).toBeNull();
	});

	it('is not sent with a day that can’t be: picked, or written into the page’s own HTML', async () => {
		const { calls, find, fill, pick, save, popup } = await notice();
		await fill();
		writeInto(find('#wn_dated') as HTMLInputElement, '2027-02-28');
		expect([popup.dated(), save().disabled]).toEqual(['2027-02-20', false]);
		// Tomorrow: no State's paper carries it yet.
		await pick('#wn_dated', '2027-02-23');
		expect([popup.ready(), save().disabled, find('#wn_below')]).toEqual([false, true, null]);
		expect(calls.wageNoticePreview).toHaveBeenCalledTimes(1);
	});

	it('waits while the list is worked out and while it is being saved, so a second press sends nothing', async () => {
		const answer = new Subject<WageNoticeView>();
		const { calls, fill, enter, save, find, fixture } = await notice({ saveWageNotice: vi.fn(() => answer) });
		await fill();
		calls.wageNoticePreview.mockReturnValue(NEVER as never);
		await enter('#wn_unskilled', '10500');
		expect([save().disabled, find('#wn_below')?.classList.contains('opacity-50')]).toEqual([true, true]);
		await enter('#wn_unskilled', '10400');
		save().click();
		fixture.detectChanges();
		expect(save().disabled).toBe(true);
		save().click();
		expect(calls.saveWageNotice).toHaveBeenCalledTimes(1);
		answer.next(viewed());
		answer.complete();
	});

	it('says why it was refused and stays open; Cancel and the cross leave without saving', async () => {
		const { fill, save, notifier, active, find, popup } = await notice({
			saveWageNotice: vi.fn(() =>
				throwError(() => ({ error: { message: 'wage_notice_state_missing' }, status: 400 })),
			),
		});
		await fill();
		save().click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(notifier.showError).toHaveBeenCalledWith(
			"The payroll rules don't have this State yet. Add it to them first.",
		);
		expect([active.close.mock.calls.length, popup.busy()]).toEqual([0, false]);
		(find('.modal-footer .btn-outline') as HTMLElement).click();
		(find('.btn-close') as HTMLElement).click();
		expect(active.dismiss).toHaveBeenCalledTimes(2);
	});
});
