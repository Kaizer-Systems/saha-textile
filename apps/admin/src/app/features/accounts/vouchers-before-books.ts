import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { ShortDatePipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';

import { VOUCHER_TABS } from './accounts-list-page';
import { BeforeBooksTab } from './before-books-tab';
import { rupees } from './ledger-helpers';
import { OldDaysTab } from './old-days-tab';

/**
 * Accounts › Vouchers › Before the books (V-14): every entry dated before the books start that still stands, newest
 * first, whatever posted it. Read only: each opens on its own page, where the Administrator reverses it.
 */
@Component({
	selector: 'app-vouchers-before-books',
	imports: [WholeNumbersPipe, BeforeBooksTab, OldDaysTab, PageWrapper, RouterLink, ShortDatePipe, TranslocoModule],
	templateUrl: './vouchers-before-books.html',
})
export class VouchersBeforeBooksPage {
	private readonly gateway = inject(LedgerGateway);
	private readonly auth = inject(AuthStore);

	readonly canPost = computed(() => this.auth.permissions().includes('accounts.post'));
	readonly voucherTabs = VOUCHER_TABS;
	readonly rupees = rupees;
	readonly page = signal(1);
	readonly list = injectQuery(() => ({
		queryKey: LEDGER_KEYS.beforeBooks(this.page()),
		queryFn: () => firstValueFrom(this.gateway.vouchersBeforeBooks(this.page())),
	}));
	readonly pages = computed(() => {
		const data = this.list.data();
		return data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
	});
}
