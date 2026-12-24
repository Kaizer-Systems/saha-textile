import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { TdsGateway } from '@core/accounts/tds.gateway';
import { rupees } from '@features/accounts/ledger-helpers';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type { TdsChoice, TdsOnPayment, TdsQuote } from '@saha-textile/contracts';

/** What the block hands its pop-up: the TDS to send, and what it comes to. */
export interface TdsPicked {
	key: string;
	baseINR: number;
	amountINR: number;
	/** The payment is the tenancy's last, for a section deducted once a year or when the tenancy ends. */
	tenancyEnds?: boolean;
}

/** The picked TDS as a payment sends it (the amount is the server's to work out); null when none is deducted. */
export function tdsWriteOf(picked: TdsPicked | null): TdsOnPayment | null {
	if (!picked) return null;
	return { key: picked.key, baseINR: picked.baseINR, ...(picked.tenancyEnds ? { tenancyEnds: true } : {}) };
}

/**
 * Brief 26 B2: "Deduct TDS" in a pay pop-up. The section and its rate come from the TDS sections rule set in force on
 * the payment's day; the server says whether this payment crosses a limit, the rate (20% without the payee's PAN) and
 * the TDS on the bill before GST. It also says when deducting is not required this year, when the company has no TAN
 * yet, and when a section deducted once a year takes nothing now; such a section offers "the tenancy's last payment".
 * Built from the pop-ups' own check box, select, input group and notes.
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
	/** The section chosen deducts once, in the year's last month or with the tenancy's last payment. */
	readonly onceAYear = computed(
		() => this.choices().find((choice) => choice.key === this.key())?.deductAt === 'year_or_tenancy_end',
	);
	readonly tenancyEnds = signal(false);
	/** A larger amount than this payment settles was typed: the year's earlier payments are being caught up. */
	readonly raised = computed(() => Number(this.baseText()) > this.base());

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
		this.tenancyEnds.set(false);
		void this.refresh();
	}

	setTenancyEnds(ends: boolean): void {
		this.tenancyEnds.set(ends);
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
		const tenancyEnds = this.onceAYear() && this.tenancyEnds();
		try {
			const quote = await firstValueFrom(
				this.gateway.quote({
					key: this.key(),
					baseINR,
					supplierId: this.supplierId(),
					day: this.day(),
					...(tenancyEnds ? { tenancyEnds: true } : {}),
				}),
			);
			this.quote.set(quote);
			this.problem.set(false);
			if (quote.applies)
				this.picked.emit({
					key: this.key(),
					baseINR,
					amountINR: quote.amountINR,
					...(tenancyEnds ? { tenancyEnds: true } : {}),
				});
		} catch {
			this.problem.set(true);
		}
	}
}
