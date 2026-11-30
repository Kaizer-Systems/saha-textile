import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import type { WalletEntry, WalletView } from '@saha-textile/contracts';

/**
 * Why money came into the wallet, in the shopper's words (wallet brief W7): a cancelled order or pieces, a piece
 * returned, or a parcel the courier lost. Staff notes never reach the shop.
 */
export type ShopWalletReason = 'cancelled' | 'pieces_cancelled' | 'returned' | 'parcel_lost';

/** Money a PayPal dispute holds (W23): which order, how much, and since when. */
export interface ShopWalletHold {
	orderNumber: string;
	amountINR: number;
	since: string;
}

/** The shopper's wallet as the shop reads it: the server's view, with the holds and each refund's reason. */
export type ShopWalletView = Omit<WalletView, 'entries'> & {
	holds?: ShopWalletHold[];
	entries: Array<WalletEntry & { reason?: ShopWalletReason | null }>;
};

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
