import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';

import { OrderStatusPopup } from './order-status-popup';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/**
 * Shipped › Export (locations and money brief §6, decision 7; picture new-shipment-export): a bordered Export block
 * with the shipping bill and port, only while export is on and the parcel goes abroad.
 */

const detail = (exportShipment: boolean) =>
	({
		order: { id: 'ord_1', orderNumber: 'SO/26-27/000188', status: 'packed', revision: 4, lines: [{ quantity: 1 }] },
		payments: [],
		shipments: [],
		allowedNext: [{ to: 'shipped', allowed: true, reason: null, needs: [], warning: null, tells: [] }],
		...(exportShipment ? { exportOn: true, exportShipment: true } : {}),
	}) as unknown as AdminOrderDetail;

/** The pop-up reads the order again as it opens (owner, 23 Dec 2026). */
const settled = () => new Promise<void>((done) => setTimeout(done));

function setup() {
	const orders = {
		// The server still has the order as the page shows it.
		detail: vi.fn((_id: string) => of(popup.detail())),
		changeStatus: vi.fn((..._args: [string, { shipped?: Record<string, unknown> | null }]) => of({ id: 'ord_1' })),
		addParcel: vi.fn((..._args: [string, { shipped?: Record<string, unknown> | null }]) => of({ id: 'ord_1' })),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [OrderStatusPopup, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: RefundVouchersGateway, useValue: { setOff: () => of(null) } },
			{ provide: LedgerGateway, useValue: { chart: () => of({ groups: [], ledgers: [] }) } },
			// The person holds every permission a step can ask (the pop-up greys a step they may not make).
			{
				provide: AuthStore,
				useValue: { permissions: () => ['order.update', 'order.ship', 'order.cancel', 'refund.action'] },
			},
		],
	});
	const fixture = TestBed.createComponent(OrderStatusPopup);
	const popup: OrderStatusPopup = fixture.componentInstance;
	return { fixture, popup, orders, el: fixture.nativeElement as HTMLElement };
}

const courier = (popup: OrderStatusPopup) => {
	popup.courierName.set('DHL Express');
	popup.trackingNumber.set('4417 0981 22');
	popup.shippedOn.set('2026-12-05');
};

describe('Shipped › Export', () => {
	it('is not there while export is off, and Shipped sends no export details', async () => {
		const { fixture, popup, orders, el } = setup();
		popup.start(detail(false));
		await settled();
		popup.pickStatus({ value: 'shipped' } as never);
		fixture.detectChanges();
		expect(el.querySelector('#ship_export')).toBeNull();
		courier(popup);
		await popup.save();
		expect(orders.changeStatus.mock.calls[0]?.[1].shipped).not.toHaveProperty('export');
	});

	it('shows the drawn block for a parcel going abroad and needs the shipping bill and port', async () => {
		const { fixture, popup, orders, el } = setup();
		popup.start(detail(true));
		await settled();
		popup.pickStatus({ value: 'shipped' } as never);
		fixture.detectChanges();
		const block = el.querySelector('#ship_export') as HTMLElement;
		expect(block.className).toContain('border');
		expect(block.querySelector('h6')?.textContent?.trim()).toBe('en.ord_export');
		expect([...block.querySelectorAll('.form-label-title')].map((l) => l.textContent?.replace(/\s+/g, ''))).toEqual(
			['en.ord_export_bill*', 'en.ord_export_port*'],
		);
		courier(popup);
		expect(popup.canSave()).toBe(false);
		popup.billNumber.set(' 5512309 ');
		popup.billDate.set('2026-12-05');
		popup.portCode.set('CCU');
		expect(popup.canSave()).toBe(false);
		popup.portCode.set(' inccu4 ');
		expect(popup.canSave()).toBe(true);
		popup.billDate.set('');
		expect(popup.canSave()).toBe(false);
		popup.billDate.set('2026-12-05');
		popup.billNumber.set(' ');
		expect(popup.canSave()).toBe(false);
		popup.billNumber.set(' 5512309 ');
		await popup.save();
		expect(orders.changeStatus.mock.calls[0]?.[1].shipped).toMatchObject({
			export: { shippingBillNumber: '5512309', shippingBillDate: '2026-12-05', portCode: 'INCCU4' },
		});
	});

	it('asks for it on a later parcel too', async () => {
		const { popup, orders } = setup();
		popup.startParcel(detail(true));
		await settled();
		courier(popup);
		expect(popup.canSave()).toBe(false);
		popup.billNumber.set('5512310');
		popup.portCode.set('INCCU4');
		expect(popup.exporting()).toBe(true);
		// The shipping bill's day is picked, like the day it was sent.
		expect(popup.canSave()).toBe(false);
		popup.billDate.set('2026-12-05');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(orders.addParcel.mock.calls[0]?.[1].shipped).toMatchObject({
			export: { shippingBillNumber: '5512310', shippingBillDate: '2026-12-05', portCode: 'INCCU4' },
		});
	});
});
