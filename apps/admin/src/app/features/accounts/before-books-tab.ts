import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';

/**
 * The voucher tabs' "Before the books" tab (V-14), with how many entries dated before the books start still stand. It is
 * shown only while there is one, and on its own page.
 */
@Component({
	selector: 'li[app-before-books-tab]',
	imports: [RouterLink, TranslocoModule],
	template: `
		<a
			class="nav-link"
			id="vouchers_tab_before_books"
			routerLink="/accounts/vouchers/before-books"
			[class.active]="active()"
		>
			{{ 'accounts_tab_before_books' | transloco }}
			@if (total()) {
				<span class="badge bg-light text-dark ms-1">{{ total() }}</span>
			}
		</a>
	`,
	host: { class: 'nav-item', '[class.d-none]': '!active() && !total()' },
})
export class BeforeBooksTab {
	private readonly gateway = inject(LedgerGateway);

	readonly active = input(false);
	private readonly older = injectQuery(() => ({
		queryKey: LEDGER_KEYS.beforeBooks(1),
		queryFn: () => firstValueFrom(this.gateway.vouchersBeforeBooks(1)),
	}));
	readonly total = computed(() => this.older.data()?.total ?? 0);
}
