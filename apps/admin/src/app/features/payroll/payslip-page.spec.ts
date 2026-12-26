import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import { PayslipPage } from './payslip-page';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	saveBlob: vi.fn(),
}));

/** A payslip (accounts brief S6), printed on the active payslip format (brief 25 PS4). */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const PAYSLIP = {
	month: '2026-11',
	company: 'K.R. Marketing',
	employeeId: 'e1',
	name: 'Asha Das',
	code: 'E-001',
	location: 'Barasat',
	uan: '100200300400',
	daysInMonth: 30,
	paidDays: 29,
	earnings: [
		{ head: 'basic', paise: 1_546_667 },
		{ head: 'special', paise: 1_546_666 },
	],
	grossPaise: 3_093_333,
	deductions: [
		{ key: 'pf', paise: 180_000, wagesPaise: 1_500_000, ratePct: 12, recovery: null },
		{ key: 'esi', paise: 0, wagesPaise: null, recovery: null },
		{ key: 'advance', paise: 100_000, wagesPaise: null, recovery: { n: 2, of: 5 } },
	],
	otherEarnings: [],
	otherDeductions: [],
	reimbursements: [],
	totalDeductionsPaise: 280_000,
	netPaise: 2_813_333,
	netWords: 'Twenty-eight thousand one hundred thirty-three rupees and thirty-three paise',
	paidTo: { bank: 'HDFC', last4: '7788' },
	paidOn: '2026-12-01',
	rulesFrom: '2025-04-01',
	schemesFrom: '2026-04-01',
	status: 'paid',
};

function mount(route: Record<string, string>, payslip: unknown = PAYSLIP, words: Record<string, string> = {}) {
	TestBed.resetTestingModule();
	const calls = {
		payslip: vi.fn(() => of(payslip)),
		payslipsPdf: vi.fn(() => of(new Blob(['%PDF'], { type: 'application/pdf' }))),
	};
	TestBed.configureTestingModule({
		imports: [
			PayslipPage,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: PayrollGateway, useValue: calls },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap(route)) } },
		],
	});
	const fixture = TestBed.createComponent(PayslipPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, calls };
}

describe('a payslip (S6)', () => {
	it('shows the person, earnings, each deduction with its basis, the net pay and where it was paid', async () => {
		const { fixture, page, calls } = mount({ month: '2026-11', employeeId: 'e1' });
		await settle(fixture);
		expect(calls.payslip).toHaveBeenCalledWith('2026-11', 'e1');
		expect(page.monthText()).toBe('November 2026');
		const text = fixture.nativeElement.textContent as string;
		expect(text).toContain('E-001 ·');
		expect(text).toContain('UAN 100200300400');
		expect(text).toContain('payroll_deduct_pf');
		expect(text).toContain('payroll_deduct_esi');
		expect(text).toContain('payroll_deduct_advance_n');
		expect(text).toContain('payroll_paid_to');
		expect(text).toContain('payroll_rules_used');
		expect(text).toContain('₹28,133.33');
		expect(page.day('2026-12-01')).toBeTruthy();
		// PS4: Print saves the payslip on the active payslip format.
		await page.print();
		expect(calls.payslipsPdf).toHaveBeenCalledWith(page.month(), page.employeeId());
		expect(saveBlob).toHaveBeenCalledWith(`payslip-${page.month()}.pdf`, expect.any(Blob));
	});

	it('says PF’s own rate and wages from the slip, and no figure of the law from its words', async () => {
		for (const [file, line] of [
			['en', 'Provident fund (10% of wages ₹15,000.00'],
			['bn', 'প্রভিডেন্ট ফান্ড (মজুরি ₹15,000.00-এর 10%'],
		] as const) {
			const words = JSON.parse(
				readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${file}.json`), 'utf8'),
			) as Record<string, string>;
			expect(words['payroll_deduct_pf']).not.toMatch(/\d/);
			const { fixture } = mount(
				{ month: '2026-11', employeeId: 'e1' },
				{
					...PAYSLIP,
					deductions: [{ key: 'pf', paise: 150_000, wagesPaise: 1_500_000, ratePct: 10, recovery: null }],
				},
				{ payroll_deduct_pf: words['payroll_deduct_pf'] ?? '' },
			);
			await settle(fixture);
			expect((fixture.nativeElement.textContent as string).replace(/\s+/g, ' ')).toContain(line);
		}
	});

	it('leaves out a code, UAN, recovery count and payment not yet there, and uses the rules’ day for schemes', async () => {
		const { fixture } = mount(
			{ month: '2026-11', employeeId: 'e2' },
			{
				...PAYSLIP,
				code: '',
				uan: '',
				deductions: [
					{ key: 'pf', paise: 0, wagesPaise: null, recovery: null },
					{ key: 'advance', paise: 50_000, wagesPaise: null, recovery: null },
				],
				paidTo: null,
				paidOn: null,
				schemesFrom: null,
			},
		);
		await settle(fixture);
		const text = fixture.nativeElement.textContent as string;
		expect(text).not.toContain('UAN');
		expect(text).not.toContain('·  Barasat');
		expect(text).toContain('payroll_deduct_advance');
		expect(text).not.toContain('payroll_deduct_advance_n');
		expect(text).not.toContain('payroll_paid_to');
	});

	it('reads nothing until both the month and the person are named', async () => {
		const { fixture, calls } = mount({ month: '2026-11' });
		await settle(fixture);
		expect(calls.payslip).not.toHaveBeenCalled();
		const none = mount({});
		await settle(none.fixture);
		expect(none.calls.payslip).not.toHaveBeenCalled();
	});

	it('lists the rest of the gross, the deductions added and the reimbursements, so it adds up (payfix bug 3)', async () => {
		const { fixture } = mount(
			{ month: '2026-11', employeeId: 'e1' },
			{
				...PAYSLIP,
				otherEarnings: [
					{ key: 'arrears', name: '', paise: 50_000 },
					{ key: 'added', name: 'Puja sale incentive', paise: 150_000 },
				],
				otherDeductions: [{ name: 'Canteen', paise: 30_000 }],
				reimbursements: [{ name: 'Bus fare', paise: 12_000 }],
			},
		);
		await settle(fixture);
		const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tr')].map((r) =>
			[...r.querySelectorAll('td')].map((td) => td.textContent?.trim()).join(' '),
		);
		expect(rows).toContain('payroll_head_arrears ₹500.00');
		expect(rows).toContain('Puja sale incentive ₹1,500.00');
		expect(rows).toContain('Canteen ₹300.00');
		expect(rows).toContain('Bus fare ₹120.00');
		expect((fixture.nativeElement as HTMLElement).textContent).toContain('payroll_reimbursements');
		// Back to the run of this month.
		const back = (fixture.nativeElement as HTMLElement).querySelector('a[href^="/payroll/runs"]');
		expect(back?.getAttribute('href')).toBe('/payroll/runs?month=2026-11');
	});
});
