import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { InvoiceExportPopup } from './invoice-export-popup';
import { OrderInvoicesCard } from './order-invoices';

import type { TaxInvoice } from '@saha-textile/contracts';

/**
 * An export invoice's details (locations and money brief §6, decision 7; picture new-invoice-export): under the LUT or
 * paying IGST, the LUT, the currency and its rate. Only an invoice made while export was on has them.
 */

const LUT = { arn: 'AD190326001234X', validTill: '2027-03-31' };
const invoice = (exported: TaxInvoice['export'] | undefined) =>
	({
		id: 'ti_1',
		orderId: 'ord_1',
		number: 'INV/26-27/000311',
		date: '2026-12-05',
		status: 'issued',
		shipmentId: 'shp_1',
		ratesPendingCa: true,
		// Picture 17: the card's line counts the pieces and names the place.
		lines: [{ quantity: 1, unit: 'PCS' }],
		locationName: 'Barasat warehouse',
		totalINR: 2100,
		...(exported === undefined ? {} : { export: exported }),
	}) as unknown as TaxInvoice;

function popup(exported: TaxInvoice['export'] | undefined) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			InvoiceExportPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: { inv_export_lut_value: '{{arn}} · valid till {{till}}' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [{ provide: NgbActiveModal, useValue: { dismiss: vi.fn() } }],
	});
	const fixture = TestBed.createComponent(InvoiceExportPopup);
	fixture.componentInstance.invoice.set(invoice(exported));
	fixture.detectChanges();
	return { fixture, popup: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
}

const value = (el: HTMLElement, id: string) => (el.querySelector(id) as HTMLInputElement).value;

describe('the invoice’s export details', () => {
	it('shows an invoice under the LUT as drawn: the choice, the LUT and the currency with its rate', () => {
		const { el } = popup({ basis: 'lut', lut: LUT, currency: 'USD', rateINR: 84.23 });
		expect(el.querySelector('#invoice_export_popup_title')?.textContent?.trim()).toBe('inv_export_title');
		const radios = [...el.querySelectorAll<HTMLInputElement>('input[type=radio]')];
		expect(radios.map((r) => [r.id, r.checked, r.disabled])).toEqual([
			['inv_export_basis_lut', true, true],
			['inv_export_basis_igst', false, true],
		]);
		expect(el.textContent).toContain('inv_export_printed_lut');
		expect(value(el, '#inv_export_lut')).toBe('AD190326001234X · valid till 31 Mar 2027');
		expect(value(el, '#inv_export_currency')).toBe('USD');
		expect(value(el, '#inv_export_rate')).toBe('inv_export_rate');
	});

	it('an invoice paying IGST in rupees has no LUT and no rate', () => {
		const { el, popup: p } = popup({ basis: 'igst', lut: null, currency: 'INR', rateINR: null });
		expect(el.querySelector<HTMLInputElement>('#inv_export_basis_igst')?.checked).toBe(true);
		expect(el.textContent).toContain('inv_export_printed_igst');
		expect(value(el, '#inv_export_lut')).toBe('—');
		expect(value(el, '#inv_export_rate')).toBe('—');
		expect(p.rate()).toBeNull();
	});

	it('works its rate to four places and shows nothing for an invoice with no export details', () => {
		expect(popup({ basis: 'lut', lut: LUT, currency: 'EUR', rateINR: 91.25 }).popup.rate()).toBe('91.2500');
		const { el, popup: p } = popup(undefined);
		expect(p.details()).toBeNull();
		expect(el.querySelector('input')).toBeNull();
	});
});

describe('the order page’s invoice card', () => {
	function card(invoices: TaxInvoice[]) {
		const instance = { invoice: signal<TaxInvoice | null>(null) };
		const modals = { open: vi.fn(() => ({ componentInstance: instance })) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [OrderInvoicesCard, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [
				provideRouter([]),
				provideTanStackQuery(new QueryClient()),
				{ provide: InvoicesGateway, useValue: { forOrder: () => of(invoices), pdf: vi.fn() } },
				{ provide: OrdersGateway, useValue: { sendTaxInvoice: vi.fn() } },
				{ provide: AuthStore, useValue: { permissions: signal(['order.index']) } },
				{ provide: NotificationService, useValue: { showError: vi.fn() } },
				{ provide: NgbModal, useValue: modals },
			],
		});
		const fixture = TestBed.createComponent(OrderInvoicesCard);
		fixture.componentRef.setInput('orderId', 'ord_1');
		return { fixture, modals, instance, el: fixture.nativeElement as HTMLElement };
	}

	it('offers Export details only on an export invoice, opening its details', async () => {
		const exported = invoice({ basis: 'lut', lut: LUT, currency: 'USD', rateINR: 84.23 });
		const { fixture, modals, instance, el } = card([exported]);
		fixture.detectChanges();
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(el.querySelector('#inv_export_ti_1')).not.toBeNull();
		});
		(el.querySelector('#inv_export_ti_1') as HTMLElement).click();
		expect(modals.open).toHaveBeenCalledWith(InvoiceExportPopup, expect.objectContaining({ size: 'lg' }));
		expect(instance.invoice()).toBe(exported);
		const plain = card([invoice(undefined)]);
		plain.fixture.detectChanges();
		await vi.waitFor(() => {
			plain.fixture.detectChanges();
			expect(plain.el.querySelector('h5')).not.toBeNull();
		});
		expect(plain.el.querySelector('#inv_export_ti_1')).toBeNull();
	});
});
