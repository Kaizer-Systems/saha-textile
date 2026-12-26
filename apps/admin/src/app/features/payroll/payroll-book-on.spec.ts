import { HttpErrorResponse } from '@angular/common/http';
import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { AdvancesPage } from './advances-page';
import { PayrollRunPage } from './payroll-run-page';
import { StatutoryReturnsPage } from './statutory-returns-page';
import en from '../../../../../public/assets/i18n/en.json';

import type { PayrollRun, StatutoryReturn } from '@saha-textile/contracts';

/** What the API answers when the payment's own month is locked: the first open day to offer. */
const SHUT = new HttpErrorResponse({
	status: 400,
	error: {
		issues: [
			{
				path: 'request',
				code: 'voucher_problem:period_locked',
				message: 'voucher_problem:period_locked',
				params: { bookOn: '2026-12-01' },
			},
		],
	},
});

/** One page of payroll whose gateway method `sends` is refused once for a locked month; `yes` answers the question. */
function mount<T>(page: Type<T>, sends: string, yes: boolean) {
	TestBed.resetTestingModule();
	const send = vi
		.fn()
		.mockReturnValueOnce(throwError(() => SHUT))
		.mockReturnValue(of({}));
	const asked: unknown[] = [];
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			page,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			dayLimits('2026-12-01').provider,
			{ provide: PayrollGateway, useValue: { [sends]: send } },
			{ provide: LedgerGateway, useValue: {} },
			{ provide: LocationsGateway, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: () => ['payroll.post'] } },
			{
				provide: NgbModal,
				useValue: {
					open: () => ({
						componentInstance: { start: (ask: unknown) => asked.push(ask) },
						result: yes ? Promise.resolve(true) : Promise.reject(new Error('closed')),
					}),
				},
			},
		],
	});
	// The page's own work is tried, not its drawing: its specs draw it.
	TestBed.overrideComponent(page, { set: { template: '', imports: [] } });
	return { page: TestBed.createComponent(page).componentInstance, send, asked, notifier };
}

const RUN = { month: '2026-11', version: 4, rows: [] } as unknown as PayrollRun;
const RETURN = { kind: 'pt', period: '2026-11', periodTo: '2026-11', stateCode: '19' } as StatutoryReturn;

const payments: [string, (yes: boolean) => ReturnType<typeof mount> & { go: () => Promise<void> }][] = [
	[
		'salaries paid',
		(yes) => {
			const made = mount(PayrollRunPage, 'step', yes);
			return { ...made, go: () => made.page.step(RUN, 'paid') };
		},
	],
	[
		'an advance given',
		(yes) => {
			const made = mount(AdvancesPage, 'giveAdvance', yes);
			return { ...made, go: () => made.page.give() };
		},
	],
	[
		'an advance paid back',
		(yes) => {
			const made = mount(AdvancesPage, 'settleOverpayment', yes);
			made.page.settling.set({ employeeId: 'e1' } as never);
			return { ...made, go: () => made.page.saveSettle() };
		},
	],
	[
		'a challan',
		(yes) => {
			const made = mount(StatutoryReturnsPage, 'payStatutory', yes);
			made.page.paying.set(RETURN);
			return { ...made, go: () => made.page.recordPayment() };
		},
	],
];

describe.each(payments)('%s in a month locked since', (_what, opened) => {
	it('is asked about once, and booked on the first open day with a yes', async () => {
		const { go, send, asked, notifier } = opened(true);
		await go();
		expect(asked).toEqual([
			expect.objectContaining({
				title: 'book_on_title',
				body: 'book_on_body_period_locked',
				params: { day: '1 Dec 2026' },
			}),
		]);
		expect(send).toHaveBeenCalledTimes(2);
		const [first, second] = send.mock.calls.map((call) => call.at(-1) as Record<string, unknown>);
		// The same payment again, its true day unchanged: only the day of its entry is added.
		expect(first).not.toHaveProperty('bookOn');
		expect(second).toEqual({ ...first, bookOn: '2026-12-01' });
		expect(notifier.showSuccess).toHaveBeenCalled();
	});

	it('is not posted with a no, and says why', async () => {
		const { go, send, notifier } = opened(false);
		await go();
		expect(send).toHaveBeenCalledTimes(1);
		expect(notifier.showError).toHaveBeenCalledWith(en.book_on_declined_period_locked);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});
});
