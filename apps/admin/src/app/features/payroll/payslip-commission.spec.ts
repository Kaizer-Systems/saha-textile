import { readFileSync } from 'node:fs';

import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { PayslipPage } from './payslip-page';

/** Sales commission on a payslip (Salesman and commission brief, picture d3) in the admin's own words, and a print refused. */

const en = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Record<string, string>;

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const SALES = {
	saleDays: ['2026-02-02', '2026-03-14'],
	waitDays: [90, 60],
	takenBackPaise: 2_000,
	takenBackFor: { returns: 1, salesmanChanges: 0 },
};
const PAYSLIP = {
	month: '2026-05',
	company: 'K.R. Marketing',
	employeeId: 'e1',
	name: 'Asha Das',
	code: 'E-001',
	location: 'Barasat',
	uan: '',
	daysInMonth: 31,
	paidDays: 31,
	earnings: [{ head: 'basic', paise: 1_800_000 }],
	grossPaise: 1_948_000,
	deductions: [],
	otherEarnings: [{ key: 'sales_commission', name: 'Sales commission', paise: 148_000 }],
	otherDeductions: [],
	reimbursements: [],
	totalDeductionsPaise: 0,
	netPaise: 1_948_000,
	netWords: 'Nineteen thousand four hundred eighty rupees',
	paidTo: null,
	paidOn: null,
	rulesFrom: '2026-04-01',
	schemesFrom: '2026-04-01',
	status: 'posted',
	commissionSales: SALES,
	commissionOnHold: [
		{ month: '2026-06', paise: 166_667 },
		{ month: '2026-07', paise: 24_762 },
	],
	commissionCounts: { tds: true, pfWages: false, bonusWages: false, pt: true, esi: true },
};

function mount(payslip: unknown = PAYSLIP, pdf = vi.fn(() => of(new Blob(['%PDF'])) as unknown)) {
	TestBed.resetTestingModule();
	const showError = vi.fn();
	TestBed.configureTestingModule({
		imports: [
			PayslipPage,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: PayrollGateway, useValue: { payslip: () => of(payslip), payslipsPdf: pdf } },
			{ provide: NotificationService, useValue: { showError } },
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap({ month: '2026-05', employeeId: 'e1' })) },
			},
		],
	});
	const fixture = TestBed.createComponent(PayslipPage);
	fixture.detectChanges();
	const words = (selector: string) =>
		((fixture.nativeElement as HTMLElement).querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
	return { fixture, page: fixture.componentInstance, words, showError };
}

describe('Sales commission on a payslip (picture d3)', () => {
	it('names the sales it was earned on, what was taken back, what is still on hold and how it counts', async () => {
		const { fixture, words } = mount();
		await settle(fixture);
		expect(words('#payslip_commission_sales')).toBe(
			'Sales of 2 Feb and 14 Mar (paid after 90 and 60 days), less ₹20.00 taken back for a return',
		);
		expect(words('#payslip_commission_hold')).toBe(
			'Sales commission on hold for later months: ₹1,666.67 (June 2026), ₹247.62 (July 2026). ' +
				'Commission is salary: TDS is worked on it with the rest; it is not counted in PF wages or bonus wages.',
		);
	});

	it('names up to three sale days and waits, and reads more as first to last', () => {
		const { page } = mount();
		const none = { takenBackPaise: 0, takenBackFor: { returns: 0, salesmanChanges: 0 } };
		expect(page.salesWords({ ...none, saleDays: ['2026-02-02'], waitDays: [] })).toBe('Sales of 2 Feb');
		expect(
			page.salesWords({ ...none, saleDays: ['2026-02-02', '2026-03-14', '2026-03-20'], waitDays: [90, 60, 45] }),
		).toBe('Sales of 2 Feb, 14 Mar and 20 Mar (paid after 90, 60 and 45 days)');
		expect(
			page.salesWords({
				...none,
				saleDays: ['2026-02-02', '2026-03-14', '2026-03-20', '2026-04-01'],
				// Each wait once, in the order of the sales; the range reads shortest to longest.
				waitDays: [90, 60, 45, 120],
			}),
		).toBe('Sales from 2 Feb to 1 Apr (paid after 45 to 120 days)');
	});

	it('says why commission was taken back, alone when no sale stands behind the line', () => {
		const { page } = mount();
		const taken = (returns: number, salesmanChanges: number) =>
			page.salesWords({
				saleDays: [],
				waitDays: [],
				takenBackPaise: 5_000,
				takenBackFor: { returns, salesmanChanges },
			});
		expect(taken(1, 0)).toBe('less ₹50.00 taken back for a return');
		expect(taken(3, 0)).toBe('less ₹50.00 taken back for 3 returns');
		expect(taken(0, 1)).toBe('less ₹50.00 taken back for a changed salesman');
		expect(taken(2, 1)).toBe('less ₹50.00 taken back for returns and changed salesmen');
	});

	it('says how the run’s rules counted it for TDS, PF wages and bonus wages', () => {
		const { page } = mount();
		const counted = (over: Record<string, boolean>) =>
			page.countsWords({ ...PAYSLIP.commissionCounts, ...over } as never);
		expect(counted({ pfWages: true })).toContain('it is counted in PF wages, not in bonus wages');
		expect(counted({ bonusWages: true })).toContain('it is counted in bonus wages, not in PF wages');
		expect(counted({ pfWages: true, bonusWages: true })).toContain('it is counted in PF wages and bonus wages');
		expect(counted({ tds: false })).toContain('no TDS is worked on it');
	});

	it('shows no note without commission, and only what is on hold on a payslip kept before the rules were', async () => {
		const plain = mount({
			...PAYSLIP,
			otherEarnings: [],
			commissionSales: undefined,
			commissionOnHold: undefined,
			commissionCounts: undefined,
		});
		await settle(plain.fixture);
		expect(plain.words('#payslip_commission_hold')).toBe('');
		const held = mount({ ...PAYSLIP, commissionCounts: undefined });
		await settle(held.fixture);
		expect(held.words('#payslip_commission_hold')).toBe(
			'Sales commission on hold for later months: ₹1,666.67 (June 2026), ₹247.62 (July 2026).',
		);
	});
});

describe('a payslip that cannot be printed', () => {
	it('names the refusal, and says it did not go through for anything else', async () => {
		const refusal = throwError(() => ({ error: { message: 'payroll_run_not_found' } }));
		const known = mount(
			PAYSLIP,
			vi.fn(() => refusal),
		);
		await known.page.print();
		expect(known.showError).toHaveBeenCalledWith(en['payroll_problem_payroll_run_not_found']);
		const other = mount(
			PAYSLIP,
			vi.fn(() => throwError(() => new Error('offline'))),
		);
		await other.page.print();
		expect(other.showError).toHaveBeenCalledWith(en['payroll_problem_failed']);
	});
});
