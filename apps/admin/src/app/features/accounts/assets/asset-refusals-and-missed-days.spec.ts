import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AssetsGateway } from '@core/accounts/assets.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { assetProblem } from './asset-problem';
import { FirstMonthPolicy } from './first-month-policy';
import { RecurringPage } from './recurring-page';

/** What the asset pages say when a step is refused, the first month's policy, and a recurring day that was missed. */

const refused = (code: string, params: object = {}) => ({
	error: { error: { message: code, issues: [{ code, message: code, params }] } },
});
/** Only the asset register's own words; any other key comes back as it was asked. */
const transloco = {
	translate: (key: string, params: Record<string, unknown> = {}) =>
		key === 'assets_problem_already_disposed' ? `Disposed of on ${String(params['date'])}` : key,
	getActiveLang: () => 'en',
	langChanges$: of('en'),
	selectTranslation: () => of({}),
};

function open<T>(page: Type<T>, assets: object, company: object = {}) {
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: AssetsGateway, useValue: { recurring: () => of([]), ...assets } },
			{ provide: LedgerGateway, useValue: { chart: () => of({ groups: [], ledgers: [] }) } },
			{ provide: LocationsGateway, useValue: { list: () => of([]) } },
			{ provide: CompanyGateway, useValue: { profile: () => throwError(() => new Error('down')), ...company } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	TestBed.overrideComponent(page as Type<unknown>, { set: { imports: [], template: '' } });
	return { page: TestBed.createComponent(page).componentInstance, notifier };
}

describe('a refused step on an asset', () => {
	it('is said in the books’ words, the register’s own with its day written out, or as failed', () => {
		const words = transloco as never;
		expect(assetProblem(words, refused('voucher_problem:period_locked'))).toBe('accounts_problem_period_locked');
		expect(assetProblem(words, refused('already_disposed', { date: '2026-04-05' }))).toBe(
			'Disposed of on 5 Apr 2026',
		);
		// R4-18: a cash box of another location, and an asset of one.
		expect(assetProblem(words, refused('location_out_of_scope', { cashBox: 1 }))).toBe(
			'payroll_problem_location_out_of_scope',
		);
		expect(assetProblem(words, refused('location_out_of_scope'))).toBe('location_problem_location_out_of_scope');
		expect(assetProblem(words, refused('unheard_of'))).toBe('assets_problem_failed');
		expect(assetProblem(words, new Error('down'))).toBe('assets_problem_failed');
	});
});

describe('the first month of use (V-14)', () => {
	it('is chosen by days or as the whole month, and says why a choice was refused', async () => {
		const saveAssetFirstMonth = vi.fn((..._args: unknown[]) => of([]) as unknown);
		const { page, notifier } = open(FirstMonthPolicy, {}, { saveAssetFirstMonth });
		page.from.set(page.today);
		page.pick({ value: 'by_days' } as never);
		expect(page.basis()).toBe('by_days');
		saveAssetFirstMonth.mockReturnValueOnce(throwError(() => refused('unheard_of')));
		await page.save();
		// The company was not read yet, so there is no last change to save over.
		expect(saveAssetFirstMonth).toHaveBeenCalledWith({
			from: page.today,
			basis: 'by_days',
			expectedUpdatedAt: null,
		});
		expect(notifier.showError).toHaveBeenCalledWith('assets_problem_failed');
		expect([page.basis(), page.busy()]).toEqual(['by_days', false]);
		page.pick({ value: 'full_month' } as never);
		expect(page.basis()).toBe('full_month');
		await page.save();
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_first_month_saved');
	});
});

describe('a day a recurring entry missed', () => {
	it('has its draft made now, or is let go', async () => {
		const answerMissedDay = vi.fn(() => of({}));
		const { page, notifier } = open(RecurringPage, { answerMissedDay });
		const entry = { id: 'r1', version: 2 } as never;
		await page.answerMissed(entry, '2026-04-05', true);
		expect(answerMissedDay).toHaveBeenLastCalledWith('r1', { day: '2026-04-05', make: true, version: 2 });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('recurring_draft_made');
		await page.answerMissed(entry, '2026-04-05', false);
		expect(answerMissedDay).toHaveBeenLastCalledWith('r1', { day: '2026-04-05', make: false, version: 2 });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('recurring_day_let_go');
	});
});
