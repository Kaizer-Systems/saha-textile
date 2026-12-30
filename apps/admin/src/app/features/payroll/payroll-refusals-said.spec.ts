import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { IncrementsPage } from './increments-page';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';
import { StatutoryReturnsPage } from './statutory-returns-page';

/** Payroll steps the books refuse: the page says the month is locked, never the code it was refused with. */

const LOCKED = 'voucher_problem:period_locked';
const refused = () => throwError(() => ({ error: { error: { issues: [{ code: LOCKED, message: LOCKED }] } } }));

function page<T>(component: Type<T>, gateway: Record<string, unknown>) {
	const showError = vi.fn();
	const reads = Object.fromEntries(
		['employees', 'incrementPlans', 'incrementsPreview', 'statutory', 'statutoryLate'].map((read) => [
			read,
			() => NEVER,
		]),
	);
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { enabled: false } } })),
			dayLimits('2026-12-01').provider,
			{ provide: PayrollGateway, useValue: { ...reads, ...gateway } },
			{ provide: LedgerGateway, useValue: { chart: () => NEVER } },
			{ provide: LocationsGateway, useValue: { list: () => NEVER } },
			{ provide: NgbModal, useValue: {} },
			{ provide: NotificationService, useValue: { showError, showSuccess: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['payroll.index', 'payroll.edit']) } },
		],
	});
	TestBed.overrideComponent(component, { set: { template: '', imports: [] } });
	return { page: TestBed.createComponent(component).componentInstance, showError };
}

describe('a payroll step the books refuse', () => {
	it('says why a statutory payment was not recorded', async () => {
		const { page: returns, showError } = page(StatutoryReturnsPage, { payStatutory: refused });
		returns.paying.set({ kind: 'epf', period: '2026-11', stateCode: null } as never);
		await returns.recordPayment();
		expect(showError.mock.calls).toEqual([[PAYROLL_REFUSALS['accounts_problem_period_locked']]]);
		expect(returns.busy()).toBe(false);
	});

	it('says why an increment plan was not saved, and names the person whose increment was refused', async () => {
		const acceptIncrements = () =>
			of([
				{ employeeId: 'emp_1', ok: false, problem: LOCKED },
				{ employeeId: 'emp_2', ok: false },
			]);
		const { page: increments, showError } = page(IncrementsPage, { saveIncrementPlan: refused, acceptIncrements });
		await increments.savePlan();
		vi.spyOn(increments as unknown as { arrearsChoice(): Promise<null> }, 'arrearsChoice').mockResolvedValue(null);
		vi.spyOn(increments, 'name').mockReturnValue('Meera');
		await increments.accept();
		expect(showError.mock.calls).toEqual([
			[PAYROLL_REFUSALS['accounts_problem_period_locked']],
			[`Meera: ${PAYROLL_REFUSALS['accounts_problem_period_locked']}`],
			[`Meera: ${PAYROLL_REFUSALS['payroll_problem_failed']}`],
		]);
	});
});
