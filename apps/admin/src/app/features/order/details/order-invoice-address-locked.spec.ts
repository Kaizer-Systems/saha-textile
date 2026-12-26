import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GeoGateway } from '@core/geo/geo.gateway';
import { ORDER_REFUSALS, saysRefusals } from '@core/orders/order-refusals.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';

import { OrderInvoiceAddressPopup } from './order-invoice-address-popup';

/**
 * Copy check 10 (owner, C1, 19 Dec 2026): once the order's tax invoice is issued the server keeps the invoice address
 * as the invoice printed it; the popup says so in the admin's words, with how to correct it.
 */

vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectGeoCountryQuery: () => ({ data: () => undefined }),
}));

function make(error: unknown) {
	const gateway = { setInvoiceAddress: vi.fn(() => throwError(() => error)) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: OrdersGateway, useValue: gateway },
			{ provide: GeoGateway, useValue: { pin: vi.fn(() => of(null)) } },
			{ provide: TranslocoService, useValue: { translate: saysRefusals(), getActiveLang: () => 'en' } },
		],
	});
	TestBed.overrideComponent(OrderInvoiceAddressPopup, { set: { imports: [], template: '' } });
	const c = TestBed.createComponent(OrderInvoiceAddressPopup).componentInstance;
	c.start({
		id: 'ord_1',
		revision: 3,
		currency: 'INR',
		buyer: { name: 'Asha Roy' },
		addresses: { billing: {}, delivery: {} },
	} as never);
	c.line1.set('1 College Street');
	c.city.set('Kolkata');
	c.subdivisionCode.set('WB');
	c.postalCode.set('700073');
	c.mobileText.set('98000 00000');
	return c;
}

describe('the invoice address popup once the invoice is issued (copy check 10)', () => {
	it('says the issued invoice keeps its address and how to correct it', async () => {
		const c = make({
			error: {
				error: { issues: [{ code: 'invoice_address_after_invoice', message: 'The tax invoice is issued' }] },
			},
		});
		await c.save();
		expect(c.error()).toBe(ORDER_REFUSALS.en['ord_invoice_address_locked']);
	});

	it('says which country the address must be in, and shows the server’s sentence for a refusal it doesn’t know', async () => {
		const c = make({
			error: { issues: [{ code: 'invoice_address_india', message: 'x', params: { countryCode: 'IN' } }] },
		});
		await c.save();
		expect(c.error()).toBe('The invoice address must be in this country: India.');
		const other = make({ error: { issues: [{ code: 'brand_new', message: 'Not today' }] } });
		await other.save();
		expect(other.error()).toBe('Not today');
	});
});
