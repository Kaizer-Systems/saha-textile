import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { AuthStore } from '@core/state/auth.store';

import { CashPaidOverLimitPage } from './cash-paid-over-limit-page';

import type { CashPaidOverLimitReport } from '@saha-textile/contracts';

/** Cash paid above the limit (audit A-70): who was paid, for what, and the answer each payment was given. */

type Row = CashPaidOverLimitReport['rows'][number];
type Payment = Row['payments'][number];

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const payment = (patch: Partial<Payment> = {}): Payment => ({
	kind: 'supplierBill',
	id: 'pe_1',
	number: 'PE/25-26/000004',
	what: 'Bill B-77',
	amountINR: 1_500,
	asset: false,
	answer: 'not_answered',
	exception: null,
	answeredBy: null,
	answeredAt: null,
	...patch,
});
const person = (payments: Payment[], patch: Partial<Row> = {}): Row => ({
	day: '2025-06-10',
	payee: 'Bose Weavers',
	pan: null,
	limitINR: 1_000,
	paidINR: 1_500,
	payments,
	...patch,
});
const report = (rows: Row[]): CashPaidOverLimitReport => ({
	year: '2025-26',
	from: '2025-04-01',
	to: '2026-03-31',
	rows,
	totals: { exceptionINR: 200, notDeductibleINR: 1_300, notAnsweredINR: 0 },
});

async function open(answer: CashPaidOverLimitReport | 'down') {
	const cashPaidOverLimit = vi.fn(() => (answer === 'down' ? throwError(() => new Error('down')) : of(answer)));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CashPaidOverLimitPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						cash_not_deductible: 'Not deductible',
						cash_paid_not_answered: 'Not answered',
						cash_paid_limit_was: 'Limit {{limit}}',
						cash_paid_for_asset: 'Fixed asset',
						cash_paid_salary: 'Salary for {{month}}',
						cash_paid_bonus: 'Bonus for {{year}}',
						cash_paid_staff_advance: 'Staff advance',
						cash_paid_totals: '{{not}} / {{exception}} / {{unanswered}}',
						cash_paid_period: '{{from}} to {{to}}',
						cash_paid_none: 'Nobody, {{from}} to {{to}}',
						statement_problem: 'Could not be read',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index']) } },
			{ provide: ReportsGateway, useValue: { cashPaidOverLimit } },
		],
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(CashPaidOverLimitPage);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	expect(page.table().data).toEqual([]);
	await settle(fixture);
	const text = (id: string) => (fixture.nativeElement.querySelector(id) as HTMLElement | null)?.textContent;
	return { fixture, page, cashPaidOverLimit, navigate, text };
}

describe('Cash paid above the limit', () => {
	it('lists every payment with the person, the day’s cash beside the limit, and who answered it', async () => {
		const { page, text } = await open(
			report([
				person(
					[
						payment({
							answer: 'exception',
							exception: 'Paid on a bank holiday',
							answeredBy: 'Meera Pal',
							answeredAt: '2025-06-11T06:00:00.000Z',
							asset: true,
						}),
						payment({ id: 'pe_2', answer: 'not_deductible' }),
					],
					{ pan: 'AAAPA0000A' },
				),
				person([payment(), payment({ answer: 'exception' })]),
			]),
		);
		const { data = [], total } = page.table();
		expect(total).toBe(4);
		expect(data[0]).toMatchObject({
			payee: 'Bose Weavers<br>AAAPA0000A',
			date: '10 Jun 2025',
			dayTotal: '₹1,500.00<br>Limit ₹1,000.00',
			payment: 'PE/25-26/000004<br>Bill B-77<br>Fixed asset',
			amount: '₹1,500.00',
			answer: 'Paid on a bank holiday',
			by: 'Meera Pal<br>11 Jun 2025',
		});
		expect(data[1]).toMatchObject({ payment: 'PE/25-26/000004<br>Bill B-77', answer: 'Not deductible', by: '—' });
		expect(data[2]).toMatchObject({ payee: 'Bose Weavers', answer: 'Not answered' });
		// An exception whose words were not kept says nothing rather than something wrong.
		expect(data[3]?.answer).toBe('');
		expect(new Set(data.map((row) => row.id)).size).toBe(4);
		expect(text('#cash_paid_totals')).toContain('₹1,300.00 / ₹200.00 / ₹0.00');
		expect(text('#cash_paid_totals')).toContain('1 Apr 2025 to 31 Mar 2026');
	});

	it('says what pay, a bonus and an advance were for, and opens each payment where it is kept', async () => {
		const { page, navigate } = await open(
			report([
				person([
					payment(),
					payment({ kind: 'paymentVoucher', id: 'pv_1' }),
					payment({ kind: 'pettyExpense', id: 'px_1', what: 'Tea and <snacks>' }),
					payment({ kind: 'expenseClaim', id: 'cl_1' }),
					payment({ kind: 'payroll', id: '2025-05', number: '', what: '2025-05' }),
					payment({ kind: 'bonus', id: 'bon_1', number: '', what: '2025-26' }),
					payment({ kind: 'staffAdvance', id: 'emp_1', number: '', what: 'Wedding' }),
					payment({ kind: 'staffAdvance', id: 'emp_2', number: '', what: '' }),
				]),
			]),
		);
		const { data = [] } = page.table();
		expect(data.slice(2).map((row) => row.payment)).toEqual([
			'PE/25-26/000004<br>Tea and &lt;snacks&gt;',
			'PE/25-26/000004<br>Bill B-77',
			'Salary for May 2025',
			'Bonus for 2025-26',
			'Staff advance · Wedding',
			'Staff advance',
		]);
		const opened = data.slice(0, 7).map((row) => {
			page.open(row);
			return navigate.mock.lastCall;
		});
		expect(opened).toEqual([
			[['/purchase-entries', 'pe_1'], { queryParams: undefined }],
			[['/accounts/payment-vouchers', 'pv_1'], { queryParams: undefined }],
			[['/cash/petty'], { queryParams: undefined }],
			[['/cash/claims', 'cl_1'], { queryParams: undefined }],
			[['/payroll/runs'], { queryParams: { month: '2025-05' } }],
			// The bonus is on the page of the last month of its year.
			[['/payroll/runs'], { queryParams: { month: '2026-03' } }],
			[['/payroll/advances', 'emp_1'], { queryParams: undefined }],
		]);
	});

	it('reads another year when one offered is picked, and stays on its year for anything else', async () => {
		const { fixture, page, cashPaidOverLimit } = await open(report([]));
		expect(cashPaidOverLimit).toHaveBeenCalledWith(page.year());
		const other = page.years.find((year) => year !== page.year()) as string;
		page.pickYear({ value: other } as never);
		await settle(fixture);
		expect(cashPaidOverLimit).toHaveBeenLastCalledWith(other);
		expect(REPORT_KEYS.cashPaidOverLimit(other)).toContain(other);
		page.pickYear({ value: 'someday' } as never);
		page.pickYear({ value: null } as never);
		expect(page.year()).toBe(other);
	});

	it('says that nobody was paid above it, or that the report could not be read', async () => {
		const none = await open(report([]));
		expect(none.text('#cash_paid_none')).toContain('Nobody, 1 Apr 2025 to 31 Mar 2026');
		const down = await open('down');
		expect(down.fixture.nativeElement.textContent).toContain('Could not be read');
	});
});
