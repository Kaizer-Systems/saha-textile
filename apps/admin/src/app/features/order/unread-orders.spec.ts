// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { HttpAdminCustomersGateway } from '@core/admin-customers/http-admin-customers.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { CashSheetsListPage } from '@features/cash/cash-sheets-list';
import { CashClaimsListPage } from '@features/cash/claims-list';
import { CounterSummaryPage } from '@features/cash/counter-summary';
import { CashPettyListPage } from '@features/cash/petty-list';
import { CommissionRuleSets } from '@features/commission/rule-sets/commission-rule-sets';
import { Customer } from '@features/customer/customer';
import { CustomerLedger } from '@features/customer-ledger/customer-ledger';
import { Dashboard } from '@features/dashboard/dashboard';
import { ShippingRuleSets } from '@features/shipping/rule-sets/rule-sets';
import { WhereRulesApply } from '@features/shipping/where-rules-apply/where-rules-apply';
import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import {
	TODAY,
	list,
	openPage,
	record,
	saysGoneOnlyWhenGone,
	saysNoneOnlyWhenRead,
} from '@shared/ui/read-failed/read-failed.testing';

import { OrderCheckout } from './checkout/order-checkout';
import { CreateOrder } from './create-order/create-order';
import { Details } from './details/details';
import { Order } from './order';

/** An order, a customer or a product that couldn't be read is not one that isn't there. */
const customers = { providers: [{ provide: AdminCustomersGateway, useClass: HttpAdminCustomersGateway }] };
const oneStore = {
	...TODAY,
	'counter/here': { stores: [{ locationId: 'loc_1', name: 'Main shop' }], current: 'loc_1' },
};
const onDashboard = {
	type: Dashboard,
	none: 'no_records_found',
	answers: { 'dashboard/revenue/monthly': { months: [] } },
};
const bySets = { domestic: { kind: 'ruleSet', ruleSetId: null }, international: { kind: 'ruleSet', ruleSetId: null } };

saysNoneOnlyWhenRead([
	list({ name: 'the orders', read: 'orders', none: 'no_records_found', type: Order }),
	list({
		name: 'the products of a new order',
		read: 'orders/cards',
		none: 'no_products_found',
		type: CreateOrder,
		with: customers,
	}),
	list({
		name: 'the customers',
		read: 'customers',
		none: 'no_records_found',
		type: Customer,
		empty: { items: [], meta: { total: 0 } },
		with: customers,
	}),
	list({
		name: 'the orders of a customer',
		read: 'customers/c1/orders',
		none: 'no_records_found',
		type: CustomerLedger,
		with: customers,
		open: (page) => page.customerId.set('c1'),
		empty: { items: [], meta: { total: 0 } },
	}),
	list({
		name: 'the stores with a counter',
		read: 'counter/here',
		none: 'counter_summary_no_store',
		empty: { stores: [], current: null },
		type: CounterSummaryPage,
		answers: TODAY,
	}),
	list({ name: 'the cash sheets', read: 'cash/sheets', none: 'no_records_found', type: CashSheetsListPage }),
	list({ name: 'the petty expenses', read: 'cash/petty', none: 'no_records_found', type: CashPettyListPage }),
	list({ name: 'the claims of the staff', read: 'cash/claims', none: 'no_records_found', type: CashClaimsListPage }),
	list({
		name: 'the shipping rule sets',
		read: 'shipping/rule-sets',
		none: 'ship_no_rule_sets',
		type: ShippingRuleSets,
	}),
	list({
		name: 'where the shipping rules differ',
		read: 'shipping/exceptions',
		none: 'ship_no_exceptions',
		type: WhereRulesApply,
		answers: { 'shipping/overview': { settings: bySets, defaults: bySets, ruleSets: [] } },
	}),
	list({
		name: 'the commission rule sets',
		read: 'commission/rule-sets',
		none: 'ship_no_rule_sets',
		type: CommissionRuleSets,
		answers: { 'commission/where': { settings: { enabled: true } } },
	}),
	list({ name: 'the sales by store', read: 'dashboard/sales-by-store', card: 'dash_sales_by_store', ...onDashboard }),
	list({
		name: 'the products sold most',
		read: 'dashboard/top-products',
		card: 'top_selling_products',
		...onDashboard,
	}),
	list({ name: 'the latest orders', read: 'dashboard/orders/recent', card: 'recent_orders', ...onDashboard }),
	list({ name: 'the stock on the dashboard', read: 'dashboard/stock', card: 'product_stock_report', ...onDashboard }),
]);

saysGoneOnlyWhenGone([record({ name: 'an order', read: 'orders/one', gone: 'ord_not_found', type: Details })]);

let shop: ShopAnswers;
beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
});
afterEach(() => {
	vi.useRealTimers();
});

it('a counter’s summary that can’t be read can be read again', async () => {
	shop.refuses.set('counter/summary', 500);
	const { el, settle } = await openPage(shop, { type: CounterSummaryPage, answers: oneStore });
	const said = () => [!!el.querySelector('app-read-failed'), el.textContent?.includes('counter_summary_no_store')];
	expect(said()).toEqual([true, false]);
	shop.refuses.delete('counter/summary');
	shop.late.set('counter/summary', 5000);
	el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
	await settle();
	expect(said()).toEqual([false, false]);
});

it('a price that can’t be worked out says why, not that a delivery must be chosen', async () => {
	const home = {
		id: 'addr_home',
		label: 'Home',
		isDefault: true,
		fullName: 'Kavita Iyer',
		line1: '12 Rash Behari Avenue',
		city: 'Kolkata',
		state: 'West Bengal',
		postalCode: '700026',
		country: 'IN',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '9831122334' },
	};
	shop.refuses.set('POST orders/checkout/quote', 500);
	const { el, settle } = await openPage(shop, {
		type: OrderCheckout,
		answers: { 'orders/buyer-addresses': [home] },
		open: () => {
			const draft = TestBed.inject(OrderDraftStore);
			draft.clear();
			draft.setBuyer({ kind: 'person', customer: { id: 'cus_1', name: 'Kavita Iyer' } as never });
			draft.add({ productId: 'p1', variationId: null, quantity: 1, soldBy: 'piece' });
		},
	});
	await settle(1000);
	const said = () =>
		['ord_quote_failed', 'ord_choose_delivery_first'].map((key) => el.textContent?.split(key).length);
	expect(said()).toEqual([3, 1]);
});
