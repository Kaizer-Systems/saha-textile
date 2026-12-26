import { ApplicationRef, type EmbeddedViewRef, signal, type TemplateRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits, pickDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { PayrollRulesPage } from './payroll-rules-page';
import en from '../../../../public/assets/i18n/en.json';

import type { DateBoundsView } from '@saha-textile/contracts';

/** The days of the payroll rules (date rules, Part 9): a version's first day, a wage notice's, a holiday's, and the leave example's. */

const VERSION = {
	id: 'v5',
	from: '2026-04-01',
	note: '',
	builtIn: false,
	createdBy: null,
	createdAt: '2026-01-01T00:00:00.000Z',
	pfRatePct: 12,
	pfWageCapPaise: 1_500_000,
	epsRatePct: 8.33,
	epsCapPaise: 1_500_000,
	esiEmployeePct: 0.75,
	esiEmployerPct: 3.25,
	esiGrossLimitPaise: 2_100_000,
	ptSlabs: [{ upToPaise: null, taxPaise: 20_000 }],
	maxDeductionPct: 50,
	pfAdminPct: 0.5,
	pfAdminMinPaise: 50_000,
	edliPct: 0.5,
	pfHeadcount: 20,
	esiHeadcount: 10,
	bonusHeadcount: 20,
	bonusWarnAt: 18,
	gratuityHeadcount: 10,
	gratuityDaysPerYear: 15,
	gratuityMonthDays: 26,
	lwfEmployeePaise: 300,
	lwfEmployerPaise: 1_500,
	lwfMonths: [6, 12],
	pfDueDay: 15,
	esiDueDay: 15,
	ptDueDay: 21,
	lwfDueDay: 15,
	states: [
		{
			stateCode: '19',
			ptFrequency: 'monthly',
			ptSlabs: [{ upToPaise: null, taxPaise: 20_000 }],
			ptMonths: [],
			ptDueDay: 21,
			lwfEmployeePaise: 300,
			lwfEmployerPaise: 1_500,
			lwfMonths: [6, 12],
			lwfDueDay: 15,
			minimumWages: [{ from: '2026-10-01', levels: { skilled: 1_270_500 } }],
			holidays: [{ day: '2026-10-20', name: 'Durga Puja', locationId: null }],
		},
	],
};

/** The page with its pop-up open, in English; what the pop-up shows is found by its id. */
async function open(limits: Partial<DateBoundsView>, addRules = vi.fn((_sent: unknown): unknown => of(VERSION))) {
	document.body.querySelectorAll('.prd-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const { asked, provider } = dayLimits('2026-12-26', limits);
	let popup: EmbeddedViewRef<unknown> | undefined;
	TestBed.configureTestingModule({
		imports: [
			PayrollRulesPage,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			provider,
			{ provide: PayrollGateway, useValue: { rules: () => of([VERSION]), addRules } },
			{ provide: LocationsGateway, useValue: { list: () => of([]) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index', 'accounts.lock']) } },
			{
				provide: NgbModal,
				useValue: {
					open: (content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						popup = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(popup);
						const holder = document.createElement('div');
						holder.className = 'prd-test-modal';
						holder.append(...(popup.rootNodes as Node[]));
						document.body.append(holder);
						return ref;
					},
				},
			},
		],
	});
	const fixture = TestBed.createComponent(PayrollRulesPage);
	const shown = async () => {
		for (let i = 0; i < 4; i++) {
			await new Promise((done) => setTimeout(done, 0));
			fixture.detectChanges();
			popup?.detectChanges();
		}
	};
	await shown();
	(fixture.nativeElement.querySelector('#rules_add') as HTMLButtonElement).click();
	await shown();
	const at = <T extends HTMLElement = HTMLInputElement>(id: string) =>
		document.querySelector<T>(`.prd-test-modal #${id}`) as T;
	const pick = async (id: string, day: string) => {
		pickDay(at(id), day);
		await shown();
	};
	const save = () => document.querySelector('.prd-test-modal .modal-footer .btn-theme') as HTMLButtonElement;
	return { page: fixture.componentInstance, asked, addRules, notifier, shown, at, pick, save };
}

it('starts a version after the last approved month, and saves none on a day that can’t be used', async () => {
	const refusal = {
		path: '',
		code: 'payroll_rules_before_approved',
		message: 'x',
		params: {
			field: 'payrollRules.from',
			sent: '2026-12-31',
			why: 'before_event',
			event: 'afterApprovedMonth',
			boundary: '2027-01-01',
			first: '2027-01-01',
		},
	};
	const addRules = vi.fn((_sent: unknown): unknown => throwError(() => ({ error: { issues: [refusal] } })));
	const first = { on: '2027-01-01', why: 'before_event', event: 'afterApprovedMonth' } as const;
	const { page, notifier, shown, at, pick, save } = await open({ first, last: null, opensOn: first.on }, addRules);
	const from = at('pr_from');
	expect([from.type, from.readOnly, from.value]).toEqual(['text', true, 'Fri, 1 Jan 2027']);
	writeInto(from, '2020-01-01');
	await shown();
	expect(page.form()?.from).toBe('2027-01-01');

	await pick('pr_from', '2026-12-31');
	const sentence =
		'In force from 31 Dec 2026 is before the day after the last month with an approved payroll (1 Jan 2027). ' +
		'Choose a day from 1 Jan 2027 on.';
	expect(saidBy(at('pr_from')).why).toBe(sentence);
	expect(save().disabled).toBe(true);
	await page.save();
	expect(addRules).not.toHaveBeenCalled();
	// A law is entered as soon as it is known.
	await pick('pr_from', '2028-04-01');
	expect(save().disabled).toBe(false);
	// The API's own refusal, for a month approved meanwhile.
	await page.save();
	expect(addRules.mock.lastCall?.[0]).toMatchObject({ from: '2028-04-01' });
	expect(notifier.showError).toHaveBeenCalledWith(sentence);
	await pick('pr_from', '');
	expect(save().disabled).toBe(true);
});

it('dates a wage notice with any day, today until one is picked, and waits for a new row’s day', async () => {
	const { page, asked, addRules, shown, at, pick, save } = await open({ last: null });
	page.stateSection.set('wages');
	await shown();
	expect([at('pr_wages_from_0').readOnly, at('pr_wages_from_0').value]).toEqual([true, 'Thu, 1 Oct 2026']);
	// The notice that stands asks for nothing.
	expect(asked.map(({ field }) => field)).toEqual(['payrollRules.from']);
	page.addWageSet();
	expect(page.daysReady()).toBe(false);
	await shown();
	expect(page.picked()?.minimumWages.map(({ from }) => from)).toEqual(['2026-10-01', '2026-12-26']);
	await pick('pr_wages_from_0', '2025-10-01');
	expect(save().disabled).toBe(false);
	await page.save();
	const sent = addRules.mock.lastCall?.[0] as { states: { minimumWages: { from: string }[] }[] };
	expect(sent.states[0]?.minimumWages.map(({ from }) => from)).toEqual(['2025-10-01', '2026-12-26']);
});

it('keeps the holidays the version in force has, and dates a new one in the time the new version is for', async () => {
	const last = { on: '2027-12-31', why: 'beyond_next_year' } as const;
	const { page, addRules, shown, at, pick, save } = await open({ last });
	page.stateSection.set('holidays');
	await pick('pr_from', '2027-01-01');
	// Puja lies before the new version's first day, and stays as it was copied.
	expect(saidBy(at('pr_holiday_day_0'))).toEqual({ day: 'Tue, 20 Oct 2026', why: undefined });
	expect(save().disabled).toBe(false);
	page.addHoliday();
	expect(page.daysReady()).toBe(false);
	await shown();
	page.setHoliday(1, { name: 'Independence Day' });
	// Today lies before these rules start, so the new row waits for its day.
	expect([page.picked()?.holidays[1]?.day, save().disabled]).toEqual(['', true]);
	await pick('pr_holiday_day_1', '2062-08-15');
	expect(saidBy(at('pr_holiday_day_1')).why).toBe(
		'Holiday 15 Aug 2062 is after the end of next year (31 Dec 2027). Choose a day from 1 Jan 2027 to 31 Dec 2027.',
	);
	expect(save().disabled).toBe(true);
	await page.save();
	expect(addRules).not.toHaveBeenCalled();
	await pick('pr_holiday_day_1', '2026-12-28');
	expect(saidBy(at('pr_holiday_day_1')).why).toContain('is before the day these rules start (1 Jan 2027)');
	writeInto(at('pr_holiday_day_1'), '15 Aug 2027');
	await shown();
	expect(page.picked()?.holidays[1]?.day).toBe('2026-12-28');
	await pick('pr_holiday_day_1', '2027-08-15');
	expect(save().disabled).toBe(false);
	await page.save();
	const sent = addRules.mock.lastCall?.[0] as { states: { holidays: { day: string }[] }[] };
	expect(sent.states[0]?.holidays.map(({ day }) => day)).toEqual(['2026-10-20', '2027-08-15']);
	// With no form open there is no version for a holiday to follow.
	page.form.set(null);
	expect(page.holidayFollows()).toEqual([{ event: 'rulesStart', on: undefined }]);
});
