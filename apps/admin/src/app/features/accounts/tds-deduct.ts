import { Component, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { TdsGateway } from '@core/accounts/tds.gateway';
import { rupees } from '@features/accounts/ledger-helpers';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type { TdsChoice, TdsQuote } from '@saha-textile/contracts';

/** What the block hands its pop-up: the TDS to send, and what it comes to. */
export interface TdsPicked {
	key: string;
	baseINR: number;
	amountINR: number;
}

/**
 * Brief 26 B2: "Deduct TDS" in a pay pop-up. The section and its rate come from the TDS sections rule set in force on
 * the payment's day; the server says whether this payment crosses a limit, the rate (20% without the payee's PAN) and
 * the TDS on the bill before GST. Built from the pop-ups' own check box, select, input group and notes.
 */
@Component({
	selector: 'app-tds-deduct',
	imports: [NumberDirective, TranslocoModule, FormsModule],
	templateUrl: './tds-deduct.html',
})
export class TdsDeduct {
	private readonly gateway = inject(TdsGateway);

	readonly supplierId = input.required<string>();
	readonly day = input.required<string>();
	/** The bill before GST that this payment settles, offered as what TDS is worked on. */
	readonly base = input.required<number>();
	readonly picked = output<TdsPicked | null>();

	readonly inr = (value: number) => rupees(Math.round(value * 100));
	readonly on = signal(false);
	readonly choices = signal<TdsChoice[]>([]);
	readonly key = signal('');
	readonly baseText = signal('');
	readonly quote = signal<TdsQuote | null>(null);
	readonly problem = signal(false);

	async toggle(on: boolean): Promise<void> {
		this.on.set(on);
		this.quote.set(null);
		this.picked.emit(null);
		if (!on) return;
		this.baseText.set(String(this.base()));
		try {
			this.choices.set(await firstValueFrom(this.gateway.choices(this.day())));
			this.problem.set(false);
		} catch {
			this.problem.set(true);
		}
	}

	setKey(key: string): void {
		this.key.set(key);
		void this.refresh();
	}

	setBase(text: string): void {
		this.baseText.set(text);
		void this.refresh();
	}

	/** Asks the server what this payment's TDS is; only a TDS that applies is handed to the pop-up. */
	async refresh(): Promise<void> {
		const baseINR = Number(this.baseText());
		this.quote.set(null);
		this.picked.emit(null);
		if (!this.key() || !(baseINR > 0)) return;
		try {
			const quote = await firstValueFrom(
				this.gateway.quote({ key: this.key(), baseINR, supplierId: this.supplierId(), day: this.day() }),
			);
			this.quote.set(quote);
			this.problem.set(false);
			if (quote.applies) this.picked.emit({ key: this.key(), baseINR, amountINR: quote.amountINR });
		} catch {
			this.problem.set(true);
		}
	}
}
