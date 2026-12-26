import { Component, computed, inject, input } from '@angular/core';
import { RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';

import { paidViaKey } from '@core/orders/paid-via';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/**
 * "Money left over" (Order to Invoice brief, picture 5, "Nothing is lost from an order"): where held money of this
 * order went when the buyer chose another item. One sentence per use: how much, the order it went to (a link), the
 * day, whose choice, what that order holds and comes to, and what more was paid on it and how. Every figure is the
 * server's (`AdminOrderDetail.moneyUsed`); the card shows nothing until held money has been used. An order at a
 * location the reader may not see comes with its number, amount and day alone (`outOfReach`), and is not a link.
 */
@Component({
	selector: 'app-order-money-used',
	imports: [RouterModule, TranslocoModule],
	template: `
		@if (rows().length) {
			<div
				class="card"
				id="money_used"
			>
				<div class="card-body">
					<div class="title-header">
						<div class="d-flex align-items-center">
							<h5>{{ 'mu_title' | transloco }}</h5>
						</div>
					</div>
					@for (row of rows(); track $index) {
						<p
							class="small"
							[class.mb-0]="$last"
						>
							{{ 'mu_used_lead' | transloco: { amount: row.amount } }}
							@if (row.outOfReach) {
								<!-- An order at a location the reader may not see: named, never a link to "not found". -->
								<span class="text-nowrap">{{ row.orderNumber }}</span>
							} @else {
								<a
									class="text-nowrap"
									[routerLink]="['/order/details', row.orderId]"
								>
									{{ row.orderNumber }}
								</a>
							}
							{{ row.rest }}
							@if (row.more) {
								{{ row.more }}
							}
						</p>
					}
				</div>
			</div>
		}
	`,
})
export class OrderMoneyUsed {
	private readonly transloco = inject(TranslocoService);

	readonly detail = input.required<AdminOrderDetail>();

	readonly rows = computed(() => {
		const detail = this.detail();
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const order = detail.order;
		const name = order.buyer?.name ?? order.addresses?.delivery?.fullName ?? '';
		return (detail.moneyUsed ?? []).map((use) => {
			const facts = { day: shortDate(use.at), name, items: use.items.join(', '), total: rupees(use.totalINR) };
			const via = paidViaKey(use.morePaid);
			return {
				orderId: use.orderId,
				orderNumber: use.orderNumber,
				outOfReach: use.outOfReach === true,
				amount: rupees(use.amountINR),
				rest: t(use.items.length ? 'mu_used_rest' : 'mu_used_rest_plain', facts),
				more:
					use.morePaidINR > 0
						? via
							? t('mu_used_more', { amount: rupees(use.morePaidINR), via: t(via) })
							: t('mu_used_more_plain', { amount: rupees(use.morePaidINR) })
						: null,
			};
		});
	});
}
