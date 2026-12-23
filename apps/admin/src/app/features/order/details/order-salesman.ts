import { Component, computed, inject, input, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { COMMISSION_KEY, CommissionGateway, commissionProblemText } from '@core/commission/commission.gateway';
import { ORDERS_KEY } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { CounterSoldBy } from '@features/order/create-order/counter-sold-by';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';

import type { CounterSalesman, Order } from '@saha-textile/contracts';

/** A reason is at least this long, as the server asks. */
const REASON_MIN = 3;

/**
 * The order page's Salesman card (Salesman and commission brief; owner 23 Dec 2026): a counter bill names who sold it,
 * and whether Sales commission was worked out on it (both kept on the bill as they were when it was made). Changing
 * the salesman needs Order › Edit and a reason (S13) and goes in the order's history; the list offers only the bill's
 * own shop's staff, so it also needs the counter's permission, which reads that list. Bills not made at a counter have
 * no salesman and show no card.
 */
@Component({
	selector: 'app-order-salesman',
	imports: [ActsAtDirective, CounterSoldBy, FormsModule, TranslocoModule],
	templateUrl: './order-salesman.html',
})
export class OrderSalesmanCard {
	private readonly gateway = inject(CommissionGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly order = input.required<Order>();
	readonly canChange = computed(() => {
		// Edit orders alone: the change's own route asks it, and the staff list now opens for it too.
		return this.auth.permissions().includes('order.edit');
	});
	readonly picked = signal<CounterSalesman | null>(null);
	readonly reason = signal('');
	readonly saving = signal(false);
	/** Change waits for another person than the bill's and for a reason. */
	readonly ready = computed(() => {
		const picked = this.picked();
		return (
			!!picked &&
			picked.employeeId !== this.order().salesman?.employeeId &&
			this.reason().trim().length >= REASON_MIN
		);
	});
	private modal: NgbModalRef | null = null;

	open(template: TemplateRef<unknown>): void {
		this.picked.set(null);
		this.reason.set('');
		this.modal = this.modals.open(template, { centered: true });
	}

	async change(): Promise<void> {
		const picked = this.picked();
		if (!picked || !this.ready()) return;
		this.saving.set(true);
		try {
			await firstValueFrom(
				this.gateway.changeSalesman(this.order().id, {
					employeeId: picked.employeeId,
					reason: this.reason().trim(),
				}),
			);
			await this.queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
			await this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
			this.notifier.showSuccess(this.transloco.translate('ord_salesman_changed', { name: picked.name }));
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(commissionProblemText(error, this.transloco));
		} finally {
			this.saving.set(false);
		}
	}
}
