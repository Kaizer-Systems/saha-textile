import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { refusalCode, refusalWords } from '@core/accounts/books-refusal';
import { MONEY_LANDING_KEY, MoneyLandingGateway } from '@core/accounts/money-landing.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { MadeFrom } from '@shared/util/made-from';

import { bankLedgers, cashAndBankLedgers } from './cash-bank-ledgers';

import type { ChartOfAccounts, Ledger, MoneyLandingWrite } from '@saha-textile/contracts';

/** What the card shows, and its save sends beside the copy it was filled from. */
type Choices = Omit<MoneyLandingWrite, 'expectedUpdatedAt'>;
type Field = keyof Choices;

/** Each choice, and which ledgers it offers: banks only, cash only, or any active ledger. */
export const LANDING_FIELDS: readonly { field: Field; offers: 'bank' | 'cash' | 'any' }[] = [
	{ field: 'receivedByGateway', offers: 'any' },
	{ field: 'receivedByUpi', offers: 'any' },
	{ field: 'receivedByBank', offers: 'bank' },
	{ field: 'cashOnDelivery', offers: 'any' },
	{ field: 'paidByBank', offers: 'bank' },
	{ field: 'paidInCash', offers: 'cash' },
];

/** The card's own refusals, each with its words. */
const LANDING_WORDS: Readonly<Record<string, string>> = {
	money_landing_wrong_ledger: 'ml_wrong_ledger',
	money_landing_changed: 'ml_changed',
};

/**
 * Accounts › Ledgers › "Where money lands" (Postings and Convert brief AP1, approved 24 Nov): the ledger each way of
 * paying posts to. Empty means the role's own ledger (gateway clearing, UPI and card clearing, COD receivable, cash).
 */
@Component({
	selector: 'app-money-landing-card',
	imports: [TranslocoModule, Select2, Select2OptionDirective],
	templateUrl: './money-landing-card.html',
})
export class MoneyLandingCard {
	private readonly gateway = inject(MoneyLandingGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly chart = input<ChartOfAccounts | undefined>(undefined);
	readonly canEdit = input(false);
	readonly fields = LANDING_FIELDS;
	/**
	 * Brief 26 revision 9 (F7): UPI, bank transfer, cheque and courier money now follows each payment method's own
	 * setting, so those three rows show as one row of words; their settings stay for payments taken before.
	 */
	readonly shown = LANDING_FIELDS.filter(
		(item) => item.field !== 'receivedByBank' && item.field !== 'cashOnDelivery',
	);
	readonly form = signal<Choices | null>(null);
	readonly busy = signal(false);
	/** The setting the card was filled from: its save names it, so somebody else's newer one is never written over. */
	private readonly made = new MadeFrom<Choices | null>();

	readonly landing = injectQuery(() => ({
		queryKey: MONEY_LANDING_KEY,
		queryFn: () => firstValueFrom(this.gateway.get()),
	}));

	constructor() {
		effect(() => {
			const data = this.landing.data();
			if (!data) return;
			const { updatedAt, updatedBy, ...choices } = data;
			void updatedBy;
			untracked(() => {
				if (this.made.fillsWith({ id: 'landing', updatedAt }, choices, this.form())) this.form.set(choices);
			});
		});
	}

	private readonly lists = computed(() => {
		const chart = this.chart();
		const cashOrBank = cashAndBankLedgers(chart);
		const banks = bankLedgers(chart);
		return {
			bank: banks,
			cash: cashOrBank.filter((l) => !banks.includes(l)),
			any: (chart?.ledgers ?? []).filter((l) => l.active),
		};
	});

	options(offers: 'bank' | 'cash' | 'any'): Ledger[] {
		return this.lists()[offers];
	}

	set(field: Field, value: string): void {
		this.form.update((form) => (form ? { ...form, [field]: value || null } : form));
	}

	async save(): Promise<void> {
		const form = this.form();
		if (!form) return;
		this.busy.set(true);
		try {
			const { updatedAt } = await firstValueFrom(
				this.gateway.save({ ...form, expectedUpdatedAt: this.made.expectedUpdatedAt }),
			);
			this.made.saved({ id: 'landing', updatedAt }, form);
			await this.queryClient.invalidateQueries({ queryKey: MONEY_LANDING_KEY });
			this.notifier.showSuccess(this.transloco.translate('ml_saved'));
		} catch (error) {
			const translate = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
			const { key, params } = refusalWords(error, 'ml_', translate, {
				named: LANDING_WORDS,
				failed: 'ord_action_failed',
			});
			// The row whose ledger is of the wrong kind follows the code.
			const field = refusalCode(error).split(':')[1];
			this.notifier.showError(translate(key, { ...params, field: field ? translate(`ml_${field}`) : '' }));
		} finally {
			this.busy.set(false);
		}
	}
}
