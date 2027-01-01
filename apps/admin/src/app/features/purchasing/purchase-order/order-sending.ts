import { inject, Injectable } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderSend } from './order-send';

import type { PurchaseOrder } from '@saha-textile/contracts';

/** Opens the window an order is sent to its supplier from, with the supplier's address filled in. */
@Injectable({ providedIn: 'root' })
export class OrderSending {
	private readonly gateway = inject(PurchasingGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);

	/** The order as it was sent, or null when the window was left. */
	async send(order: PurchaseOrder): Promise<PurchaseOrder | null> {
		let email: string | null = null;
		try {
			email = (await firstValueFrom(this.gateway.supplier(order.supplierId))).email;
		} catch {
			// The supplier's address is typed by hand then.
		}
		const popup = this.modals.open(OrderSend, {
			size: 'lg',
			windowClass: 'theme-modal modal-lg',
			ariaLabelledBy: 'order_send_title',
		});
		(popup.componentInstance as OrderSend).start(order, email);
		return (await popup.result.catch(() => null)) as PurchaseOrder | null;
	}

	/** Orders ticked to go out again once their supplier's details changed: one window after the other. */
	async again(ids: readonly string[]): Promise<void> {
		for (const id of ids) {
			try {
				await this.send(await firstValueFrom(this.gateway.order(id)));
			} catch (error) {
				// The new details are saved all the same, and the order can be sent from its own page.
				this.notifier.showError(purchaseRefusal(error, this.transloco));
			}
		}
		if (ids.length) void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.orders });
	}
}
