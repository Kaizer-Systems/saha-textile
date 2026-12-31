import { HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, type TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { type Type, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { GlobalErrorHandlerInterceptor } from '@core/interceptors/global-error-handler.interceptor';
import { AuthStore } from '@core/state/auth.store';
import { LoggingService } from '@data-access/services/logging.service';
import { NotificationService } from '@data-access/services/notification.service';

import { AdvancesPage } from './advances-page';
import { EmployeesPage } from './employees-page';
import { IncrementsPage } from './increments-page';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';
import { PayrollRulesPage } from './payroll-rules-page';
import { PayrollRunPage } from './payroll-run-page';
import { RevisePayPopup } from './revise-pay-popup';
import { SalaryStructuresPage } from './salary-structures-page';
import { StatutoryReturnsPage } from './statutory-returns-page';

/**
 * A payroll save that fails says so once, in words, whatever failed: the page's own sentence, without the admin's general
 * message beside it, which has no words for payroll's codes.
 */

/** Opens a page of its own, with nothing on screen: only what its button does. */
type Open = <T>(page: Type<T>) => T;

/** The form with the birth date a member of the pension scheme is saved with; without it nothing is sent. */
const born = (page: EmployeesPage): EmployeesPage => {
	page.form.update((form) => ({ ...form, dateOfBirth: '1990-05-04' }));
	return page;
};

const SAVES: [name: string, method: string, path: string, press: (open: Open) => Promise<void>][] = [
	['a new employee', 'POST', 'employees', (open) => born(open(EmployeesPage)).save()],
	[
		'an employee changed',
		'PUT',
		'employees/emp_1',
		(open) => {
			const page = born(open(EmployeesPage));
			page.editing.set({ id: 'emp_1', version: 3 } as never);
			return page.save();
		},
	],
	[
		'a pay revised',
		'POST',
		'employees/emp_1/revision',
		(open) => {
			const popup = open(RevisePayPopup);
			popup.start({ id: 'emp_1', name: 'Asha Das', structure: {} } as never);
			return popup.accept();
		},
	],
	['an increment plan', 'PUT', 'increment-plans', (open) => open(IncrementsPage).savePlan()],
	['a cycle of increments', 'POST', 'increments/accept', (open) => open(IncrementsPage).accept()],
	[
		'a month published with its edited figures kept as the salary',
		'POST',
		'runs/2026-11/step',
		(open) => {
			const page = open(PayrollRunPage);
			page.month.set('2026-11');
			vi.spyOn(page, 'changes').mockReturnValue([]);
			// The month can be posted today, as the server says when the run is read first.
			vi.spyOn(TestBed.inject(PayrollGateway), 'run').mockReturnValue(of({ postHold: null } as never));
			// The month is read again afterwards, which nobody answers here.
			vi.spyOn(TestBed.inject(QueryClient), 'invalidateQueries').mockResolvedValue();
			return page.publish({
				version: 1,
				rows: [{ employeeId: 'emp_1', name: 'Asha Das', edits: { by: 'usr_1' } }],
			} as never);
		},
	],
	[
		'a version of the payroll rules',
		'POST',
		'rules',
		(open) => {
			const page = open(PayrollRulesPage);
			// Only what a version's save reads of its form, with nothing in it.
			const empty = { states: [], ptSlabs: [], lwfMonths: '', wageHeads: [], shifts: [] };
			page.form.set({ ...empty, from: '2026-12-26' } as never);
			return page.save();
		},
	],
	['a new salary structure', 'POST', 'structures', (open) => open(SalaryStructuresPage).save()],
	[
		'a salary structure changed',
		'PUT',
		'structures/str_1',
		(open) => {
			const page = open(SalaryStructuresPage);
			page.editing.set({ id: 'str_1', version: 3 } as never);
			return page.save();
		},
	],
	[
		'a return marked filed',
		'POST',
		'statutory/pf/2026-11/filed',
		(open) => {
			const page = open(StatutoryReturnsPage);
			page.filing.set({ kind: 'pf', period: '2026-11', stateCode: null } as never);
			return page.markFiled();
		},
	],
	[
		'an advance given',
		'POST',
		'advances/emp_1',
		(open) => {
			const page = open(AdvancesPage);
			page.form.update((form) => ({ ...form, employeeId: 'emp_1', amountINR: 5000 }));
			return page.give();
		},
	],
];

const refused = (request: TestRequest, code: string) =>
	request.flush(
		{ error: { code: 'validation_failed', message: 'x', issues: [{ path: ['request'], code, message: code }] } },
		{ status: 400, statusText: 'Bad Request' },
	);
const FAILURES: [why: string, fail: (request: TestRequest) => void, said: string][] = [
	['a refusal it has words for', (request) => refused(request, 'employee_changed'), 'employee_changed'],
	['a refusal it has no words for', (request) => refused(request, 'a_newer_rule'), 'failed'],
	[
		'a fault of the server',
		(request) =>
			request.flush(
				{ error: { code: 'internal', message: 'Something went wrong.', issues: [] } },
				{ status: 500, statusText: 'Internal Server Error' },
			),
		'failed',
	],
	['no answer at all', (request) => request.error(new ProgressEvent('error')), 'failed'],
];

function setUp() {
	const showError = vi.fn();
	const logError = vi.fn();
	const yes = () => ({ componentInstance: { start: vi.fn() }, result: Promise.resolve(true) });
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideHttpClient(withInterceptorsFromDi()),
			provideHttpClientTesting(),
			{ provide: HTTP_INTERCEPTORS, useClass: GlobalErrorHandlerInterceptor, multi: true },
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { enabled: false } } })),
			provideRouter([]),
			dayLimits('2026-12-26').provider,
			{ provide: NgbModal, useValue: { open: yes } },
			{ provide: NgbActiveModal, useValue: { close: vi.fn() } },
			{ provide: LoggingService, useValue: { logError } },
			{ provide: NotificationService, useValue: { showError, showSuccess: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['payroll.index', 'payroll.edit']) } },
		],
	});
	const open: Open = (page) => {
		TestBed.overrideComponent(page, { set: { template: '', imports: [] } });
		return TestBed.createComponent(page).componentInstance;
	};
	return { open, showError, logError };
}

describe.each(SAVES)('%s, not saved', (_name, method, path, press) => {
	it.each(FAILURES)('says so once after %s', async (_why, fail, said) => {
		const { open, showError, logError } = setUp();
		const pressed = press(open);
		const http = TestBed.inject(HttpTestingController);
		await vi.waitFor(() => fail(http.expectOne({ method, url: `${runtimeConfig.apiUrl}/admin/payroll/${path}` })));
		await pressed;
		expect(showError.mock.calls).toEqual([[PAYROLL_REFUSALS[`payroll_problem_${said}`]]]);
		expect(logError).not.toHaveBeenCalled();
	});
});
