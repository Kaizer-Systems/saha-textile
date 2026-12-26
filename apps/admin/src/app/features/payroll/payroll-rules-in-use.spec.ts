import { ApplicationRef, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { PayrollRulesPage } from './payroll-rules-page';

/**
 * A new payroll rules version refused for what still uses it (brief 26 B8): a leave type switched off while a penalty
 * rule, an extra day to come or someone's opening leave uses it, or a penalty set dropped while people follow it.
 */

const WORDS = {
	payroll_problem_penalty_set_in_use: 'Set {{key}} is still followed by {{people}}',
	payroll_problem_leave_type_in_use: '{{key}} is still used by {{uses}}',
	payroll_leave_used_by_rules: 'penalty rules {{rules}}',
	payroll_leave_used_by_extra: '{{count}} extra days to come',
	payroll_leave_used_by_opening: '{{count}} people’s opening leave',
	payroll_problem_rules_from_taken: 'A version already starts that day',
	payroll_problem_failed: 'Could not add the rules',
};

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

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
	states: [],
};

async function rules(addRules: () => unknown = () => of({})) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const ref = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			PayrollRulesPage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			dayLimits('2026-11-26').provider,
			{
				provide: PayrollGateway,
				useValue: {
					rules: vi.fn(() => of([VERSION])),
					ptYearCap: vi.fn(() => of({ capINR: 2_500 })),
					addRules: vi.fn(addRules),
				},
			},
			{ provide: LocationsGateway, useValue: { list: vi.fn(() => of([])) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index', 'accounts.lock']) } },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						TestBed.inject(ApplicationRef).attachView(content.createEmbeddedView({ $implicit: ref }));
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(PayrollRulesPage);
	fixture.detectChanges();
	await settle(fixture);
	(fixture.nativeElement.querySelector('#rules_add') as HTMLButtonElement).click();
	await settle(fixture);
	return { page: fixture.componentInstance, notifier, ref };
}

describe('a payroll rules version refused for what still uses it (B8)', () => {
	it('names who still follows a penalty set the version drops', async () => {
		const { page } = await rules();
		expect(page.problemText('penalty_set_in_use:P2:Priya Sen;Amit Das')).toBe(
			'Set P2 is still followed by Priya Sen, Amit Das',
		);
		expect(page.problemText('penalty_set_in_use')).toBe('Set  is still followed by ');
	});

	it('lists each use of a leave type switched off: penalty rules, extra days to come and opening leave', async () => {
		const { page } = await rules();
		expect(page.problemText('leave_type_in_use:CL:Late three days;Early out|2|5')).toBe(
			'CL is still used by penalty rules Late three days, Early out; 2 extra days to come; 5 people’s opening leave',
		);
		// Only the uses there are: none of the rules, no extra days.
		expect(page.problemText('leave_type_in_use:CL:|0|3')).toBe('CL is still used by 3 people’s opening leave');
		expect(page.problemText('leave_type_in_use:EL:Late|1')).toBe(
			'EL is still used by penalty rules Late; 1 extra days to come',
		);
		expect([page.problemText('leave_type_in_use:SL'), page.problemText('leave_type_in_use')]).toEqual([
			'SL is still used by ',
			' is still used by ',
		]);
	});

	it('words any other refusal as before', async () => {
		const { page } = await rules();
		expect([page.problemText('rules_from_taken'), page.problemText('failed')]).toEqual([
			'A version already starts that day',
			'Could not add the rules',
		]);
	});

	it('says why Save was refused, keeping the pop-up open', async () => {
		const { page, notifier, ref } = await rules(() =>
			throwError(() => ({ error: { message: 'leave_type_in_use:CL:Late three days|0|0' } })),
		);
		await page.save();
		expect([notifier.showError.mock.calls, ref.close.mock.calls, page.busy()]).toEqual([
			[['CL is still used by penalty rules Late three days']],
			[],
			false,
		]);
	});
});
