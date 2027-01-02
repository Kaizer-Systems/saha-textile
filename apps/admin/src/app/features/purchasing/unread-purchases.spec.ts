// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { BillParcels } from '@features/accounts/delivery-bills/bill-parcels';
import {
	TODAY,
	figure,
	list,
	record,
	saysGoneOnlyWhenGone,
	saysNoneOnlyWhenRead,
	showsFiguresOnlyWhenRead,
} from '@shared/ui/read-failed/read-failed.testing';

import { ExpenseBillFormPage } from './expense-bill/bill-form';
import { ExpenseBillListPage } from './expense-bill/bill-list';
import { DifferencesPage } from './purchase-entry/differences-page';
import { EntryList } from './purchase-entry/entry-list';
import { EntryView, type EntryTab } from './purchase-entry/entry-view';
import { OrderList } from './purchase-order/order-list';
import { OrderView } from './purchase-order/order-view';
import { ReturnList } from './purchase-return/return-list';
import { ReturnView } from './purchase-return/return-view';
import { SupplierList } from './supplier/supplier-list';
import { SupplierPage, type SupplierTab } from './supplier/supplier-page';

/**
 * "No payments yet" on a bill whose payments couldn't be read is false, and somebody could pay it twice: the money
 * lists of the purchases say so only after an answer.
 */
const entry = {
	id: 'one',
	number: 'PE/26-27/00031',
	billNumber: 'NWC/2241',
	billDate: '2026-11-20',
	dueOn: '2026-12-20',
	goodsReceivedOn: '2026-11-20',
	supplierId: 'sup_1',
	supplierName: 'North Weavers',
	supplierGstin: null,
	taxType: 'none',
	status: 'posted',
	paymentStatus: 'unpaid',
	postedAt: '2026-11-20T00:00:00.000Z',
	checkedAt: null,
	voidedAt: null,
	locationId: 'loc_1',
	lines: [],
	totals: {
		linesINR: 100,
		freightINR: 0,
		taxableINR: 100,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 100,
	},
	paidINR: 0,
	creditedINR: 0,
	warnings: [],
	acceptedWarnings: [],
};
const order = {
	id: 'one',
	number: 'PO/26-27/00004',
	status: 'sent',
	supplierId: 'sup_1',
	supplierName: 'North Weavers',
	deliverTo: 'Main shop',
	deliverToLocationId: 'loc_1',
	expectedBy: '2026-12-20',
	orderedValueINR: 100,
	lines: [],
	late: false,
	sentAt: null,
};
const summary = {
	supplier: {
		id: 'one',
		legalName: 'North Weavers',
		shortName: 'North',
		kind: 'regular',
		address: { line: '1 Loom Road', city: 'Shantipur', pin: '741404' },
		stateName: 'West Bengal',
		taxType: 'none',
		active: true,
	},
	owedINR: 0,
	owedBills: 0,
	nextDueOn: null,
	boughtThisYearINR: 0,
	entriesThisYear: 0,
	returnedThisYearINR: 0,
	debitNotesThisYear: 0,
	oldestUnpaidDays: null,
	statement: [],
};
const bill = {
	id: 'one',
	number: 'EB/26-27/000007',
	status: 'posted',
	version: 1,
	supplierId: 'sup_1',
	supplierName: 'City Power',
	billNumber: 'CP-11',
	billDate: '2026-11-20',
	locationId: 'loc_1',
	currency: 'INR',
	totalINR: 100,
	paidINR: 0,
	lines: [],
};
const billForm = { ledgers: [], rates: [], locations: [], units: [], hsn: [], banks: [] };
const inEntry = (tab: EntryTab) => ({
	type: EntryView,
	answers: { 'purchases/entries/one': entry },
	open: (page: EntryView) => page.tab.set(tab),
});
const inSupplier = (tab: SupplierTab) => ({
	type: SupplierPage,
	answers: { 'suppliers/one/summary': summary },
	open: (page: SupplierPage) => page.tab.set(tab),
});

saysNoneOnlyWhenRead([
	list({
		name: 'the payments of a purchase entry',
		read: 'purchases/entries/one/payments',
		none: 'no_payments_yet',
		...inEntry('payments'),
	}),
	list({
		name: 'the returns of a purchase entry',
		read: 'purchase-returns/for-entry/one',
		none: 'no_returns_yet',
		...inEntry('returns'),
	}),
	list({
		name: 'the activity of a purchase entry',
		read: 'purchases/entries/one/activity',
		none: 'no_records_found',
		...inEntry('activity'),
	}),
	list({
		name: 'the payments of an expense bill',
		read: 'expense-bills/one/payment-vouchers',
		none: 'eb_no_payments',
		type: ExpenseBillFormPage,
		with: { leaveOut: [BillParcels] },
		answers: { 'expense-bills/one': bill, 'expense-bills/form': billForm },
	}),
	list({ name: 'the expense bills', read: 'expense-bills', none: 'eb_list_empty', type: ExpenseBillListPage }),
	list({
		name: 'the activity of a purchase order',
		read: 'purchase-orders/one/activity',
		none: 'no_records_found',
		type: OrderView,
		answers: { 'purchase-orders/one': order },
		open: (page) => page.tab.set('activity'),
	}),
	list({
		name: 'the bills that differ from their entries',
		read: 'purchases/entries/differences',
		none: 'pe_diff_none',
		type: DifferencesPage,
		answers: TODAY,
	}),
	list({
		name: 'the purchases of a supplier',
		read: 'purchases/entries',
		none: 'no_records_found',
		...inSupplier('purchases'),
	}),
	list({
		name: 'the returns to a supplier',
		read: 'purchase-returns',
		none: 'no_records_found',
		...inSupplier('returns'),
	}),
	list({
		name: 'the activity of a supplier',
		read: 'suppliers/one/activity',
		none: 'no_records_found',
		...inSupplier('activity'),
	}),
	list({ name: 'the purchase entries', read: 'purchases/entries', none: 'no_records_found', type: EntryList }),
	list({ name: 'the purchase orders', read: 'purchase-orders', none: 'no_records_found', type: OrderList }),
	list({ name: 'the purchase returns', read: 'purchase-returns', none: 'no_records_found', type: ReturnList }),
	list({ name: 'the suppliers', read: 'suppliers', none: 'no_records_found', type: SupplierList }),
]);

saysGoneOnlyWhenGone([
	record({ name: 'a purchase entry', read: 'purchases/entries/one', gone: 'pe_not_found', type: EntryView }),
	record({ name: 'a purchase order', read: 'purchase-orders/one', gone: 'po_not_found', type: OrderView }),
	record({ name: 'a purchase return', read: 'purchase-returns/one', gone: 'pr_not_found', type: ReturnView }),
	record({ name: 'a supplier', read: 'suppliers/one/summary', gone: 'supplier_not_found', type: SupplierPage }),
]);

const prepaidBy = (rechargeStyle: string | null) => ({
	type: SupplierPage,
	read: 'suppliers/one/prepayments',
	answers: {
		'suppliers/one/summary': { ...summary, supplier: { ...summary.supplier, rechargeStyle } },
		'suppliers/one/prepayments': {
			advances: [],
			used: [],
			uses: [],
			openingINR: 0,
			advanceHeldINR: 5_000,
			prepaidINR: 0,
		},
	},
});

showsFiguresOnlyWhenRead([
	figure({
		name: 'the advance a supplier holds',
		says: { '#supplier_advance_held': ['—', '₹5,000'] },
		...prepaidBy('postpaid'),
	}),
	figure({
		name: 'what is still prepaid with a supplier',
		says: { '#supplier_still_prepaid': ['—', '₹0'] },
		...prepaidBy('prepaid'),
	}),
	figure({
		name: 'the expense bills as a file',
		read: 'expense-bills',
		waits: ['#eb_export button'],
		type: ExpenseBillListPage,
	}),
]);
