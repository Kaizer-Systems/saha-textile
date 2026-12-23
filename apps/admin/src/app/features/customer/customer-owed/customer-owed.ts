import { Component, computed, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { injectOwedQuery, type WalletOwnerRef } from '@core/orders/orders.gateway';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';

/**
 * Wallet brief W19 (approved 30 Nov): "Owed by the customer", shown on the customer's page only when they owe something
 * after a lost PayPal dispute: the case, the order, what was owed, paid back and left, and where it stands. Payments
 * and write-offs are recorded on the order.
 */
@Component({
	selector: 'app-customer-owed',
	templateUrl: './customer-owed.html',
	imports: [TranslocoModule],
})
export class CustomerOwed {
	readonly owner = input<WalletOwnerRef | null>(null);
	readonly query = injectOwedQuery(() => this.owner());
	readonly rows = computed(() => this.query.data() ?? []);

	inr(value: number): string {
		return rupees(value);
	}

	day(on: string): string {
		return shortDate(on);
	}
}
