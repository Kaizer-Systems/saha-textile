import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GeoGateway } from '@core/geo/geo.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PostalAddressForm } from '@shared/ui/postal-address-form/postal-address-form';

import { OrderCheckout } from './checkout/order-checkout';
import { OrderInvoiceAddressPopup } from './details/order-invoice-address-popup';

import type { SavedAddressRow } from '@saha-textile/contracts';

/**
 * Names and addresses start each word with a capital when left (brief 26 B10): the Indian invoice address of an
 * order abroad, at checkout and in the invoice address pop-up. The PIN code is left as typed. NC (owner, 5 Dec
 * 2026): the street and the city keep their linking words small.
 */

vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectGeoCountryQuery: () => ({
		data: () => ({ subdivisions: [{ code: 'WB', name: 'West Bengal', gstStateCode: '19' }] }),
	}),
}));

const LANGUAGE = TranslocoTestingModule.forRoot({
	langs: { en: {} },
	translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
	preloadLangs: true,
});
const typeAndLeave = (box: HTMLInputElement, value: string) => {
	box.value = value;
	box.dispatchEvent(new Event('input'));
	box.dispatchEvent(new Event('blur'));
	return box.value;
};
const turns = async (redraw: () => void) => {
	for (let i = 0; i < 4; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		redraw();
	}
};

describe('the invoice address pop-up on leaving a field (B10)', () => {
	it('capitalises the name, street and city, and leaves the PIN code as typed', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [OrderInvoiceAddressPopup, LANGUAGE],
			providers: [
				{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
				{ provide: OrdersGateway, useValue: {} },
				{ provide: GeoGateway, useValue: { pin: vi.fn(() => of(null)) } },
			],
		});
		const fixture = TestBed.createComponent(OrderInvoiceAddressPopup);
		fixture.detectChanges();
		await fixture.whenStable();
		const popup = fixture.componentInstance;
		const box = (id: string) => fixture.nativeElement.querySelector(`#${id}`) as HTMLInputElement;
		expect([
			typeAndLeave(box('inv_name'), 'asha roy'),
			typeAndLeave(box('inv_street'), '4 park street, behind the lake'),
			typeAndLeave(box('inv_city'), 'kolkata'),
			typeAndLeave(box('inv_pin'), '700016'),
		]).toEqual(['Asha Roy', '4 Park Street, behind the Lake', 'Kolkata', '700016']);
		expect([popup.fullName(), popup.line1(), popup.city()]).toEqual([
			'Asha Roy',
			'4 Park Street, behind the Lake',
			'Kolkata',
		]);
	});
});

describe('the checkout’s Indian invoice address on leaving a field (B10)', () => {
	it('capitalises the name, street and city of an order going abroad', async () => {
		const london = {
			id: 'addr_lon',
			label: 'London',
			isDefault: false,
			fullName: 'Kavita Iyer',
			line1: '10 Baker Street',
			city: 'London',
			state: '',
			postalCode: 'NW1 6XE',
			country: 'GB',
			countryCode: 'GB',
			mobile: { countryCallingCode: '44', number: '7700900123' },
		} as SavedAddressRow;
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [OrderCheckout, LANGUAGE],
			providers: [
				provideRouter([]),
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{
					provide: OrdersGateway,
					useValue: { buyerAddresses: vi.fn(() => of([london])), checkoutQuote: vi.fn(() => NEVER) },
				},
				{ provide: NgbModal, useValue: { open: vi.fn() } },
				{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
				{ provide: AuthStore, useValue: { permissions: signal(['order.create']) } },
			],
		});
		TestBed.overrideComponent(OrderCheckout, {
			remove: { imports: [PostalAddressForm] },
			add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
		});
		const draft = TestBed.inject(OrderDraftStore);
		draft.clear();
		draft.setBuyer({
			kind: 'person',
			customer: { id: 'cus_1', name: 'Kavita Iyer', email: 'k@x.test', phone: null },
		} as never);
		draft.add({ productId: 'p1', variationId: null, quantity: 1, soldBy: 'piece' });
		const fixture = TestBed.createComponent(OrderCheckout);
		const page = fixture.componentInstance;
		fixture.detectChanges();
		await turns(() => fixture.detectChanges());
		page.deliveryPick.set({ kind: 'saved', id: 'addr_lon' });
		await turns(() => fixture.detectChanges());
		expect(page.bothAbroad()).toBe(true);
		const box = (id: string) => fixture.nativeElement.querySelector(`#${id}`) as HTMLInputElement;
		expect([
			typeAndLeave(box('inv_ck_name'), 'kavita iyer'),
			typeAndLeave(box('inv_ck_street'), '12 rash behari avenue, near the metro'),
			typeAndLeave(box('inv_ck_city'), 'kolkata'),
		]).toEqual(['Kavita Iyer', '12 Rash Behari Avenue, near the Metro', 'Kolkata']);
		expect(page.invoice()).toMatchObject({
			fullName: 'Kavita Iyer',
			line1: '12 Rash Behari Avenue, near the Metro',
			city: 'Kolkata',
		});
		draft.clear();
	});
});
