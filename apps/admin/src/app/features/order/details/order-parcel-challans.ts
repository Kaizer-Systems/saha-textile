import { Component, inject, input, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { orderProblem } from '@core/orders/order-refusal';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { openPdf } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import type { ParcelChallan } from '@saha-textile/contracts';

/**
 * A parcel's delivery challans in the order page's Shipments card (Order to Invoice brief, picture 17, approved
 * 2026-12-22): each challan's number with a print icon and "its share ₹…"; a row's cell on a wide screen, two lines of
 * the parcel's small card on a phone. A parcel that carries a whole invoice has none (a dash in the table).
 */
@Component({
	selector: 'app-order-parcel-challans',
	imports: [TranslocoModule],
	templateUrl: './order-parcel-challans.html',
})
export class OrderParcelChallans {
	private readonly orders = inject(OrdersGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly orderId = input.required<string>();
	readonly challans = input.required<readonly ParcelChallan[]>();
	/** `cell`: the table's Delivery challan column; `card`: lines of the phone's parcel card. */
	readonly layout = input<'cell' | 'card'>('cell');
	readonly busy = signal(false);

	/** "₹2,500.00": a share to the paisa. */
	inr(value: number): string {
		return `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
	}

	async print(challan: ParcelChallan): Promise<void> {
		this.busy.set(true);
		try {
			openPdf(await firstValueFrom(this.orders.deliveryChallanPdf(this.orderId(), challan.id)));
		} catch (error) {
			this.notifier.showError(orderProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
