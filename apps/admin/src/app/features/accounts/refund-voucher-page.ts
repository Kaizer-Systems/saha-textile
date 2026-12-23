import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { REFUND_VOUCHER_KEYS, RefundVouchersGateway, refundProblemKey } from '@core/accounts/refund-vouchers.gateway';
import { dateWords } from '@core/i18n/date-language';
import { ORDERS_KEY, OrdersGateway } from '@core/orders/orders.gateway';
import { apiProblem, openPdf, rupees as wholeRupees } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import { editLogHistory } from './edit-log-rows';
import { HistoryList } from './history-list';
import { rupees } from './ledger-helpers';
import { RefundByHandPopup } from './refund-by-hand-popup';

import type { Ledger, RefundVoucher } from '@saha-textile/contracts';

/**
 * A refund voucher (accounts brief C2, as drawn): what it gives back and why, its edit log and what it changed.
 * Made with the refund and never edited; a refund the gateway refused is tried again or paid by bank transfer.
 * B7-RF3 (owner, 22 Dec 2026; picture r7-rf3-voucher): a refused one shows the gateway's answer in its details, its
 * words in the Edit Log's Why, and what is still due in What it changed.
 */
@Component({
	selector: 'app-refund-voucher-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, HistoryList],
	templateUrl: './refund-voucher-page.html',
})
export class RefundVoucherPage {
	private readonly gateway = inject(RefundVouchersGateway);
	private readonly orders = inject(OrdersGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly busy = signal(false);
	/** The cash and bank ledgers Pay by bank transfer offers, read once. */
	readonly payFrom = signal<readonly Ledger[]>([]);
	readonly inr = (value: number) => rupees(Math.round(value * 100));
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly voucher = injectQuery(() => ({
		queryKey: REFUND_VOUCHER_KEYS.one(this.id()),
		queryFn: () => firstValueFrom(this.gateway.get(this.id())),
		enabled: !!this.id(),
	}));
	readonly log = injectQuery(() => ({
		queryKey: REFUND_VOUCHER_KEYS.log(this.id()),
		queryFn: () => firstValueFrom(this.gateway.log(this.id())),
		enabled: !!this.id(),
	}));
	private readonly orderId = computed(() => this.voucher.data()?.orderId ?? '');
	readonly order = injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'detail', this.orderId()],
		queryFn: () => firstValueFrom(this.orders.detail(this.orderId())),
		enabled: !!this.orderId(),
	}));
	readonly pieces = computed(() => (this.order.data()?.order.lines ?? []).reduce((sum, l) => sum + l.quantity, 0));
	/** B9-HIST: the log as the voucher page's History. */
	readonly history = computed(() => {
		this.lang();
		return editLogHistory(this.log.data() ?? [], (key, params) => this.transloco.translate(key, params), this.inr);
	});
	/** Try again or pay by hand: only while the money hasn't gone back, and only with the right to refund. */
	readonly canAct = computed(
		() =>
			!!this.voucher.data() &&
			this.voucher.data()?.status !== 'refunded' &&
			this.auth.permissions().includes('refund.action'),
	);

	/**
	 * What it changed on its receipt: refunded; or, while the gateway refused it or has not answered, what is still due
	 * (B7-RF3: "Not refunded yet: ₹3,250 still due"); a set-off reads as before.
	 */
	receiptChange(v: Pick<RefundVoucher, 'status' | 'amountINR' | 'markupINR'>): string {
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		if (v.status === 'refunded') return t('rf_changed_refunded');
		if (v.status === 'kept') return t('rf_changed_not_yet');
		return t('rf_changed_still_due', { amount: wholeRupees(v.amountINR + v.markupINR) });
	}

	day(iso: string): string {
		return dateWords(
			new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', {
				day: 'numeric',
				month: 'short',
				year: 'numeric',
			}),
		);
	}

	private async run(work: () => Promise<void>, done: string | null = null): Promise<void> {
		this.busy.set(true);
		try {
			await work();
			await this.queryClient.invalidateQueries({ queryKey: REFUND_VOUCHER_KEYS.one(this.id()) });
			await this.queryClient.invalidateQueries({ queryKey: REFUND_VOUCHER_KEYS.log(this.id()) });
			if (done) this.notifier.showSuccess(this.transloco.translate(done));
		} catch (error) {
			const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
			const refusal = refundProblemKey(message);
			this.notifier.showError(refusal ? this.transloco.translate(refusal) : message);
		} finally {
			this.busy.set(false);
		}
	}

	print(): Promise<void> {
		return this.run(async () => openPdf(await firstValueFrom(this.gateway.pdf(this.id()))));
	}

	retry(): Promise<void> {
		return this.run(async () => void (await firstValueFrom(this.gateway.retry(this.id()))), 'rf_retried');
	}

	/** Pay by bank transfer: the popup pays it and closes with the voucher; the page then reads it again. */
	async openByHand(): Promise<void> {
		const popup = this.modals.open(RefundByHandPopup, { centered: true });
		this.payFrom.set(await (popup.componentInstance as RefundByHandPopup).start(this.id(), this.payFrom()));
		if (await popup.result.catch(() => null)) await this.run(async () => undefined, 'rf_paid_by_hand');
	}
}
