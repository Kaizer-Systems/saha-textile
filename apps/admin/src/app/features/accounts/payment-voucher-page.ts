import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SELF_INVOICE_KEYS, SelfInvoicesGateway, selfInvoiceProblemKey } from '@core/accounts/self-invoices.gateway';
import { dateWords } from '@core/i18n/date-language';
import { apiProblem, openPdf } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ReasonPopup } from '@features/purchasing/shared/reason-popup';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import { payingLedgerNames } from './cash-bank-ledgers';
import { editLogHistory } from './edit-log-rows';
import { HistoryList } from './history-list';
import { rupees } from './ledger-helpers';

import type { PaymentVoucher } from '@saha-textile/contracts';

/**
 * A payment voucher (decision D5, Rule 52 for reverse charge): who was paid, how, against which self-invoice or bill,
 * the reverse-charge tax where it applies, its print and edit log. Made with the payment, never edited.
 */
@Component({
	selector: 'app-payment-voucher-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, HistoryList],
	templateUrl: './payment-voucher-page.html',
})
export class PaymentVoucherPage {
	private readonly gateway = inject(SelfInvoicesGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly auth = inject(AuthStore);
	private readonly ledgers = inject(LedgerGateway);

	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly busy = signal(false);
	readonly inr = (value: number) => rupees(Math.round(value * 100));
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly voucher = injectQuery(() => ({
		queryKey: SELF_INVOICE_KEYS.voucher(this.id()),
		queryFn: () => firstValueFrom(this.gateway.voucher(this.id())),
		enabled: !!this.id(),
	}));
	/** The bank or cash each payment left from, by name. */
	readonly paidFrom = injectQuery(() => ({
		queryKey: ['paying-ledger-names'],
		queryFn: () => payingLedgerNames(this.ledgers, this.auth.permissions()),
		enabled: !!this.voucher.data()?.paidFromLedgerId,
	}));
	readonly log = injectQuery(() => ({
		queryKey: SELF_INVOICE_KEYS.voucherLog(this.id()),
		queryFn: () => firstValueFrom(this.gateway.voucherLog(this.id())),
		enabled: !!this.id(),
	}));
	/** B9-HIST: the log as the voucher page's History. */
	readonly history = computed(() => {
		this.lang();
		return editLogHistory(this.log.data() ?? [], (key, params) => this.transloco.translate(key, params), this.inr);
	});

	/** Cancel (brief table): a super admin, while its month is open; the API says why not. */
	readonly canCancel = computed(
		() => this.voucher.data()?.status === 'paid' && this.auth.permissions().includes('purchase.payment'),
	);

	async cancel(voucher: PaymentVoucher): Promise<void> {
		const popup = this.modals.open(ReasonPopup, { centered: true });
		(popup.componentInstance as ReasonPopup).start({
			title: 'pv_cancel_title',
			params: { number: voucher.number },
			body: 'pv_cancel_body',
			label: 'si_cancel_reason',
			confirm: 'pv_cancel_confirm',
			confirmClass: 'btn-danger',
			act: (reason) =>
				firstValueFrom(this.gateway.cancelVoucher(voucher.id, reason)).catch((error: unknown) => {
					const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
					const known = selfInvoiceProblemKey(message);
					throw { error: { message: known ? this.transloco.translate(known.key, known.params) : message } };
				}),
		});
		if (await popup.result.catch(() => null)) {
			await this.queryClient.invalidateQueries({ queryKey: ['payment-vouchers'] });
			await this.queryClient.invalidateQueries({ queryKey: ['self-invoices'] });
		}
	}

	/**
	 * The page of what it paid: the self-invoice, the expense bill or the purchase entry. Money paid ahead of a bill
	 * and a bill from before the books have no page of their own, so the supplier's opens. Every kind is named: one
	 * added later doesn't compile until its page is chosen here.
	 */
	againstLink(voucher: PaymentVoucher): string[] {
		switch (voucher.against.kind) {
			case 'selfInvoice':
				return ['/accounts/self-invoices', voucher.against.id];
			case 'expenseBill':
				return ['/expense-bills', voucher.against.id];
			case 'purchaseEntry':
				return ['/purchase-entries', voucher.against.id];
			case 'supplierAdvance':
			case 'openingBill':
				return ['/suppliers', voucher.supplierId];
		}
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

	async print(): Promise<void> {
		this.busy.set(true);
		try {
			openPdf(await firstValueFrom(this.gateway.voucherPdf(this.id())));
		} catch (error) {
			this.notifier.showError(apiProblem(error, this.transloco.translate('ord_action_failed')));
		} finally {
			this.busy.set(false);
		}
	}
}
