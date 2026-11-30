import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';

import { injectWalletQuery, type WalletOwnerRef } from '@core/orders/orders.gateway';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';
import { Pagination } from '@shared/ui/pagination/pagination';

import type { WalletViewEntry } from '@saha-textile/contracts';

/**
 * Wallet brief W8, W19 and W21 (approved 29–30 Nov): a customer or business account's wallet on its admin page, read only. The balance
 * in the Points page's own wallet block, one plain line (or, while a PayPal dispute holds some of it, what is held for
 * which order and what can be spent now), then each entry with its order and the document behind it. No Add or
 * Withdraw: the balance moves only through refunds and orders (Q2).
 */
@Component({
	selector: 'app-customer-wallet',
	templateUrl: './customer-wallet.html',
	imports: [TranslocoModule, Pagination, NgTemplateOutlet],
})
export class CustomerWallet {
	private readonly transloco = inject(TranslocoService);

	readonly owner = input<WalletOwnerRef | null>(null);
	/** W21: inside the business page's own card (its Wallet tab), so no card or title of its own. */
	readonly embedded = input(false);
	/** The plain line under the balance, said for a person or for a business account (W21). */
	readonly help = computed(() => (this.owner()?.kind === 'business' ? 'cwal_help_business' : 'cwal_help'));
	readonly page = signal(1);
	readonly query = injectWalletQuery(
		() => this.owner(),
		() => this.page(),
	);
	readonly view = computed(() => this.query.data() ?? null);

	inr(value: number): string {
		return rupees(value);
	}

	day(at: string): string {
		return shortDate(at);
	}

	/** "+₹4,680" in, "−₹5,000" out. */
	signed(value: number): string {
		return `${value < 0 ? '−' : '+'}${rupees(Math.abs(value))}`;
	}

	/** What an entry was, in words: a refund and why, a spend, or money taken back after a lost dispute. */
	what(entry: WalletViewEntry): string {
		if (entry.kind === 'refund')
			return this.transloco.translate(entry.reason ? `cwal_refund_${entry.reason}` : 'cwal_refund');
		return this.transloco.translate(`cwal_kind_${entry.kind}`, { order: entry.orderNumber });
	}
}
