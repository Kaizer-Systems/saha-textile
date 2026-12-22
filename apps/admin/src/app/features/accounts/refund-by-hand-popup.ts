import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway, refundProblemKey } from '@core/accounts/refund-vouchers.gateway';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import { cashAndBankLedgers } from './cash-bank-ledgers';

import type { Ledger } from '@saha-textile/contracts';

/**
 * "Pay by bank transfer" for a refund the gateway refused or has not answered (accounts brief C2): the cash or bank
 * ledger it is paid from and its UTR. The refund voucher page's own popup, promoted (B7-RF3, owner 22 Dec 2026) so
 * Cancel and refund offers the same one after a refusal. It closes with the voucher as the server saved it; a refusal
 * is said in a toast and the popup stays open.
 */
@Component({
	selector: 'app-refund-by-hand-popup',
	imports: [FormsModule, TranslocoModule],
	templateUrl: './refund-by-hand-popup.html',
})
export class RefundByHandPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(RefundVouchersGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly voucherId = signal('');
	readonly ledgerId = signal('');
	readonly reference = signal('');
	readonly payFrom = signal<readonly Ledger[]>([]);
	readonly busy = signal(false);

	/** The voucher to pay, and the ledgers to pay it from (read from the chart when the caller has none yet). */
	async start(voucherId: string, payFrom: readonly Ledger[] = []): Promise<readonly Ledger[]> {
		this.voucherId.set(voucherId);
		this.payFrom.set(payFrom.length ? payFrom : cashAndBankLedgers(await firstValueFrom(this.ledgers.chart())));
		return this.payFrom();
	}

	async confirm(): Promise<void> {
		this.busy.set(true);
		try {
			const done = await firstValueFrom(
				this.gateway.byHand(this.voucherId(), {
					ledgerId: this.ledgerId(),
					reference: this.reference().trim(),
				}),
			);
			this.modal.close(done);
		} catch (error) {
			const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
			const refusal = refundProblemKey(message);
			this.notifier.showError(refusal ? this.transloco.translate(refusal) : message);
		} finally {
			this.busy.set(false);
		}
	}
}
