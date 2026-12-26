import { Component, computed, inject, input, model } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';

import { planSetOff, setOffSentence } from '@core/accounts/set-off';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';

import type { SetOffView } from '@saha-textile/contracts';

/**
 * Wallet brief W24 (approved 30 Nov), shared by Refund now and Cancel and refund: the unpaid invoices the customer
 * still owes on, oldest first, and where the money goes. Set-off is preselected; a PayPal refund has it greyed, with
 * why in red, until someone with `company.edit` turns "Set-off of PayPal refunds" on. The other choice is the popup's
 * usual one: the wallet for PayPal money, otherwise "Refund it".
 */
@Component({
	selector: 'app-set-off-choice',
	imports: [TranslocoModule],
	templateUrl: './set-off-choice.html',
})
export class SetOffChoice {
	private readonly transloco = inject(TranslocoService);

	readonly view = input.required<SetOffView>();
	/** The money this popup gives back, in rupees. */
	readonly amountINR = input.required<number>();
	/** The other choice is the customer's wallet (PayPal money) rather than a refund. */
	readonly wallet = input(false);
	/** What the wallet would get instead (the PayPal mark-up included when it goes back). */
	readonly walletINR = input<number | null>(null);
	/** Set off is chosen; the popup reads it with `blocked` (a greyed set-off is never chosen). */
	readonly setOff = model(true);
	/** Money as the popup around it writes it (the credit note writes paise too: ₹6,000.00). */
	readonly money = input<(rupees: number) => string>(rupees);

	readonly day = shortDate;
	readonly blocked = computed(() => this.view().blocked !== null);
	readonly sentence = computed(() =>
		setOffSentence(
			planSetOff(this.view(), this.amountINR()),
			(key, params) => this.transloco.translate(key, params),
			this.money(),
		),
	);
	/** Under the wallet choice: "Roy Boutique’s wallet gets ₹6,000; the ₹15,000 stays owed on INV/26-27/000039." */
	readonly walletHelp = computed(() =>
		this.transloco.translate('so_wallet_help', {
			who: this.view().buyerName,
			amount: this.money()(this.walletINR() ?? this.amountINR()),
			owed: this.money()(this.view().owedINR),
			invoices: this.view()
				.rows.map((row) => row.invoiceNumber)
				.join(', '),
		}),
	);
}
