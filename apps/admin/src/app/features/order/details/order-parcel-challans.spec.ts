import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderParcelChallans } from './order-parcel-challans';

import type { ParcelChallan } from '@saha-textile/contracts';

const challan = { id: 'dc_1', number: 'DC/26-27/000001', totalINR: 2500 } as ParcelChallan;

function setup(challans: ParcelChallan[], layout: 'cell' | 'card' | null = null, fail = false) {
	const orders = {
		deliveryChallanPdf: vi.fn(() => (fail ? throwError(() => new Error('down')) : of(new Blob(['%PDF'])))),
	};
	const notifier = { showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderParcelChallans,
			TranslocoTestingModule.forRoot({
				langs: {
					en: { ord_parcel_share: 'its share {{amount}}', ord_parcel_share_line: 'Its share: {{amount}}' },
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [
			{ provide: OrdersGateway, useValue: orders },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(OrderParcelChallans);
	fixture.componentRef.setInput('orderId', 'ord_1');
	fixture.componentRef.setInput('challans', challans);
	if (layout) fixture.componentRef.setInput('layout', layout);
	fixture.detectChanges();
	const text = () => (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ').trim();
	return { fixture, card: fixture.componentInstance, orders, notifier, text };
}

describe('a parcel’s delivery challans (Order to Invoice brief, picture 17)', () => {
	it('shows the number, a print icon named on hover and its share in the table, a dash when there is none', () => {
		const shown = setup([challan]);
		expect(shown.text()).toBe('DC/26-27/000001 its share ₹2,500.00');
		expect((shown.fixture.nativeElement as HTMLElement).querySelector('a')?.getAttribute('title')).toBe(
			'inv_print',
		);
		expect(setup([]).text()).toBe('—');
	});

	it('reads as two lines of the parcel’s card on a phone, and nothing when there is none', () => {
		expect(setup([challan], 'card').text()).toBe('ord_col_challan DC/26-27/000001 Its share: ₹2,500.00');
		expect(setup([], 'card').text()).toBe('');
	});

	it('prints the challan, and says when that failed', async () => {
		Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
		vi.spyOn(window, 'open').mockReturnValue(null);
		const ok = setup([challan]);
		await ok.card.print(challan);
		expect(ok.orders.deliveryChallanPdf).toHaveBeenCalledWith('ord_1', 'dc_1');
		expect(ok.card.busy()).toBe(false);
		const down = setup([challan], 'cell', true);
		await down.card.print(challan);
		expect(down.notifier.showError).toHaveBeenCalled();
		expect(down.card.busy()).toBe(false);
	});
});
