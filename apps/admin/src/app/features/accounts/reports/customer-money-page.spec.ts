import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { downloadCsv } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import { CustomerMoneyPage } from './customer-money-page';

import type { CustomerMoneyReport } from '@saha-textile/contracts';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	downloadCsv: vi.fn(),
}));

/** "Customer money we hold" (Order to Invoice brief, picture 20). */
const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

/** The two ledgers as the company's own chart names them. */
const LEDGERS = {
	advances: { name: 'Customer advances', group: 'Current liabilities' },
	wallet: { name: 'Store wallet', group: 'Other liabilities' },
};
const report = (over: Partial<CustomerMoneyReport> = {}): CustomerMoneyReport => ({
	asAt: '2026-12-22',
	rows: [
		{
			partyId: 'cus_ananya',
			kind: 'customer',
			name: 'Ananya Sen',
			paidNotInvoiced: 0,
			paidOrders: [],
			held: 210_000,
			heldOrders: [{ orderId: 'ord_a', orderNumber: 'ST-2612-257560', since: '2026-12-22T00:44:00.000Z' }],
			wallet: 0,
			total: 210_000,
		},
		{
			partyId: 'biz_kaberi',
			kind: 'business',
			name: 'Kaberi Dutta',
			paidNotInvoiced: 315_000,
			paidOrders: [{ orderId: 'ord_k', orderNumber: 'ST-2612-532001', since: null }],
			held: 50_000,
			heldOrders: [{ orderId: 'ord_old', orderNumber: 'ST-2611-000001', since: null }],
			wallet: 75_000,
			total: 440_000,
		},
	],
	totals: { paidNotInvoiced: 315_000, held: 260_000, wallet: 75_000, total: 650_000 },
	books: { advances: 575_000, wallet: 75_000, tied: true, ledgers: LEDGERS },
	...over,
});

function mount(customerMoney: () => unknown) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CustomerMoneyPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			provideHttpClient(),
			provideHttpClientTesting(),
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: ReportsGateway, useValue: { customerMoney: vi.fn(customerMoney) } },
		],
	});
	const fixture = TestBed.createComponent(CustomerMoneyPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
}

describe('the Customer money we hold page', () => {
	it('lists each customer with their orders and since when, narrows by name, and ties the totals to the books', async () => {
		const { fixture, page, el } = mount(() => of(report()));
		await settle(fixture);
		expect(el.querySelectorAll('tbody tr')).toHaveLength(3);
		expect(el.textContent).toContain('ST-2612-532001');
		expect(page.booksLine()).toMatchObject({
			key: 'cm_books_tied',
			params: { advancesName: 'Customer advances', advancesGroup: 'Current liabilities', advances: '₹5,750.00' },
		});
		// "22 Dec" in the report's own year, the year named for an older day.
		expect([page.since('2026-12-22', '2026-12-22'), page.since('2025-12-22', '2026-12-22')]).toEqual([
			'22 Dec',
			'22 Dec 2025',
		]);
		expect(page.link({ kind: 'customer', partyId: 'cus_1' })).toEqual(['/customer/edit', 'cus_1']);
		expect(page.link({ kind: 'business', partyId: 'biz_1' })).toEqual(['/businesses', 'biz_1']);
		expect(page.link({ kind: 'guest', partyId: 'ord_9' })).toEqual(['/order/details', 'ord_9']);
		page.q.set('kaberi');
		fixture.detectChanges();
		expect(page.rows().map((row) => row.name)).toEqual(['Kaberi Dutta']);
		page.q.set('nobody');
		fixture.detectChanges();
		expect(el.textContent).toContain('cm_none');
	});

	it('says when the server finds other money in the books, or none set up, and nothing before the report comes', async () => {
		const differ = mount(() => of(report({ books: { advances: 1, wallet: 75_000, tied: false } })));
		expect([differ.page.booksLine(), differ.page.rows()]).toEqual([null, []]);
		await settle(differ.fixture);
		expect(differ.page.booksLine()).toMatchObject({
			key: 'cm_books_differ',
			params: {
				advancesName: '',
				advancesGroup: '',
				walletPart: expect.stringContaining('cm_books_wallet_none'),
			},
		});
		// No wallet ledger until a wallet is first used.
		const unused = { advances: 575_000, wallet: 0, tied: true, ledgers: { ...LEDGERS, wallet: null } };
		const wallet = mount(() => of(report({ books: unused })));
		await settle(wallet.fixture);
		expect(wallet.page.booksLine()?.params).toMatchObject({
			walletPart: expect.stringContaining('cm_books_wallet_none'),
		});
		const none = mount(() => of(report({ books: null })));
		await settle(none.fixture);
		expect(none.page.booksLine()).toEqual({ key: 'cm_books_none', params: {} });
		const broken = mount(() => throwError(() => new Error('down')));
		await settle(broken.fixture);
		expect(broken.el.textContent).toContain('statement_problem');
	});

	it('downloads the table with its total row, in rupees', async () => {
		const { fixture, page } = mount(() => of(report()));
		await settle(fixture);
		const r = page.report.data() as CustomerMoneyReport;
		page.download(r);
		expect(downloadCsv).toHaveBeenCalledWith(
			'customer-money_2026-12-22.csv',
			['cm_customer', 'cm_paid_not_invoiced', 'cm_held', 'cm_wallet', 'total'],
			[
				['Ananya Sen', 0, 2_100, 0, 2_100],
				['Kaberi Dutta', 3_150, 500, 750, 4_400],
				['total', 3_150, 2_600, 750, 6_500],
			],
			{ total: { sums: [1, 2, 3, 4] } },
		);
		expect(page.exportSource(r)()).toBeTruthy();
	});
});
