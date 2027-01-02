import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { refusedOnce } from '@core/lists/too-many-calls.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { BusinessPage } from './business-page';

/** A business's statements through the Export menu (brief 25 EX1): as a customer, and as a supplier. */

const settle = async () => {
	for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const BUSINESS = {
	id: 'biz_1',
	tradeName: '',
	legalName: 'Nadia Weavers Co-op',
	roles: { customer: { zoneId: null }, supplier: {} },
};
const LEDGER = {
	closingINR: 1_500,
	total: 2,
	rows: [
		{
			id: 'led_1',
			at: '2026-11-02T06:00:00.000Z',
			kind: 'invoice',
			documentNumber: 'INV/26-27/000101',
			amountINR: 2_000,
			balanceINR: 2_000,
			dueOn: '2026-12-02',
		},
		{
			id: 'led_2',
			at: '2026-11-10T06:00:00.000Z',
			kind: 'receipt',
			documentNumber: null,
			amountINR: -500,
			balanceINR: 1_500,
		},
	],
};
const SUMMARY = {
	supplier: { shortName: '', legalName: 'Nadia Weavers Co-op' },
	statement: [
		{
			date: '2026-11-01',
			documentNumber: 'PE/26-27/00031',
			details: 'Sarees',
			billINR: 40_000,
			paidOrCreditedINR: 0,
			balanceINR: 40_000,
		},
	],
};

function mount(options: { business?: unknown; ledger?: unknown; summary?: unknown } = {}) {
	TestBed.resetTestingModule();
	const businesses = {
		get: vi.fn(() => (options.business === null ? NEVER : of(options.business ?? BUSINESS))),
		ledger: vi.fn(() => of(options.ledger ?? LEDGER)),
		zones: vi.fn(() => of([])),
		balances: vi.fn(() => of({ theyOweUsINR: 1_500, weOweThemINR: 40_000 })),
	};
	const purchasing = { supplierSummary: vi.fn(() => of(options.summary ?? SUMMARY)) };
	TestBed.configureTestingModule({
		imports: [
			BusinessPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'biz_1' })) } },
			{ provide: BusinessesGateway, useValue: businesses },
			{ provide: PurchasingGateway, useValue: purchasing },
			{
				provide: PartyOpeningsGateway,
				useValue: { accountMoney: () => of({ unspentINR: 0, papers: [] }) },
			},
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: () => ['business.settle'] } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
		],
	});
	TestBed.overrideComponent(BusinessPage, { set: { template: '' } });
	const fixture = TestBed.createComponent(BusinessPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, businesses };
}

describe('a business’s statement as a customer, for the Export menu (EX1)', () => {
	it('gives each line its day, document (or kind), debit or credit, balance and due day, named for the business', async () => {
		const { page } = mount();
		await settle();
		expect(await page.statementSource()).toEqual({
			fileName: 'Nadia-Weavers-Co-op-statement',
			title: 'Nadia Weavers Co-op',
			header: [
				'biz_col_date',
				'biz_col_document',
				'biz_col_debit',
				'biz_col_credit',
				'biz_col_balance',
				'biz_col_due',
			],
			rows: [
				['2026-11-02', 'INV/26-27/000101', 2_000, null, 2_000, '2026-12-02'],
				['2026-11-10', 'receipt', null, 500, 1_500, null],
			],
			days: ['2026-11-02', '2026-11-10'],
			balance: { column: 4, words: 1 },
			kinds: { 2: 'money', 3: 'money', 4: 'money' },
			area: 'accounts',
		});
	});

	it('names a set-off in words, and gives a line recorded after midnight its day in India', async () => {
		const row = {
			kind: 'setOff',
			side: 'receivable',
			documentNumber: 'JV/26-27/000070',
			dueOn: null,
			agreement: null,
		};
		const rows = [{ ...row, id: 'led_3', at: '2026-11-10T20:00:00.000Z', amountINR: -500, balanceINR: 1_500 }];
		const { page } = mount({ ledger: { closingINR: 1_500, total: 1, rows } });
		await settle();
		expect((await page.statementSource())?.rows).toEqual([
			['2026-11-11', 'biz_setoff_row_customer', null, 500, 1_500, null],
		]);
		const written: Blob[] = [];
		vi.stubGlobal('URL', {
			createObjectURL: (blob: Blob) => (written.push(blob), 'blob:1'),
			revokeObjectURL: vi.fn(),
		});
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
		page.exportStatement();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		expect((await (written[0] as Blob).text()).split('\n')[1]).toBe(
			'"2026-11-11","biz_setoff_row_customer","","500","1500",""',
		);
	});

	it('uses the trade name when there is one, and has nothing to export before the business is read or when it only supplies us', async () => {
		const named = mount({ business: { ...BUSINESS, tradeName: 'Nadia Weaves' } });
		await settle();
		expect((await named.page.statementSource())?.title).toBe('Nadia Weaves');
		const unread = mount({ business: null });
		expect(await unread.page.statementSource()).toBeNull();
		const supplierOnly = mount({ business: { ...BUSINESS, roles: { supplier: {} } } });
		await settle();
		expect(await supplierOnly.page.statementSource()).toBeNull();
	});

	it('holds every entry of the account, each with the balance after it, however many pages they take', async () => {
		const { page, businesses } = mount();
		await settle();
		const entries = Array.from({ length: 430 }, (_, i) => ({
			id: `led_${i}`,
			at: '2026-11-02T06:00:00.000Z',
			kind: 'invoice',
			documentNumber: `INV/26-27/${i}`,
			amountINR: 10,
			balanceINR: (i + 1) * 10,
		}));
		businesses.ledger.mockImplementation(((_id: string, q: { page: number; pageSize: number }) =>
			of({
				total: entries.length,
				rows: entries.slice((q.page - 1) * q.pageSize, q.page * q.pageSize),
			})) as never);
		const rows = (await page.statementSource())?.rows ?? [];
		expect(rows).toHaveLength(430);
		expect([rows[0]?.[4], rows.at(-1)?.[4]]).toEqual([10, 4_300]);
		expect(businesses.ledger).toHaveBeenLastCalledWith('biz_1', { side: 'receivable', page: 3, pageSize: 200 });
	});

	it('waits out too many calls', async () => {
		const { page, businesses } = mount();
		await settle();
		const read = (_id: string, q: { page: number; pageSize: number }) =>
			of({ total: 2, rows: [{ ...LEDGER.rows[0], id: `led_${q.page}`, balanceINR: q.page }] });
		businesses.ledger.mockImplementation(
			refusedOnce((_id, q) => q.pageSize === 200 && q.page === 2, read) as never,
		);
		expect((await page.statementSource())?.rows).toHaveLength(2);
		expect(businesses.ledger.mock.calls.slice(-3)).toEqual(
			[1, 2, 2].map((n) => ['biz_1', { side: 'receivable', page: n, pageSize: 200 }]),
		);
	});
});

describe('a business’s statement as a supplier, for the Export menu (EX1)', () => {
	it('is what the supplier statement’s CSV writes, under the supplier’s name, once its tab is open', async () => {
		const { page } = mount();
		await settle();
		expect(page.supplierStatementSource()).toBeNull();
		page.tab.set('supplier');
		await settle();
		expect(page.supplierStatementSource()).toEqual({
			fileName: 'statement-nadia-weavers-co-op.csv',
			title: 'Nadia Weavers Co-op',
			header: ['date', 'document', 'details', 'bill_amount', 'paid_or_credited', 'balance'],
			rows: [[expect.any(String), 'PE/26-27/00031', 'Sarees', 40_000, null, 40_000]],
			days: ['2026-11-01'],
			balance: { column: 5, words: 2 },
			area: 'accounts',
		});
	});

	it('uses the supplier’s short name when there is one', async () => {
		const { page } = mount({
			summary: { ...SUMMARY, supplier: { shortName: 'Nadia', legalName: 'Nadia Weavers Co-op' } },
		});
		page.tab.set('supplier');
		await settle();
		expect(page.supplierStatementSource()?.title).toBe('Nadia');
	});
});

describe('the business account’s Wallet tab (wallet brief W21)', () => {
	it('shows the business account’s own wallet, and none before the business is read', async () => {
		const { page } = mount();
		await settle();
		expect(page.walletOwner()).toEqual({ kind: 'business', id: 'biz_1' });
		expect(mount({ business: null }).page.walletOwner()).toBeNull();
	});
});
