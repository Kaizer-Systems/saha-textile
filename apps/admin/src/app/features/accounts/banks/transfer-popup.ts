import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { apiIssueParams, requestKey } from '@core/purchasing/purchasing-format';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { bankProblem } from './bank-form';

import type { BankAccountRow } from '@saha-textile/contracts';

/**
 * Transfer between bank accounts (brief 26 B6): money moved from one of the business's accounts to another, posted
 * as one contra; each account's statement matching finds its side. Money moved in a shut month is offered the first
 * open day for its entry. Built from the link pop-up's parts.
 */
@Component({
	selector: 'app-bank-transfer-popup',
	templateUrl: './transfer-popup.html',
	imports: [DateBox, NumberDirective, TranslocoModule, FormsModule, Select2, Select2OptionDirective],
})
export class BankTransferPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(BanksGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);

	readonly accounts = signal<BankAccountRow[]>([]);
	readonly fromId = signal('');
	readonly toId = signal('');
	readonly amount = signal<number | null>(null);
	readonly date = signal('');
	private readonly dayBox = viewChild(DateBox);
	readonly reference = signal('');
	readonly note = signal('');
	readonly busy = signal(false);
	readonly problem = signal<string | null>(null);
	/** The values the words of a refusal name: the voucher already booked. */
	readonly problemValues = signal<Record<string, string | number>>({});
	/** This transfer's own key, sent with every press: the money moves once. */
	private readonly key = requestKey('bank-transfer');
	readonly ready = computed(
		() =>
			!!this.fromId() &&
			!!this.toId() &&
			this.fromId() !== this.toId() &&
			(this.amount() ?? 0) > 0 &&
			!!this.date() &&
			!this.dayBox()?.invalid() &&
			!this.busy(),
	);

	/** The accounts to pick from (active ones), the paying one picked already. */
	start(accounts: readonly BankAccountRow[], fromId: string): void {
		this.accounts.set(accounts.filter((a) => a.active));
		this.fromId.set(fromId);
	}

	async transfer(): Promise<void> {
		if (!this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		try {
			await sendOrBookOn(this.modals, (bookOn) =>
				firstValueFrom(
					this.gateway.transfer({
						fromId: this.fromId(),
						toId: this.toId(),
						amountPaise: Math.round(Number(this.amount()) * 100),
						date: this.date(),
						reference: this.reference().trim(),
						note: this.note().trim(),
						requestKey: this.key,
						...(bookOn ? { bookOn } : {}),
					}),
				),
			);
			this.modal.close(true);
		} catch (error) {
			const { key, params } =
				error instanceof BookOnDeclined
					? { key: error.message, params: {} }
					: bankProblem(error, this.transloco);
			this.problemValues.set({ ...apiIssueParams(error), ...params });
			this.problem.set(key);
		} finally {
			this.busy.set(false);
		}
	}
}
