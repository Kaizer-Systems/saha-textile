// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import { TODAY, list, openPage, saysNoneOnlyWhenRead } from '@shared/ui/read-failed/read-failed.testing';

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
const openLink = (page: LinkPopup) => page.start({ bankAccountId: 'bank_1', line, removed: null });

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

it('the TDS to pay is "none" only after an answer', async () => {
	shop.late.set('accounts/tds/payable', 5000);
	const { el, settle } = await openPage(shop, { type: TdsPayablePage, answers: quarters });
	const payable = () => el.querySelector('#tds_payable tbody')?.textContent?.trim();
	expect(payable()).toBe('');
	await settle(6000);
	expect(payable()).toBe('tds_none');
});
