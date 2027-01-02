import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';

/**
 * The voucher tabs' "Days to put right" tab, with how many entries are left on a day the date rules refuse. It is shown
 * only while there is one, and on its own page.
 */
@Component({
	selector: 'li[app-old-days-tab]',
	imports: [RouterLink, TranslocoModule],
	template: `
		<a
			class="nav-link"
			id="vouchers_tab_old_days"
			routerLink="/accounts/vouchers/days-to-put-right"
			[class.active]="active()"
		>
			{{ 'accounts_tab_old_days' | transloco }}
			@if (left()) {
				<span class="badge bg-light text-dark ms-1">{{ left() }}</span>
			}
		</a>
	`,
	host: { class: 'nav-item', '[class.d-none]': '!active() && !left()' },
})
export class OldDaysTab {
	private readonly gateway = inject(LedgerGateway);

	readonly active = input(false);
	private readonly list = injectQuery(() => ({
		queryKey: LEDGER_KEYS.oldDays,
		queryFn: () => firstValueFrom(this.gateway.oldDays()),
	}));
	readonly left = computed(() => (this.list.data() ?? []).filter((row) => !row.signed).length);
}
