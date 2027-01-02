// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import {
	TODAY,
	figure,
	list,
	openPage,
	saysNoneOnlyWhenRead,
	showsFiguresOnlyWhenRead,
} from '@shared/ui/read-failed/read-failed.testing';

import { AccountsListPage } from './accounts-list-page';
import { AssetsRegisterPage } from './assets/assets-register';
import { RecurringPage } from './assets/recurring-page';
import { BankPage } from './banks/bank-page';
import { BanksListPage } from './banks/banks-list';
import { LinkPopup } from './banks/link-popup';
import { ReconcilePage } from './banks/reconcile-page';
import { BooksImportPage } from './books-import-page';
import { ChartOfAccountsPage } from './chart-of-accounts';
import { EDocListPage } from './edoc-list';
import { GovCorrectionsListPage } from './gov-corrections/gov-corrections-list';
import { GstByMonthPage } from './gst/gst-by-month-page';
import { GstReturnsPage } from './gst/gst-returns-page';
import { KeyedLatePage } from './keyed-late-page';
import { OldDaysPage } from './old-days-page';
import { PaymentVouchersListPage } from './payment-vouchers-list';
import { AuditPage } from './reports/audit-page';
import { TrialBalancePage } from './reports/trial-balance-page';
import { SelfInvoicePage } from './self-invoice-page';
import { SelfInvoicesListPage } from './self-invoices-list';
import { SettlementsPage } from './settlements/settlements-page';
import { TdsPayablePage } from './tds-payable-page';
import { VouchersListPage } from './vouchers-list';

/** The books' lists say "none" only after an answer: a voucher or a payment that couldn't be read is no reason to enter it again. */
const invoice = {
	id: 'one',
	number: 'SI/26-27/000002',
	status: 'issued',
	version: 1,
	supplierId: 'sup_1',
	supplierName: 'Bose Properties',
	supplierBillNumber: null,
	rule: { name: 'Rent of the shop', code: '997212', templateCode: 'RS-RCM', templateVersion: 1 },
	forMonth: '2026-11',
	receivedOn: '2026-11-01',
	date: '2026-11-21',
	taxOn: '2026-11-21',
	taxableINR: 60_000,
	taxINR: 10_800,
	paidINR: 0,
	late: false,
	cancelReason: null,
	attachments: [],
};
const quarters = {
	...TODAY,
	'accounts/tds/quarters': [{ quarter: '2026-Q3', from: '2026-10-01', to: '2026-12-31', current: true }],
};
const year = {
	...TODAY,
	'accounts/gst/annual/years': { current: { year: '2026-27', from: '2026-04-01', to: '2027-03-31' }, years: [] },
	'company/registrations': [{ id: 'reg_1', gstin: '19ABCDE1234F1Z5', stateCode: '19', active: true }],
};
const line = { id: 'l1', date: '2026-12-01', description: 'NEFT', inPaise: 0, outPaise: 100 };
const openLink = (page: LinkPopup) => page.start({ bankAccountId: 'bank_1', line, suggested: null });

saysNoneOnlyWhenRead([
	list({
		name: 'the payments of a self-invoice',
		read: 'accounts/self-invoices/one/payment-vouchers',
		none: 'si_no_payments',
		type: SelfInvoicePage,
		answers: { 'accounts/self-invoices/one': invoice },
	}),
	list({
		name: 'the self-invoices',
		read: 'accounts/self-invoices',
		none: 'si_list_empty',
		type: SelfInvoicesListPage,
	}),
	list({
		name: 'the payment vouchers',
		read: 'accounts/payment-vouchers',
		none: 'pv_list_empty',
		type: PaymentVouchersListPage,
	}),
	list({
		name: 'the vouchers',
		read: 'accounts/vouchers',
		none: 'accounts_no_vouchers',
		type: VouchersListPage,
		open: (page) => page.tab.set('posted'),
	}),
	list({
		name: 'the drafts of vouchers',
		read: 'accounts/vouchers/drafts',
		none: 'accounts_no_drafts',
		type: VouchersListPage,
		open: (page) => page.tab.set('drafts'),
	}),
	list({
		name: 'the day book',
		read: 'accounts/day-book',
		none: 'no_records_found',
		type: AccountsListPage,
		with: { data: { list: 'dayBook' } },
	}),
	list({
		name: 'the vouchers keyed late',
		read: 'accounts/keyed-late',
		none: 'no_records_found',
		type: KeyedLatePage,
	}),
	list({ name: 'the entries of old days', read: 'accounts/old-days', none: 'old_days_none', type: OldDaysPage }),
	list({
		name: 'the imports into the books',
		read: 'accounts/import',
		none: 'import_none',
		type: BooksImportPage,
		answers: TODAY,
	}),
	list({
		name: 'the e-invoices',
		read: 'edocs/documents',
		none: 'edoc_list_empty',
		type: EDocListPage,
		with: { data: { kind: 'eInvoice' } },
	}),
	list({
		name: 'the corrections of the government',
		read: 'accounts/gov-corrections',
		none: 'govc_list_empty',
		type: GovCorrectionsListPage,
	}),
	list({
		name: 'the settlements',
		read: 'accounts/settlements',
		none: 'stl_empty',
		type: SettlementsPage,
		answers: TODAY,
	}),
	list({
		name: 'the invoices for fees',
		read: 'accounts/fee-invoices',
		none: 'fee_none',
		type: SettlementsPage,
		answers: TODAY,
		open: (page) => page.feeView.set(true),
	}),
	list({
		name: 'the assets',
		read: 'accounts/assets',
		none: 'assets_none',
		type: AssetsRegisterPage,
		answers: TODAY,
	}),
	list({
		name: 'the entries that come back',
		read: 'accounts/assets/recurring',
		none: 'recurring_none',
		type: RecurringPage,
	}),
	list({ name: 'the bank accounts', read: 'accounts/banks', none: 'no_records_found', type: BanksListPage }),
	list({
		name: 'the lines of a bank account',
		read: 'accounts/banks/one/lines',
		none: 'bank_lines_empty',
		type: BankPage,
	}),
	list({
		name: 'the lines to match',
		read: 'accounts/banks/one/reconcile',
		none: 'bank_rec_empty',
		type: ReconcilePage,
	}),
	list({
		name: 'the entries a bank line can pay',
		read: 'accounts/banks/bank_1/reconcile/entries',
		none: 'bank_link_none',
		type: LinkPopup,
		open: openLink,
	}),
	list({
		name: 'the TDS taken in a quarter',
		read: 'accounts/tds/26q',
		none: 'tds_26q_none',
		type: TdsPayablePage,
		answers: quarters,
	}),
	list({
		name: 'the TDS taken from us',
		read: 'accounts/tds/receivable',
		none: 'tds_receivable_none',
		type: TdsPayablePage,
		answers: quarters,
	}),
	list({
		name: 'the GST by month',
		read: 'accounts/gst/by-month',
		none: 'gst_by_month_none',
		type: GstByMonthPage,
		answers: year,
	}),
	list({
		name: 'the GST returns',
		read: 'accounts/gst/returns/calendar',
		none: 'gst_empty',
		failed: 'gst_problem_calendar',
		type: GstReturnsPage,
		answers: year,
	}),
	list({
		name: 'the GST returns, their GSTINs',
		read: 'company/registrations',
		none: 'gst_empty',
		type: GstReturnsPage,
	}),
	list({
		name: 'the GST by month, its GSTINs',
		read: 'company/registrations',
		none: 'gst_by_month_none',
		type: GstByMonthPage,
		answers: TODAY,
	}),
]);

/** A balance, a count and a file to download are figures of the books: a nought is one of them only after an answer. */
const chart = {
	groups: [{ id: 'g1', name: 'Bank accounts', parentId: null, order: 1 }],
	ledgers: ['HDFC Bank', 'State Bank'].map((name, i) => ({ id: `l${i + 1}`, name, groupId: 'g1', active: true })),
};
const balanceOf = (row: number) => `tbody tr:nth-child(${row}) td:nth-child(2)`;

showsFiguresOnlyWhenRead([
	figure({
		name: 'the balances of the chart of accounts',
		read: 'accounts/balances',
		says: {
			[balanceOf(1)]: ['—', '₹125.00 Dr'],
			[balanceOf(2)]: ['—', '₹125.00 Dr'],
			[balanceOf(3)]: ['—', '₹0.00'],
		},
		type: ChartOfAccountsPage,
		answers: { 'accounts/chart': chart, 'accounts/balances': { l1: 12_500 } },
	}),
	figure({
		name: 'the period above the credit notes',
		read: 'accounts/lists/creditNotes',
		says: { '#al_totals': ['al_totals_credit_notes — — —', 'al_totals_credit_notes ₹1,000 ₹50 1'] },
		type: AccountsListPage,
		with: { data: { list: 'creditNotes' } },
		answers: {
			'accounts/lists/creditNotes': {
				items: [],
				total: 0,
				counts: {},
				totals: { taxableINR: 1_000, taxINR: 50, count: 1 },
			},
		},
	}),
	figure({
		name: 'a period without a credit note',
		read: 'accounts/lists/creditNotes',
		says: { '#al_totals': ['al_totals_credit_notes — — —', 'al_totals_credit_notes ₹0 ₹0 0'] },
		type: AccountsListPage,
		with: { data: { list: 'creditNotes' } },
		answers: { 'accounts/lists/creditNotes': { items: [], total: 0, counts: {}, totals: {} } },
	}),
	figure({
		name: 'the trial balance as a file, its balances',
		read: 'accounts/trial-balance',
		waits: ['#tb_export button'],
		type: TrialBalancePage,
		answers: { ...TODAY, 'accounts/chart': chart, 'accounts/trial-balance': { balances: { l1: 12_500 } } },
	}),
	figure({
		name: 'the trial balance as a file, its accounts',
		read: 'accounts/chart',
		waits: ['#tb_export button'],
		type: TrialBalancePage,
		answers: { ...TODAY, 'accounts/chart': chart, 'accounts/trial-balance': { balances: { l1: 12_500 } } },
	}),
	figure({
		name: 'the lines to match and the sure ones',
		read: 'accounts/banks/one/reconcile',
		says: {
			'#bank_accept_sure': ['bank_accept_sure —', 'bank_accept_sure 0'],
			'#bank_rec_tab_suggested': ['bank_rec_tab_suggested', 'bank_rec_tab_suggested 2'],
			'#bank_rec_tab_accepted': ['bank_rec_tab_accepted', 'bank_rec_tab_accepted 0'],
		},
		type: ReconcilePage,
		answers: { 'accounts/banks/one/reconcile': { items: [], counts: { suggested: 2 }, sure: 0 } },
	}),
	figure({
		name: 'the GST returns',
		read: 'accounts/gst/returns/calendar',
		says: {
			'#gst_chip_due': ['gst_chip_due', 'gst_chip_due 3'],
			'#gst_chip_all': ['gst_chip_all', 'gst_chip_all 0'],
		},
		type: GstReturnsPage,
		answers: { ...year, 'accounts/gst/returns/calendar': { rows: [], counts: { due: 3 } } },
	}),
	figure({
		name: 'the corrections of the government',
		read: 'accounts/gov-corrections',
		says: {
			'#govc_chip_open': ['govc_chip_open', 'govc_chip_open 1'],
			'#govc_chip_all': ['govc_chip_all', 'govc_chip_all 0'],
		},
		type: GovCorrectionsListPage,
		answers: { 'accounts/gov-corrections': { items: [], total: 0, counts: { open: 1 } } },
	}),
	figure({
		name: 'the settlements',
		read: 'accounts/settlements',
		says: {
			'#stl_tab_gateway': ['stl_tab_gateway', 'stl_tab_gateway 4'],
			'#stl_tab_cod': ['stl_tab_cod', 'stl_tab_cod 0'],
			'#stl_differences': ['stl_differences', 'stl_differences 0'],
		},
		type: SettlementsPage,
		answers: {
			...TODAY,
			'accounts/settlements': { items: [], counts: { gateway: 4 }, differences: 0, unsettled: [] },
		},
	}),
	figure({
		name: 'the self-invoices',
		read: 'accounts/self-invoices',
		says: {
			'#si_chip_unpaid': ['si_chip_unpaid', 'si_chip_unpaid 2'],
			'#si_chip_all': ['si_chip_all', 'si_chip_all 0'],
		},
		type: SelfInvoicesListPage,
		answers: { 'accounts/self-invoices': { items: [], total: 0, counts: { unpaid: 2 } } },
	}),
	figure({
		name: 'the payment vouchers',
		read: 'accounts/payment-vouchers',
		says: {
			'#pv_chip_cancelled': ['pv_chip_cancelled', 'pv_chip_cancelled 1'],
			'#pv_chip_all': ['pv_chip_all', 'pv_chip_all 0'],
		},
		type: PaymentVouchersListPage,
		answers: { 'accounts/payment-vouchers': { items: [], total: 0, counts: { cancelled: 1 } } },
	}),
	figure({
		name: 'the changes of the audit report',
		read: 'accounts/reports/audit',
		says: {
			'#audit_chip_all': ['audit_chip_all', 'audit_chip_all 6'],
			'#audit_chip_unlocks': ['audit_chip_unlocks', 'audit_chip_unlocks 0'],
		},
		type: AuditPage,
		answers: { ...TODAY, 'accounts/reports/audit': { rows: [], total: 6, counts: { all: 6 } } },
	}),
	figure({
		name: 'the entries keyed late',
		read: 'accounts/keyed-late',
		says: {
			'#kl_chip_to_look_at': ['kl_chip_to_look_at', 'kl_chip_to_look_at 5'],
			'#kl_chip_all': ['kl_chip_all', 'kl_chip_all 0'],
		},
		type: KeyedLatePage,
		answers: { 'accounts/keyed-late': { items: [], total: 0, counts: { to_look_at: 5 } } },
	}),
	figure({
		name: 'the entries that come back',
		read: 'accounts/assets/recurring',
		says: {
			'#recurring_chip_all': ['recurring_chip_all', 'recurring_chip_all 0'],
			'#recurring_chip_week': ['recurring_chip_week', 'recurring_chip_week 0'],
		},
		type: RecurringPage,
	}),
	figure({
		name: 'the assets',
		read: 'accounts/assets',
		says: {
			'#assets_chip_active': ['assets_chip_active', 'assets_chip_active 0'],
			'#assets_chip_cancelled': ['', ''],
		},
		type: AssetsRegisterPage,
		answers: TODAY,
	}),
	figure({
		name: 'the entries of old days',
		read: 'accounts/old-days',
		says: {
			'#old_days_open': ['old_days_chip_open', 'old_days_chip_open 0'],
			'#old_days_all': ['old_days_chip_all', 'old_days_chip_all 0'],
		},
		type: OldDaysPage,
	}),
]);

let shop: ShopAnswers;
beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
});
afterEach(() => {
	vi.useRealTimers();
});

it('a chart of accounts that can’t be read says so, and isn’t "loading" for ever', async () => {
	shop.refuses.set('accounts/chart', 500);
	const { el, settle } = await openPage(shop, { type: ChartOfAccountsPage });
	const said = () => [!!el.querySelector('app-read-failed'), el.textContent?.includes('accounts_chart_loading')];
	expect(said()).toEqual([true, false]);
	shop.refuses.delete('accounts/chart');
	shop.late.set('accounts/chart', 5000);
	el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
	await settle();
	expect(said()).toEqual([false, true]);
});

it.each(['accounts/chart', 'accounts/trial-balance'])(
	'a trial balance without %s says so in the place of its table',
	async (read) => {
		shop.refuses.set(read, 500);
		const { el, settle } = await openPage(shop, {
			type: TrialBalancePage,
			answers: { ...TODAY, 'accounts/chart': chart, 'accounts/trial-balance': { balances: { l1: 12_500 } } },
		});
		const shown = () => [!!el.querySelector('app-read-failed'), el.querySelectorAll('tbody tr').length > 1];
		expect([...shown(), !!el.querySelector('table')]).toEqual([true, false, false]);
		shop.refuses.clear();
		el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
		await settle();
		expect(shown()).toEqual([false, true]);
	},
);

it('the TDS to pay is "none" only after an answer', async () => {
	shop.late.set('accounts/tds/payable', 5000);
	const { el, settle } = await openPage(shop, { type: TdsPayablePage, answers: quarters });
	const payable = () => el.querySelector('#tds_payable tbody')?.textContent?.trim();
	expect(payable()).toBe('');
	await settle(6000);
	expect(payable()).toBe('tds_none');
});
