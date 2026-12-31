import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { CounterGateway } from '@core/counter/counter.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { paperBooks } from '@core/orders/paper-books.testing';
import { AuthStore } from '@core/state/auth.store';
import { LoaderStore } from '@core/state/loader.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CounterDesk } from './counter-desk';
import { CreateOrder } from './create-order';

import type { AdminCartView, AdminProductCard } from '@saha-textile/contracts';

/**
 * Order to Invoice brief, picture 12 (as redrawn on 22 Dec): "Sold at the counter" keeps Create order's own screen,
 * with the buyer card in counter mode, "Scan or search an item", cards counting this shop's stock, and the cart priced
 * at the shop ending in "Take payment".
 */

const cart = signal<AdminCartView | undefined>(undefined);
const cards = signal<{ items: AdminProductCard[]; total: number } | undefined>(undefined);
const cardQueries: Array<() => Record<string, unknown>> = [];
vi.mock('@data-access/queries/category.queries', async () => {
	const { signal: make } = await import('@angular/core');
	return { injectCategoriesQuery: () => ({ data: make(undefined) }) };
});
vi.mock('@core/orders/orders.gateway', async (original) => ({
	...(await original<typeof import('@core/orders/orders.gateway')>()),
	injectAdminCardsQuery: (query: () => Record<string, unknown>) => {
		cardQueries.push(query);
		return { data: cards, isPending: () => false, isLoadingError: () => false };
	},
	injectAdminCartQuery: (body: () => unknown) => (body(), { data: cart, isFetching: () => false }),
}));

const GAR = { locationId: 'loc_gar', name: 'Hindustan Park shop', place: 'Kolkata, West Bengal', sheetOpen: true };
const SOHINI = { employeeId: 'emp_1', name: 'Sohini Pal', code: 'E015', designation: 'Sales' };
const card = (over: Partial<AdminProductCard> = {}): AdminProductCard => ({
	productId: 'p_tnt',
	title: 'Maroon Handloom Tant Saree',
	imageUrl: null,
	categoryIds: [],
	hasVariants: false,
	soldBy: 'piece',
	shortestCutTenths: null,
	stock: 3,
	retailINR: 2_100,
	isBundle: false,
	setsPossible: 0,
	variantId: 'v_tnt',
	low: false,
	elsewhere: 3,
	onTheWay: 0,
	shipsFrom: null,
	price: 2_100,
	zonePrice: null,
	...over,
});
const priced = (sku: string, problem: string | null = null) => ({
	lineId: sku,
	productId: `p_${sku}`,
	title: sku,
	sku,
	imageUrl: null,
	unitPriceINR: 2_100,
	lineTotalINR: 2_100,
	children: [],
	problem,
});

function setup(options: { quote?: (write: { lines: unknown[] }) => unknown } = {}) {
	cardQueries.length = 0;
	cart.set(undefined);
	cards.set({ items: [card(), card({ productId: 'p_red', title: 'Red Banarasi Silk Saree', stock: 0 })], total: 2 });
	const counter = {
		// "Sold by" above the buyer card (Salesman and commission brief a1): this shop's staff, no commission set up.
		salesmen: vi.fn(() => of([SOHINI])),
		commission: vi.fn(() => of({ businessOn: false, shopOn: false, ruleSet: null })),
		here: vi.fn(() => of({ current: 'loc_gar', stores: [GAR] })),
		scan: vi.fn((code: string) =>
			code === 'TANT-MAR-01'
				? of({ productId: 'p_tnt', variationId: 'v_tnt', sku: code, title: 'Tant', soldBy: 'piece' })
				: throwError(() => new Error('counter_code_unknown')),
		),
		quote: vi.fn((write: { lines: unknown[] }) =>
			of(
				options.quote?.(write) ?? {
					lines: write.lines.map((_l, i) => priced(`S${i}`, i === 1 ? 'limited' : null)),
					taxableINR: 2_000 * write.lines.length,
					cgstINR: 50 * write.lines.length,
					sgstINR: 50 * write.lines.length,
					totalINR: 2_100 * write.lines.length,
					problems: [],
					addressLimitINR: 50_000,
				},
			),
		),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CreateOrder,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
			{ provide: CounterGateway, useValue: counter },
			{ provide: PaymentMethodsGateway, useValue: {} },
			paperBooks().provider,
			{ provide: AdminCustomersGateway, useValue: {} },
			{
				provide: OrdersGateway,
				useValue: {
					currencies: () => of([{ code: 'INR', symbol: '₹', enabled: true, rateFromINR: 1 }]),
					searchCustomers: () => of([]),
				},
			},
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: LoaderStore, useValue: { status: () => false, buttonSpinner: () => false } },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['cash.count', 'order.create']), hasPermission: () => true },
			},
		],
	});
	const draft = TestBed.inject(OrderDraftStore);
	draft.clear();
	const fixture = TestBed.createComponent(CreateOrder);
	fixture.detectChanges();
	return {
		fixture,
		page: fixture.componentInstance,
		// Create order provides its own desk.
		desk: fixture.debugElement.injector.get(CounterDesk),
		draft,
		counter,
		el: fixture.nativeElement as HTMLElement,
	};
}

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		TestBed.tick();
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const enter = (el: HTMLElement) =>
	(el.querySelector('#order_search') as HTMLInputElement).dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Enter' }),
	);

afterEach(() => {
	sessionStorage.clear();
});

describe('Create order, sold at the counter (picture 12)', () => {
	it('online: the online note, the order’s currency and its business prices, and Enter only searches', async () => {
		const { fixture, page, draft, counter, el } = setup();
		await settle(fixture);
		expect(el.textContent).toContain('ord_online_title');
		expect(el.querySelector('#order_search')?.getAttribute('placeholder')).toBe('ord_search_products');
		draft.setBuyer({ kind: 'business', business: { id: 'biz_1' } as never });
		expect(cardQueries.at(-1)?.()).toMatchObject({ currency: 'INR', businessId: 'biz_1' });
		draft.setBuyer(null);
		expect(cardQueries.at(-1)?.()).not.toHaveProperty('businessId');
		enter(el);
		expect(counter.scan).not.toHaveBeenCalled();
		await page.addCard(card());
		expect(draft.lines()).toHaveLength(1);
		cart.set({ lines: [{ ...priced('TNT'), lineTotal: 2_100, problem: 'limited' }], subtotal: 2_100 } as never);
		expect(page.shownRows()[0]).toMatchObject({ amount: page.money(2_100), problem: 'limited', scanned: false });
		page.step(page.shownRows()[0]!.key, 1);
		expect(draft.lines()[0]?.quantity).toBe(2);
		cart.set({ lines: [{ ...priced('TNT'), lineTotal: 2_100 }], subtotal: 2_100 } as never);
		expect(page.shownRows()[0]?.problem).toBeNull();
		cart.set({ lines: [], subtotal: 0 } as never);
		expect(page.shownRows()[0]?.amount).toBe('—');
	});

	it('at the counter: this shop’s stock in rupees, a scanned SKU joins the bill, other words stay a search', async () => {
		const { fixture, page, desk, counter, el } = setup();
		await settle(fixture);
		desk.toggle(true);
		await settle(fixture);
		expect(cardQueries.at(-1)?.()).toMatchObject({ currency: 'INR', at: 'loc_gar' });
		expect(el.textContent).not.toContain('ord_online_title');
		expect(el.querySelector('#order_search')?.getAttribute('placeholder')).toBe('counter_scan');
		expect(el.textContent).toContain('ord_card_here');
		expect(el.textContent).toContain('ord_not_here');
		page.term.setValue('TANT-MAR-01');
		enter(el);
		await settle(fixture);
		expect(counter.scan).toHaveBeenCalledWith('TANT-MAR-01');
		expect(page.term.value).toBe('');
		page.term.setValue('tant');
		enter(el);
		await settle(fixture);
		expect(page.term.value).toBe('tant');
		page.term.setValue(null);
		enter(el);
		await settle(fixture);
		expect(counter.scan).toHaveBeenCalledTimes(2);
		// No store resolved (several, none picked yet): the cards count every location's stock.
		desk.picked.set('loc_none');
		expect(cardQueries.at(-1)?.()).not.toHaveProperty('at');
		desk.picked.set(null);
		await page.addCard(card({ productId: 'p_teal' }));
		await settle(fixture);
		expect(desk.lines().map((l) => [l.productId, l.scanned])).toEqual([
			['p_tnt', true],
			['p_teal', false],
		]);
		expect(page.shownRows().map((r) => [r.scanned, r.problem, r.amount])).toEqual([
			[true, null, '₹2,100'],
			[false, null, '₹2,100'],
		]);
		expect(el.textContent).toContain('counter_scanned');
		expect(el.textContent).toContain('counter_taxable');
		const pay = el.querySelector('#counter_take_payment') as HTMLButtonElement;
		expect(pay.textContent).toContain('counter_take_payment');
		// Take payment waits until the bill names its salesman (owner, 23 Dec 2026).
		expect(pay.disabled).toBe(true);
		desk.setSalesman(SOHINI);
		await settle(fixture);
		expect(pay.disabled).toBe(false);
		const key = desk.lines()[1]!.key;
		page.step(key, 1);
		page.step(key, -1);
		page.step(key, -1);
		expect(desk.lines()).toHaveLength(1);
		desk.toggle(false);
		await settle(fixture);
	});

	it('at the counter: a line the shop can’t sell and what the invoice can’t take are said in the cart', async () => {
		const { fixture, page, desk, el } = setup({
			quote: (write) => ({
				lines: write.lines.map(() => priced('X', 'out_of_stock')),
				taxableINR: 0,
				cgstINR: 0,
				sgstINR: 0,
				totalINR: 2_100,
				problems: [{ sku: 'X', problem: 'hsn_missing' }],
				addressLimitINR: null,
			}),
		});
		await settle(fixture);
		desk.toggle(true);
		desk.addLine({ productId: 'p_x', variationId: null, soldBy: 'piece', scanned: false });
		desk.setSalesman(SOHINI);
		await settle(fixture);
		expect(page.shownRows()[0]?.problem).toBe('out_of_stock');
		expect(el.textContent).toContain('ord_cart_problem_out_of_stock');
		expect(el.textContent).toContain('counter_problem_invoice_hsn_missing');
		expect((el.querySelector('#counter_take_payment') as HTMLButtonElement).disabled).toBe(true);
	});
});
