import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderInvoicesCard } from './order-invoices';

import type { OrderTaxInvoice, TaxInvoice } from '@saha-textile/contracts';

const invoice = {
	id: 'ti_1',
	orderId: 'ord_1',
	orderNumber: 'ST-2611-000001',
	number: 'TI/26-27/000001',
	date: '2026-11-23',
	gstin: '19DBYPS6736R1ZZ',
	locationId: 'loc_bar',
	shipmentId: null,
	seller: { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Barasat', stateCode: '19' },
	buyer: { name: 'Rang Mahal', gstin: null, address: 'Mumbai', stateCode: '27' },
	placeOfSupply: '27',
	interState: true,
	lines: [],
	shippingINR: 0,
	roundOffINR: 0,
	totalINR: 0,
	ratesPendingCa: true,
	status: 'issued',
	cancellation: null,
	createdAt: '2026-11-23T10:00:00.000Z',
} as unknown as TaxInvoice;

/** Picture 17: as the order page reads it, with the place it went from. */
const placed = {
	...invoice,
	locationName: 'Barasat warehouse',
	totalINR: 4600,
	lines: [{ quantity: 2, unit: 'PCS' }],
} as unknown as OrderTaxInvoice;

function setup(permissions: string[], pdf = () => of(new Blob(['%PDF'])), listed: OrderTaxInvoice[] = [placed]) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderInvoicesCard,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{ provide: InvoicesGateway, useValue: { forOrder: () => of(listed), pdf: vi.fn(pdf) } },
			{ provide: OrdersGateway, useValue: { sendTaxInvoice: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(OrderInvoicesCard);
	fixture.componentRef.setInput('orderId', 'ord_1');
	return { fixture, card: fixture.componentInstance, notifier };
}

describe('the order page’s tax invoice card (D1, EI5B)', () => {
	afterEach(() => vi.restoreAllMocks());

	it('lists the order’s invoices, and offers the books only to people who may see them', async () => {
		const { fixture, card } = setup(['order.index', 'accounts.index']);
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.invoices.data()).toEqual([placed]));
		expect(card.canSeeBooks()).toBe(true);
		expect(setup(['order.index']).card.canSeeBooks()).toBe(false);
		expect(card.day('2026-11-23')).toBe('23 Nov 2026');
		expect(card.prints.map((p) => p.copy)).toEqual(['original', 'duplicate', 'triplicate', 'all']);
	});

	it('says on one line the day, the place it went from, the pieces on it and its total (picture 17)', async () => {
		const { fixture, card } = setup(['order.index']);
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.invoices.data()).toHaveLength(1));
		fixture.detectChanges();
		const line = (fixture.nativeElement as HTMLElement).querySelector('#inv_line_ti_1')?.textContent ?? '';
		expect(line.replace(/\s+/g, ' ').trim()).toBe('inv_issued_on · Barasat warehouse · sn_pieces · ₹4,600');
		const lines = [
			{ quantity: 2, unit: 'PCS' },
			{ quantity: 2.5, unit: 'MTR' },
		];
		expect(card.pieces({ ...placed, lines } as never)).toBe('sn_pieces');
		expect(card.pieces({ ...placed, lines: [{ quantity: 1, unit: 'PCS' }] } as never)).toBe('sn_piece');
		const unnamed = setup(['order.index'], undefined, [{ ...placed, locationName: '' }]);
		unnamed.fixture.detectChanges();
		await vi.waitFor(() => expect(unnamed.card.invoices.data()).toHaveLength(1));
		unnamed.fixture.detectChanges();
		const bare = (unnamed.fixture.nativeElement as HTMLElement).querySelector('#inv_line_ti_1')?.textContent ?? '';
		expect(bare).not.toContain('Barasat');
	});

	it('starts each status with its status class, which is what gives the pill its round shape (picture 3)', async () => {
		const pills = async (listed: OrderTaxInvoice) => {
			const { fixture, card } = setup(['order.index'], undefined, [listed]);
			fixture.detectChanges();
			await vi.waitFor(() => expect(card.invoices.data()).toHaveLength(1));
			fixture.detectChanges();
			const all = (fixture.nativeElement as HTMLElement).querySelectorAll('.title-header .d-inline-block');
			return [...all].map((pill) => [pill.className.split(' ')[0], pill.textContent?.trim()]);
		};
		expect(await pills({ ...placed, ratesPendingCa: false })).toEqual([['status-success', 'inv_status_issued']]);
		expect(await pills({ ...placed, status: 'cancelled' })).toEqual([
			['status-danger', 'inv_status_cancelled'],
			['status-pending', 'inv_rates_wait'],
		]);
	});

	it('opens a copy to print, saves one to download, and says when it fails', async () => {
		Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
		const { card } = setup(['order.index']);
		await card.print(invoice, 'duplicate', false);
		expect(open).toHaveBeenCalled();
		await card.print(invoice, 'all', true);
		expect(click).toHaveBeenCalled();
		expect(card.busy()).toBeNull();
		const failing = setup(['order.index'], () => throwError(() => new Error('down')));
		await failing.card.print(invoice, 'original', false);
		expect(failing.notifier.showError).toHaveBeenCalled();
	});
});
