import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import type { WalletEntryReason, WalletHold, WalletView } from '@saha-textile/contracts';

/** Why money came into the wallet, in the shopper's words (wallet brief W7). Staff notes never reach the shop. */
export type ShopWalletReason = WalletEntryReason;

/** Money a PayPal dispute holds (W23): which order, how much, and since when. */
export type ShopWalletHold = WalletHold;

/** The shopper's wallet as the server sends it: the view, with each open dispute's hold and each refund's reason. */
export type ShopWalletView = WalletView;

/** My account › Wallet (wallet brief W7, W23): the signed-in shopper's own wallet, the session being the customer. */
@Injectable({
	providedIn: 'root',
})
export class WalletService {
	private http = inject(HttpClient);

	view(page: number, pageSize: number): Observable<ShopWalletView> {
		return this.http.get<ShopWalletView>(`${runtimeConfig.apiUrl}/storefront/wallet`, {
			params: { page, pageSize },
		});
	}
}
