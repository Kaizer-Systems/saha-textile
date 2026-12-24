import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ASSET_KEYS, AssetsGateway } from '@core/accounts/assets.gateway';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';

const istToday = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** The day before a day, `YYYY-MM-DD`. */
export function dayBefore(day: string): string {
	return new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * The register against the books (V-14, F-06): each fixed-asset ledger's balance beside the cost of the assets filed
 * under it, and the depreciation taken, on any day. Read only; it says where to put a difference right, and links to
 * the entries dated before the books start while any stands.
 */
@Component({
	selector: 'app-register-tie',
	imports: [FormsModule, NgTemplateOutlet, RouterLink, TranslocoModule],
	templateUrl: './register-tie.html',
})
export class RegisterTie {
	private readonly gateway = inject(AssetsGateway);
	private readonly ledger = inject(LedgerGateway);

	readonly money = rupees;
	readonly today = istToday();
	readonly on = signal(this.today);
	readonly tie = injectQuery(() => ({
		queryKey: ASSET_KEYS.tie(this.on()),
		queryFn: () => firstValueFrom(this.gateway.ledgerTie(this.on())),
		enabled: !!this.on(),
	}));
	/** The entries dated before the books start that still stand, and the day the books start. */
	readonly older = injectQuery(() => ({
		queryKey: LEDGER_KEYS.beforeBooks(1),
		queryFn: () => firstValueFrom(this.ledger.vouchersBeforeBooks(1)),
	}));
	readonly eve = computed(() => {
		const start = this.older.data()?.booksStartOn;
		return start ? dayBefore(start) : null;
	});

	day(date: string): string {
		return shortDate(date);
	}
}
