import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { money } from '@core/orders/order-format';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway, transferProblem } from '@core/transfers/transfers.gateway';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { readPayingLedgers, type NoCash } from '@features/accounts/cash-bank-ledgers';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import type { Ledger, TransferView } from '@saha-textile/contracts';

/**
 * "Carrier paid", on a transfer received short with a claim on the carrier: how much of the claim still open came in,
 * which day, into which bank or cash (no cash box of a location the person doesn't work at), and the carrier's reference.
 * The server refuses the same: more than is open, a day before the pieces were found missing, another location's cash
 * box, cash over the limit for one person. Money that came in a shut month is offered
 * the first open day for its entry.
 */
@Component({
	selector: 'app-claim-paid-popup',
	imports: [DateBox, TranslocoModule, FormsModule, NumberDirective],
	templateUrl: './claim-paid-popup.html',
})
export class ClaimPaidPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(TransfersGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly auth = inject(AuthStore);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);

	readonly transfer = signal<TransferView | null>(null);
	readonly amount = signal('');
	/** Starts on India's today by the API's clock, once the date box has read it. */
	readonly receivedOn = signal('');
	/** A day that can't be used keeps it from being sent. */
	private readonly dayBox = viewChild(DateBox);
	readonly ledgerId = signal('');
	readonly reference = signal('');
	readonly into = signal<readonly Ledger[]>([]);
	/** Why there is no account to choose, once they were read. */
	readonly noLedgers = signal<NoCash | null>(null);
	readonly busy = signal(false);
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);

	readonly open = computed(() => this.transfer()?.carrierClaim?.openINR ?? 0);
	private readonly value = computed(() => parseRupees(this.amount()));
	readonly amountProblem = computed(() => {
		const value = this.value();
		if (!this.amount().trim()) return null;
		if (value === null || value <= 0) return 'payment_amount_invalid';
		return value > this.open() ? 'tr_problem_transfer_claim_too_much' : null;
	});
	readonly ready = computed(
		() =>
			!this.busy() &&
			this.value() !== null &&
			!this.amountProblem() &&
			!!this.receivedOn() &&
			!this.dayBox()?.invalid() &&
			!!this.ledgerId() &&
			this.reference().trim().length >= 4,
	);

	async start(transfer: TransferView): Promise<void> {
		this.transfer.set(transfer);
		this.amount.set(String(this.open()));
		const { payFrom, whyCash } = await readPayingLedgers(this.ledgers, this.auth.permissions());
		this.into.set(payFrom);
		this.noLedgers.set(payFrom.length ? null : whyCash);
	}

	rupees(amount: number): string {
		return money(amount, 'INR');
	}

	async confirm(): Promise<void> {
		const t = this.transfer();
		const amountINR = this.value();
		if (!t || amountINR === null || !this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		try {
			this.modal.close(
				await sendOrBookOn(this.modals, (bookOn) =>
					firstValueFrom(
						this.gateway.claimPaid(t.id, {
							amountINR,
							receivedOn: this.receivedOn(),
							ledgerId: this.ledgerId(),
							reference: this.reference().trim(),
							version: t.version,
							...(bookOn ? { bookOn } : {}),
						}),
					),
				),
			);
		} catch (error) {
			this.problem.set(
				error instanceof BookOnDeclined
					? { key: error.message, params: {} }
					: transferProblem(error, this.transloco),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
