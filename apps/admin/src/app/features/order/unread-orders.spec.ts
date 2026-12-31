// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { TestBed } from '@angular/core/testing';

import { QueryClient } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { HttpAdminCustomersGateway } from '@core/admin-customers/http-admin-customers.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { AuthStore } from '@core/state/auth.store';
import { CashSheetsListPage } from '@features/cash/cash-sheets-list';
import { CashClaimsListPage } from '@features/cash/claims-list';
import { CounterExchangePage } from '@features/cash/counter-exchange';
import { CounterSummaryPage } from '@features/cash/counter-summary';
import { CashPettyListPage } from '@features/cash/petty-list';
import { CashPettyPopup } from '@features/cash/petty-popup';
import { CommissionRuleSets } from '@features/commission/rule-sets/commission-rule-sets';
import { Customer } from '@features/customer/customer';
import { CustomerLedger } from '@features/customer-ledger/customer-ledger';
import { Dashboard } from '@features/dashboard/dashboard';
import { GiftCardTabs } from '@features/product/gift-card/gift-card-tabs';
import { ShippingRuleSets } from '@features/shipping/rule-sets/rule-sets';
import { WhereRulesApply } from '@features/shipping/where-rules-apply/where-rules-apply';
import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import {
	type Opening,
	TODAY,
	figure,
	list,
	openPage,
	record,
	saysGoneOnlyWhenGone,
	saysNoneOnlyWhenRead,
	showsFiguresOnlyWhenRead,
	valuesShown,
} from '@shared/ui/read-failed/read-failed.testing';

import { OrderCheckout } from './checkout/order-checkout';
import { CreateOrder } from './create-order/create-order';
import { Details } from './details/details';
import { Order } from './order';

import type { CashBox } from '@saha-textile/contracts';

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

/** A bill whose price couldn't be read is not a bill of ₹0, and nothing is given back for it. */
const saree = { productId: 'p1', variationId: null, soldBy: 'piece' as const };
const quote = {
	lines: [{ sku: 'SKU-1', title: 'Red saree', lineTotalINR: 2_100, children: [], problem: null }],
	problems: [],
	taxableINR: 2_000,
	cgstINR: 50,
	sgstINR: 50,
	totalINR: 2_100,
	addressLimitINR: 50_000,
};
const price = (row: number) => `.summary-total li:nth-child(${row}) .price`;
const bill = {
	orderId: 'one',
	orderNumber: 'ST-2612-000009',
	invoiceNumber: 'TI/26-27/000153',
	locationId: 'loc_1',
	buyerName: 'Shreya Ghosh',
	buyerPhone: '',
	deliveredOn: '2026-12-23',
	windowOpen: true,
	salesman: { employeeId: 'emp_1', name: 'Mitali Roy', code: 'ST007' },
	lines: [
		{
			lineId: 'a',
			sku: 'TNT',
			title: 'Tant',
			unit: 'NOS',
			bought: 1,
			returnedBefore: 0,
			returnable: true,
			unitPriceINR: 1_250,
			invoiced: { quantity: 1, totalINR: 1_250 },
		},
	],
};
const ruleChip = (at: number) => `button.btn-sm:nth-child(${at})`;
const gives = (row: number) => `.card ul.list-unstyled.small li:nth-child(${row}) span.d-block`;

/** The three screens where a bill is priced, each with something on it. */
const counterBill: Opening<CreateOrder> = {
	type: CreateOrder,
	with: customers,
	answers: { ...oneStore, 'paper-books': { shops: [], books: [] }, 'POST counter/quote': quote },
	open: (page) => {
		page.desk.toggle(true);
		page.desk.addLine({ ...saree, scanned: true });
	},
};
const newOrder: Opening<CreateOrder> = {
	type: CreateOrder,
	with: customers,
	answers: {
		'POST orders/cart': { currency: 'INR', lines: [], subtotal: 2_100, problems: [] },
		'POST orders/cart/places': { lines: [], places: [] },
	},
	open: () => {
		const draft = TestBed.inject(OrderDraftStore);
		draft.clear();
		draft.add({ ...saree, quantity: 1 });
	},
};
const exchange: Opening<CounterExchangePage> = {
	type: CounterExchangePage,
	with: { param: 'orderId' },
	answers: { 'counter/sales/one': bill, 'POST counter/quote': quote },
	open: (page) => {
		page.back.set({ a: { quantity: 1, goes: 'stock' } });
		page.out.set([{ key: 'x1', sku: 'SKU-1', title: 'Red saree', quantity: 1, ...saree }]);
	},
};

showsFiguresOnlyWhenRead([
	figure({
		name: 'the bill of a sale at the counter',
		read: 'POST counter/quote',
		says: {
			[price(1)]: ['—', '₹2,000'],
			[price(2)]: ['—', '₹100'],
			'.list-total .price': ['—', '₹2,100'],
			'#counter_take_payment': ['counter_take_payment —', 'counter_take_payment ₹2,100'],
		},
		...counterBill,
	}),
	figure({
		name: 'the cart of a new order',
		read: 'POST orders/cart',
		says: { [price(1)]: ['—', '₹2,100'], '.list-total .price': ['—', '₹2,100'] },
		...newOrder,
	}),
	figure({
		name: 'an exchange at the counter',
		read: 'POST counter/quote',
		says: {
			'#exchange_do': ['counter_exchange_even', 'counter_exchange_take ₹850'],
			[gives(2)]: ['counter_effect_new_invoice —', 'counter_effect_new_invoice ₹2,100'],
			[gives(3)]: ['counter_effect_exchange_cash ₹1,250 —', 'counter_effect_exchange_cash ₹1,250 ₹2,100'],
			'[for="exchange_settle"]': ['', 'counter_exchange_settle ₹850'],
		},
		waits: ['#exchange_do'],
		...exchange,
	}),
	figure({
		name: 'the shipping rule sets',
		read: 'shipping/rule-sets',
		says: {
			[ruleChip(1)]: ['ship_filter_all —', 'ship_filter_all 0'],
			[ruleChip(4)]: ['ship_filter_drafts —', 'ship_filter_drafts 0'],
		},
		type: ShippingRuleSets,
	}),
	figure({
		name: 'the commission rule sets',
		read: 'commission/rule-sets',
		says: {
			[ruleChip(1)]: ['ship_filter_all —', 'ship_filter_all 0'],
			[ruleChip(4)]: ['ship_filter_drafts —', 'ship_filter_drafts 0'],
		},
		type: CommissionRuleSets,
		answers: { 'commission/where': { settings: { enabled: true } } },
	}),
	figure({
		name: 'the stores on the dashboard',
		read: 'store-locations',
		says: { '.row.g-3 > div:nth-child(3) h3': ['-', '1'] },
		type: Dashboard,
		answers: {
			...onDashboard.answers,
			'store-locations': [{ store: { active: true } }, { store: { active: false } }],
		},
	}),
	figure({
		name: 'the gift cards’ occasions and designs',
		read: 'gift-card-designs',
		says: { '#gh_tab_occasions': ['gh_tab_occasions — —', 'gh_tab_occasions 2 0'] },
		type: GiftCardTabs,
		answers: { 'gift-card-designs': { occasions: [{}, {}], designs: [] } },
	}),
]);

saysGoneOnlyWhenGone([record({ name: 'an order', read: 'orders/one', gone: 'ord_not_found', type: Details })]);

let shop: ShopAnswers;
beforeEach(() => {
	// The order being built is kept for the browser tab.
	sessionStorage.clear();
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

it('a bill with a piece the invoice can’t take shows no tax: what the server answers leaves that piece out', async () => {
	const { el } = await openPage(shop, {
		...counterBill,
		with: { providers: [...(customers.providers ?? []), valuesShown] },
		answers: {
			...counterBill.answers,
			'POST counter/quote': {
				...quote,
				problems: [{ sku: 'SKU-1', problem: 'hsn_missing' }],
				taxableINR: 0,
				cgstINR: 0,
				sgstINR: 0,
			},
		},
	});
	const said = (at: string) => el.querySelector(at)?.textContent?.replace(/\s+/g, ' ').trim();
	expect([
		said('p.small.text-danger'),
		said(price(1)),
		said(price(2)),
		said('.list-total .price'),
		el.querySelector<HTMLButtonElement>('#counter_take_payment')?.disabled,
	]).toEqual(['counter_problem_invoice_hsn_missing SKU-1', '—', '—', '₹2,100', true]);
});

it('someone who may not give money back is told so only once the new price is known', async () => {
	shop.refuses.set('POST counter/quote', 500);
	const giveBack = ['order.return', 'cash.sheet'];
	const cashier = { provide: AuthStore, useValue: { permissions: () => giveBack, principal: () => null } };
	const { el, settle } = await openPage(shop, {
		type: CounterExchangePage,
		with: { param: 'orderId', providers: [valuesShown, cashier] },
		answers: { 'counter/sales/one': bill, 'POST counter/quote': { ...quote, totalINR: 1_000 } },
		open: (page) => {
			page.back.set({ a: { quantity: 1, goes: 'stock' } });
			page.out.set([{ key: 'x1', sku: 'SKU-1', title: 'Red saree', quantity: 1, ...saree }]);
			// Pressed all the same, as Enter on a button in focus would: nothing is sent without the price.
			void page.exchange();
		},
	});
	const said = () => [
		!!el.querySelector('#exchange_no_money_back'),
		el.querySelector('#exchange_do')?.textContent?.replace(/\s+/g, ' ').trim(),
	];
	expect(said()).toEqual([false, 'counter_exchange_even']);
	expect(shop.sent.map((row) => row.url)).not.toContain('counter/sales/one/exchange');
	shop.refuses.delete('POST counter/quote');
	void TestBed.inject(QueryClient).refetchQueries();
	await settle();
	expect(said()).toEqual([true, 'counter_exchange_refund ₹250']);
});

it('from how much a petty expense needs its bill is a dash until it is read', async () => {
	const checks = { sheetOpen: true, billNeeded: false, billOverPaise: 50_000, limitPaise: null, paidTodayPaise: 0 };
	const said = async () => {
		const { el } = await openPage(shop, {
			type: CashPettyPopup,
			with: { providers: [valuesShown] },
			answers: { ...TODAY, 'cash/petty/check': checks },
			open: (page) => page.use({ box: { id: 'box_1' } as CashBox, heads: [], today: '2026-12-31' }),
		});
		return [...el.querySelectorAll<HTMLInputElement>('input[disabled]')].map((box) => box.value);
	};
	shop.refuses.set('cash/petty/check', 500);
	expect(await said()).toEqual(['cash_bill_not_needed —']);
	shop.refuses.delete('cash/petty/check');
	expect(await said()).toEqual(['cash_bill_not_needed ₹500.00']);
});

const shut = { reason: 'location_unknown', says: 'counter_problem_location_unknown' };
const closed = 'This store closed yesterday.';
it.each([
	{ on: 'the counter', read: 'counter/quote', open: () => openPage(shop, counterBill), ...shut },
	{ on: 'an exchange', read: 'counter/quote', open: () => openPage(shop, exchange), ...shut },
	{ on: 'a new order', read: 'orders/cart', open: () => openPage(shop, newOrder), reason: closed, says: closed },
])('$on says why there is no price, or that it couldn’t be read', async ({ read, open, reason, says }) => {
	const failed = (el: HTMLElement) => el.querySelector('app-read-failed');
	const why = (el: HTMLElement) => el.querySelector('p.small.text-danger')?.textContent?.trim();
	shop.refuses.set(`POST ${read}`, 400);
	shop.reasons.set(`POST ${read}`, reason);
	const refused = await open();
	expect([why(refused.el), failed(refused.el)]).toEqual([says, null]);

	shop.refuses.set(`POST ${read}`, 500);
	shop.reasons.clear();
	const { el, settle } = await open();
	expect([why(el), !!failed(el)]).toEqual([undefined, true]);
	shop.refuses.clear();
	failed(el)?.querySelector('button')?.click();
	await settle();
	expect([why(el), failed(el)]).toEqual([undefined, null]);
});
