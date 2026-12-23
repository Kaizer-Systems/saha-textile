import { inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { Params } from '@data-access/interfaces/core.interface';
import { WalletService } from '@data-access/services/wallet.service';

/** The shopper's wallet, one page of entries at a time (`page`, `paginate` from the page's filter). */
export function injectWalletTransactionsQuery(params: () => Params) {
	const walletService = inject(WalletService);
	return injectQuery(() => ({
		queryKey: ['wallet-transactions', params()],
		queryFn: () =>
			firstValueFrom(walletService.view(Number(params()['page'] ?? 1), Number(params()['paginate'] ?? 10))),
	}));
}
