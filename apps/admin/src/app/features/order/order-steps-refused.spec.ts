import { HttpClient } from '@angular/common/http';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { CouponsGateway } from '@core/coupons/coupons.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { ORDER_REFUSALS, refusedOrder } from '@core/orders/order-refusals.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { LoaderStore } from '@core/state/loader.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ADDRESS_SENTENCES } from '@shared/util/said-refusals.testing';

import { OrderCheckout } from './checkout/order-checkout';
import { CounterDesk } from './create-order/counter-desk';
import { CreateOrder } from './create-order/create-order';
import { OrderCreditReminders } from './details/order-credit-reminders';
import { OrderInvoicesCard } from './details/order-invoices';
import { OrderStockOutNotes } from './details/order-stock-out-notes';

/** A refused step of an order says why in the page's language, on each screen that has the step. */

const NOTHING = { data: () => undefined, isPending: () => false, isFetching: () => false };
vi.mock('@core/orders/orders.gateway', async (original) => ({
	...(await original<typeof import('@core/orders/orders.gateway')>()),
	injectAdminCardsQuery: () => NOTHING,
	injectAdminCartQuery: () => NOTHING,
	injectAdminCartPlacesQuery: () => NOTHING,
}));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: () => ({ data: signal(undefined) }),
}));

const notifier = { showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn() };
const router = { navigate: vi.fn(async () => true) };

/** The screen in one of the admin's languages, its words read from the shipped files. */
function screen<T>(type: Type<T>, orders: object, lang: 'en' | 'bn' = 'en', http: object = {}) {
	const translate = (key: string, params: Record<string, unknown> = {}) =>
		(ORDER_REFUSALS[lang][key] ?? key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => String(params[name]));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: HttpClient, useValue: { get: () => NEVER, ...http } },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: InvoicesGateway, useValue: { forOrder: () => NEVER } },
			{ provide: CouponsGateway, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal<string[]>([]) } },
			{ provide: LoaderStore, useValue: { status: () => false } },
			{ provide: Router, useValue: router },
			{ provide: NgbModal, useValue: {} },
			{ provide: NgbActiveModal, useValue: {} },
			{ provide: CounterDesk, useValue: { on: signal(false), kind: signal('person'), rows: signal([]) } },
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
			{ provide: TranslocoService, useValue: { translate, getActiveLang: () => lang } },
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '', providers: [] } });
	return TestBed.createComponent(type);
}

const refused = (code: string, params: Record<string, string | number> = {}) =>
	vi.fn(() => throwError(() => refusedOrder(code, params)));

beforeEach(() => vi.clearAllMocks());

describe.each(['en', 'bn'] as const)('a refused step of an order, in %s', (lang) => {
	const its = ORDER_REFUSALS[lang];

	it('Create order says why pieces can’t be added to an order, or its held money used', async () => {
		const detail = refused('order_missing');
		const { componentInstance: page } = screen(CreateOrder, { detail }, lang);
		await page.startAddingTo('ord_1');
		await page.startUsingHeld('ord_1');
		expect(notifier.showError.mock.calls).toEqual([
			[its['ord_problem_order_missing']],
			[its['ord_problem_order_missing']],
		]);
	});

	it('Create order says which pieces the open order can’t take', async () => {
		const order = { id: 'ord_1', revision: 3 };
		const addOpenLines = refused('cart_problems', { skus: 'ST-101, ST-102' });
		const { componentInstance: page } = screen(CreateOrder, { detail: () => of({ order }), addOpenLines }, lang);
		const draft = TestBed.inject(OrderDraftStore);
		Object.defineProperty(page, 'canCheckout', { value: () => true });
		vi.spyOn(draft, 'addingTo').mockReturnValue({ orderId: 'ord_1' } as never);
		vi.spyOn(draft, 'cartWrite').mockReturnValue({ lines: [] } as never);
		await page.addToOrder();
		expect(notifier.showError).toHaveBeenCalledWith(
			its['ord_problem_cart_problems']?.replace('{{skus}}', 'ST-101, ST-102'),
		);
		expect(page.addingBusy()).toBe(false);
	});

	it('checkout says why the order can’t be priced, in place of its totals', () => {
		const unpriced = (error: unknown) => {
			const { componentInstance: page } = screen(OrderCheckout, {}, lang);
			Object.defineProperty(page, 'quote', { value: { error: () => error } });
			return page.unpriced();
		};
		expect(unpriced(refusedOrder('cannot_ship', { skus: 'ST-101' }))).toBe(
			its['ord_problem_cannot_ship']?.replace('{{skus}}', 'ST-101'),
		);
		expect(unpriced({ status: 0 })).toBe(its['ord_quote_failed']);
		for (const [code, en, bn] of ADDRESS_SENTENCES)
			expect(unpriced(refusedOrder(code, {}, code)), code).toBe(lang === 'en' ? en : bn);
	});

	it('the Credit card says why no reminder went, and the invoices card why the invoice did not', async () => {
		const reminders = screen(OrderCreditReminders, { sendPaymentReminder: refused('reminder_no_email') }, lang);
		reminders.componentRef.setInput('orderId', 'ord_1');
		reminders.componentRef.setInput('unpaid', { invoiceId: 'inv_1', invoiceNumber: 'TI/1' });
		await reminders.componentInstance.send();
		const invoices = screen(OrderInvoicesCard, { sendTaxInvoice: refused('invoice_send_no_file') }, lang);
		invoices.componentRef.setInput('orderId', 'ord_1');
		await invoices.componentInstance.send({ id: 'inv_1', number: 'TI/1' } as never);
		expect(notifier.showError.mock.calls).toEqual([
			[its['ord_problem_reminder_no_email']],
			[its['ord_problem_invoice_send_no_file']],
		]);
	});

	it('a stock-out note says why its step was refused', async () => {
		const said = async (error: unknown) => {
			const notes = screen(OrderStockOutNotes, {}, lang, { get: () => throwError(() => error) });
			notes.componentRef.setInput('orderId', 'ord_1');
			await notes.componentInstance.print({ id: 'sn_1', number: 'SN/1' } as never);
			return notifier.showError.mock.lastCall?.[0];
		};
		// Its own words, the ones every order step shares, and "that didn’t work" when nothing said why.
		expect(await said(refusedOrder('stock_out_swap_no_spare', { sku: 'ST-101' }))).toBe(
			its['sn_problem_stock_out_swap_no_spare']?.replace('{{sku}}', 'ST-101'),
		);
		expect(await said(refusedOrder('cost_layers_missing', { sku: 'ST-101' }))).toBe(
			its['ord_problem_cost_layers_missing']?.replace('{{sku}}', 'ST-101'),
		);
		expect(await said({ status: 0 })).toBe('sn_print_failed');
	});
});
