import { Component, computed, inject, input, output } from '@angular/core';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';

import { RupeesPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';

import { type GiveBackWay, OrderGiveBack } from './order-give-back';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/** Opens "Give back ₹…" on a way; true once the money has gone back. */
export async function openGiveBack(modals: NgbModal, detail: AdminOrderDetail, way: GiveBackWay): Promise<boolean> {
	const popup = modals.open(OrderGiveBack, {
		centered: true,
		size: 'lg',
		windowClass: 'theme-modal',
		ariaLabelledBy: 'gb_title',
	});
	await (popup.componentInstance as OrderGiveBack).start(detail, way);
	return !!(await popup.result.catch(() => null));
}

/**
 * "Held: ₹2,100" (Order to Invoice brief, picture 3): money paid for pieces a stock-out note left out, still the buyer's,
 * waiting on the order page (and on their customer page and the Worklist) until someone gives it back the way they
 * chose, or uses it on another item. Giving back needs Order › Edit and Refund › Action, as Cancel and refund does.
 */
@Component({
	selector: 'app-order-money-held',
	imports: [TranslocoModule, RupeesPipe],
	templateUrl: './order-money-held.html',
})
export class OrderMoneyHeld {
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly detail = input.required<AdminOrderDetail>();
	/** May give money back: Order › Edit and Refund › Action, as Cancel and refund. */
	readonly canGiveBack = computed(() => {
		const held = this.auth.permissions();
		return held.includes('order.edit') && held.includes('refund.action');
	});
	/** Money went back: the page reads the order again. */
	readonly changed = output<void>();

	/** Unsettled money left; a cancelled order's money goes back with its cancel, so none is held there. */
	readonly held = computed(() => {
		const order = this.detail().order;
		const left = order.moneyLeft;
		return left && order.status !== 'cancelled' && !left.settledAt && left.amountINR > 0 ? left : null;
	});
	readonly name = computed(() => {
		const order = this.detail().order;
		return order.buyer?.name ?? order.addresses?.delivery?.fullName ?? '';
	});
	readonly first = computed(() => this.name().split(' ')[0] as string);
	/** How the buyer paid, for "Refund to their UPI". */
	readonly via = computed(() => {
		const last = [...this.detail().payments].reverse().find((payment) => payment.state === 'received');
		if (!last) return this.transloco.translate('mi_how_they_paid');
		if (last.method === 'gateway')
			return this.transloco.translate(last.gateway?.id === 'paypal' ? 'ord_via_paypal' : 'ord_via_inr_gateway');
		return this.transloco.translate(`ord_via_${last.method}`);
	});

	async giveBack(way: GiveBackWay): Promise<void> {
		if (await openGiveBack(this.modals, this.detail(), way)) this.changed.emit();
	}

	/** Picture 4: Create order for the same buyer, with the held money counted. */
	useForAnother(): void {
		void this.router.navigate(['/order/create'], { queryParams: { heldFrom: this.detail().order.id } });
	}
}
