import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { firstValueFrom } from 'rxjs';

import { everyRow } from '@core/lists/every-row';
import { OrdersGateway, injectWalletQuery, type WalletOwnerRef, type WalletPeriod } from '@core/orders/orders.gateway';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';
import { yearStart } from '@features/purchasing/purchase-entry/differences-page';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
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
	imports: [TranslocoModule, Pagination, NgTemplateOutlet, ExportMenu],
})
export class CustomerWallet {
	private readonly transloco = inject(TranslocoService);
	private readonly gateway = inject(OrdersGateway);

	readonly owner = input<WalletOwnerRef | null>(null);
	/** W21: inside the business page's own card (its Wallet tab), so no card or title of its own. */
	readonly embedded = input(false);
	/** The plain line under the balance, said for a person or for a business account (W21). */
	readonly help = computed(() => (this.owner()?.kind === 'business' ? 'cwal_help_business' : 'cwal_help'));
	/** W21: the business statement's name in its export. */
	readonly title = input('');
	readonly page = signal(1);
	/** W21: a business account's tab is a statement for the financial year so far, from its opening balance. */
	readonly period = computed((): WalletPeriod | null => {
		if (!this.embedded() || this.owner()?.kind !== 'business') return null;
		const today = todayInIndia();
		return { from: yearStart(today), to: today };
	});
	readonly query = injectWalletQuery(
		() => this.owner(),
		() => this.page(),
		() => this.period(),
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

	/** W21: the whole statement of the period, for the page's usual Export: one row per entry, money as numbers. */
	readonly exportSource = async (): Promise<ExportSource | null> => {
		const owner = this.owner();
		const period = this.period();
		if (!owner || !period) return null;
		const title = this.title();
		let openingINR = 0;
		const entries = await everyRow(
			async (page) => {
				const part = await firstValueFrom(this.gateway.wallet(owner, page, period));
				openingINR = part.openingINR;
				return { rows: part.entries, total: part.total };
			},
			(entry) => entry.id,
			{ waits: true },
		);
		const t = (key: string) => this.transloco.translate(key);
		return {
			fileName: `${title || 'wallet'}-wallet_${period.from}_${period.to}`,
			title: `${title} · ${t('cwal_title')}`,
			header: [
				t('ord_col_date'),
				t('what'),
				t('ord_col_order'),
				t('document'),
				t('ord_col_amount'),
				t('balance'),
			],
			rows: entries.map((entry) => [
				istDay(entry.at),
				this.what(entry),
				entry.orderNumber,
				entry.document.number,
				entry.amountINR,
				entry.balanceAfterINR,
			]),
			filters: [{ label: t('cwal_opening_label'), value: rupees(openingINR) }],
			days: entries.map((entry) => istDay(entry.at)),
			asked: period,
			balance: { column: 5, words: 1, newestFirst: true },
			kinds: { 4: 'money', 5: 'money' },
			area: 'accounts',
		};
	};

	/** What an entry was, in words: a refund and why, a spend, or money taken back after a lost dispute. */
	what(entry: WalletViewEntry): string {
		if (entry.kind === 'refund')
			return this.transloco.translate(entry.reason ? `cwal_refund_${entry.reason}` : 'cwal_refund');
		return this.transloco.translate(`cwal_kind_${entry.kind}`, { order: entry.orderNumber });
	}
}
