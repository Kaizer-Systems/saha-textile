import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { cashShortWords } from '@core/accounts/books-refusal';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { type OwnWay, ownChoice, type RefundRowChoice } from '@core/accounts/refund-choice';
import { refundTableOf, tableWays } from '@core/accounts/refund-table';
import { refundProblemKey } from '@core/accounts/refund-vouchers.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { ORDERS_KEY, OrdersGateway } from '@core/orders/orders.gateway';
import { apiIssues, rupees } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { readPayingLedgers, type NoLedgers } from '../../accounts/cash-bank-ledgers';
import { RefundWaysTable } from '../../accounts/refund-ways-table';

import type { AdminOrderDetail, Ledger, MoneyLeftRefundWrite } from '@saha-textile/contracts';

/** Refusals that mean the screen's copy of the order is old: it is read again before the person can press again. */
const STALE: readonly string[] = ['order_changed', 'money_left_none'];

/** The Held card's three ways back (picture 3); each row of the refund table starts on it. */
export type GiveBackWay = 'own' | 'wallet' | 'bank_transfer';

/**
 * "Give back ₹2,100" (Order to Invoice brief, picture 3's Held card): money held for left-out pieces goes back the way
 * the buyer chose. The refund table is Cancel and refund's own (19 Dec 2026): one row per payment, its share of the
 * held money, each back its own way; every row starts on the way the card's button named. The bad piece was the shop's
 * fault, so a PayPal mark-up goes back too.
 */
@Component({
	selector: 'app-order-give-back',
	imports: [TranslocoModule, RefundWaysTable],
	templateUrl: './order-give-back.html',
})
export class OrderGiveBack {
	readonly modal = inject(NgbActiveModal);
	private readonly http = inject(HttpClient);
	private readonly ledgerGateway = inject(LedgerGateway);
	private readonly auth = inject(AuthStore);
	private readonly orders = inject(OrdersGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	readonly detail = signal<AdminOrderDetail | null>(null);
	readonly rowChoices = signal<Readonly<Record<string, RefundRowChoice>>>({});
	readonly cashLedgers = signal<Ledger[]>([]);
	readonly bankLedgers = signal<Ledger[]>([]);
	/** Why a way back has no account to pay from, once they were read. */
	readonly noLedgers = signal<NoLedgers | null>(null);
	readonly saving = signal(false);
	readonly error = signal<string | null>(null);
	readonly rupees = rupees;

	readonly amount = computed(() => this.detail()?.order.moneyLeft?.amountINR ?? 0);
	private readonly paid = computed(() =>
		(this.detail()?.payments ?? []).filter((p) => p.state === 'received' && p.amountINR > 0 && !!p.receiptNumber),
	);
	readonly table = computed(() =>
		refundTableOf({
			payments: this.paid(),
			partINR: this.amount(),
			offINR: 0,
			lots: this.detail()?.giftCardRefunds,
			markup: { percent: this.detail()?.order.currencyRecord?.markupPercent ?? 0, ours: true },
			t: this.t,
			money: rupees,
		}),
	);
	/** The wallet is offered for rupee money only to an order with a customer account to hold it. */
	readonly walletAskable = computed(() => {
		const buyer = this.detail()?.order.buyer;
		return !!(buyer?.kind === 'business' ? buyer.businessId : buyer?.customerId);
	});
	private readonly rows = computed(() =>
		tableWays(this.table(), this.rowChoices(), { cash: this.cashLedgers(), bank: this.bankLedgers() }),
	);
	/** Every rupee row has its way filled in (a reference typed, the buyer's request for the wallet). */
	readonly ready = computed(() => this.amount() > 0 && this.rows().every(({ way }) => way !== null));

	/** The way the card's button named; kept so the rows start on it again after the order is read again. */
	private way: GiveBackWay = 'own';

	/**
	 * Every rupee row starts on the way the card's button named (the wallet only for a buyer with an account). A row
	 * already chosen for keeps its way and what was typed in it.
	 */
	private seed(chosen: Readonly<Record<string, RefundRowChoice>> = {}): void {
		const allowed = (how: string): boolean => how !== 'wallet' || this.walletAskable();
		const choices: Record<string, RefundRowChoice> = {};
		for (const row of this.table()?.rows ?? []) {
			// Only a rupee row has a way to choose (a gift card's or PayPal's share goes back its own way).
			if (row.kind !== 'rupee') continue;
			const mine = chosen[row.paymentId];
			if (mine && allowed(mine.how)) choices[row.paymentId] = mine;
			else if (this.way !== 'own' && allowed(this.way))
				choices[row.paymentId] = { ...ownChoice(row.own as OwnWay), open: true, how: this.way };
		}
		this.rowChoices.set(choices);
	}

	async start(detail: AdminOrderDetail, way: GiveBackWay): Promise<void> {
		this.way = way;
		// The rows take the pressed way before the first paint; the ledgers for a bank transfer follow (OA-20).
		this.detail.set(detail);
		this.seed();
		const { cash, bank, why } = await readPayingLedgers(this.ledgerGateway, this.auth.permissions());
		this.bankLedgers.set(bank);
		this.cashLedgers.set(cash);
		this.noLedgers.set(why);
	}

	/**
	 * The order changed meanwhile (OA-05): it is read again, and the pop-up goes on from what it now holds. `none` when
	 * the order says nothing is held on it any more; `unread` when it could not be read, so nothing is known and the
	 * pop-up keeps what was typed.
	 */
	private async readAgain(orderId: string): Promise<'held' | 'none' | 'unread'> {
		await this.queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
		const fresh = await firstValueFrom(this.orders.detail(orderId)).catch(() => null);
		if (!fresh) return 'unread';
		const left = fresh.order.moneyLeft;
		if (!left || left.settledAt || left.amountINR <= 0 || fresh.order.status === 'cancelled') return 'none';
		this.detail.set(fresh);
		// What was picked and typed stays: a second press must not send the money back another way than was chosen.
		this.seed(this.rowChoices());
		return 'held';
	}

	async give(): Promise<void> {
		const detail = this.detail();
		if (!detail || !this.ready()) return;
		this.saving.set(true);
		this.error.set(null);
		const rows = this.rows();
		const write: MoneyLeftRefundWrite = {
			revision: detail.order.revision,
			// With no rupee money to choose for, gift card money goes back to its cards and PayPal or wallet money to the wallet.
			refund: rows.length
				? {
						how: 'each',
						payments: rows.map(({ row, way }) => ({
							paymentId: row.paymentId,
							way: way as NonNullable<typeof way>,
						})),
					}
				: this.paid().some((p) => p.method === 'giftCard')
					? { how: 'gift_card' }
					: { how: 'wallet', buyerAsked: null },
		};
		try {
			await firstValueFrom(
				this.http.post(
					`${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(detail.order.id)}/money-left/refund`,
					write,
				),
			);
			this.saving.set(false);
			this.modal.close(true);
		} catch (error) {
			const code = apiIssues(error)[0]?.code ?? '';
			const words =
				cashShortWords(error, (key, values) => this.t(key, values)) ??
				this.t(refundProblemKey(code) ?? 'gb_failed');
			const now = STALE.includes(code) ? await this.readAgain(detail.order.id) : null;
			this.saving.set(false);
			if (now === 'none') {
				// Nothing is held any more: the page, already read again, shows the order as it is.
				this.notifier.showError(this.t('gb_none'));
				this.modal.dismiss();
				return;
			}
			this.error.set(now === null ? words : this.t(now === 'held' ? 'ships_from_changed' : 'ord_changed_unread'));
		}
	}
}
