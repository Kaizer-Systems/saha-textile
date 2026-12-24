import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { refusalCode } from '@core/accounts/books-refusal';
import { apiIssueParams, requestKey } from '@core/purchasing/purchasing-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { bankRefusal } from './bank-form';

import type { BankAccountRow } from '@saha-textile/contracts';

/** The India date today, as the date box takes it. */
const indiaToday = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/**
 * Transfer between bank accounts (brief 26 B6): money moved from one of the business's accounts to another, posted
 * as one contra; each account's statement matching finds its side. Built from the link pop-up's parts.
 */
@Component({
	selector: 'app-bank-transfer-popup',
	templateUrl: './transfer-popup.html',
	imports: [NumberDirective, TranslocoModule, FormsModule],
})
export class BankTransferPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(BanksGateway);

	readonly accounts = signal<BankAccountRow[]>([]);
	readonly fromId = signal('');
	readonly toId = signal('');
	readonly amount = signal<number | null>(null);
	readonly date = signal(indiaToday());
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
			await firstValueFrom(
				this.gateway.transfer({
					fromId: this.fromId(),
					toId: this.toId(),
					amountPaise: Math.round(Number(this.amount()) * 100),
					date: this.date(),
					reference: this.reference().trim(),
					note: this.note().trim(),
					requestKey: this.key,
				}),
			);
			this.modal.close(true);
		} catch (error) {
			const values = apiIssueParams(error);
			const { key, params } = bankRefusal(refusalCode(error), values);
			this.problemValues.set({ ...values, ...params });
			this.problem.set(key);
		} finally {
			this.busy.set(false);
		}
	}
}
