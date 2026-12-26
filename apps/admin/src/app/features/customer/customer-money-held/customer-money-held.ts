import { Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { injectMoneyHeldQuery, ORDERS_KEY, OrdersGateway, type WalletOwnerRef } from '@core/orders/orders.gateway';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { WORKLIST_KEYS } from '@core/worklist/worklist.gateway';
import { type GiveBackWay } from '@features/order/details/order-give-back';
import { openGiveBack } from '@features/order/details/order-money-held';
import { heldMoneyRights } from '@features/order/details/order-money-rights';

import type { MoneyHeldRow } from '@saha-textile/contracts';

/**
 * "Held: ₹2,400" on the customer's page and a business account's page (Order to Invoice brief, round 4, pictures 29
 * and 31, approved 23 Dec 2026): a row for each of their orders holding money left from pieces that couldn't go, shown
 * only while something is held. Each icon opens the order page's own "Give back ₹…" pop-up on that way; + opens Create
 * order for the same buyer with the money counted (picture 4). Made from the "Owed by the customer" card.
 */
@Component({
	selector: 'app-customer-money-held',
	templateUrl: './customer-money-held.html',
	imports: [TranslocoModule, RouterLink],
})
export class CustomerMoneyHeld {
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);
	private readonly gateway = inject(OrdersGateway);
	private readonly queries = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly owner = input<WalletOwnerRef | null>(null);
	/** A business account's name; a customer's page says the first name on their orders. */
	readonly name = input<string | null>(null);
	readonly query = injectMoneyHeldQuery(() => this.owner());
	readonly rows = computed(() => this.query.data() ?? []);
	readonly total = computed(() => this.rows().reduce((sum, row) => sum + Math.round(row.amountINR * 100), 0) / 100);
	readonly who = computed(() => this.name() ?? ((this.rows()[0]?.buyerName ?? '').split(' ')[0] as string));
	/** The order whose pop-up is opening, so its icons wait. */
	readonly busy = signal('');
	/**
	 * Give back: See orders and Give money back, by the one rule the order page's Held card uses, which is what the
	 * server's give-back route asks (`POST /admin/orders/:id/money-left/refund`).
	 */
	readonly canGiveBack = computed(() => heldMoneyRights(this.auth.permissions(), null).giveBack);
	/** Round 4 Q1 (approved): "Use it for another item" also needs Order › Create, as Create order itself does. */
	readonly canUseForAnother = computed(() => this.canGiveBack() && this.auth.permissions().includes('order.create'));

	inr(value: number): string {
		return rupees(value);
	}

	day(on: string): string {
		return shortDate(on);
	}

	/** "Refund to their UPI": how the buyer paid last, in the reader's words. */
	refundName(row: MoneyHeldRow): string {
		const via = row.via
			? this.transloco.translate(`ord_via_${row.via}`)
			: this.transloco.translate('mi_how_they_paid');
		return this.transloco.translate('mh_refund_own', { via });
	}

	/**
	 * "₹1,800 used on ST-2612-204417 on 11 Dec", in the reader's words, cut around the order number so it can be a link
	 * wherever the language puts it.
	 */
	usedWords(used: MoneyHeldRow['usedOn'][number]): { before: string; after: string } {
		const text = this.transloco.translate('mhc_used', {
			amount: rupees(used.amountINR),
			orderNumber: used.orderNumber,
			day: shortDate(used.at),
		});
		const at = text.indexOf(used.orderNumber);
		return at < 0
			? { before: `${text} `, after: '' }
			: { before: text.slice(0, at), after: text.slice(at + used.orderNumber.length) };
	}

	/** Opens the order's "Give back ₹…" pop-up on a way, read from the order as it is now. */
	async giveBack(row: MoneyHeldRow, way: GiveBackWay): Promise<void> {
		this.busy.set(row.orderId);
		try {
			const detail = await firstValueFrom(this.gateway.detail(row.orderId));
			if (await openGiveBack(this.modals, detail, way)) {
				await this.queries.invalidateQueries({ queryKey: ORDERS_KEY });
				await this.queries.invalidateQueries({ queryKey: WORKLIST_KEYS.all });
			}
		} finally {
			this.busy.set('');
		}
	}

	/** Picture 4: Create order for the same buyer, with this order's held money counted. */
	useForAnother(row: MoneyHeldRow): void {
		void this.router.navigate(['/order/create'], { queryParams: { heldFrom: row.orderId } });
	}
}
