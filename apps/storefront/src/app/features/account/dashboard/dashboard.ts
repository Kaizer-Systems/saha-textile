import { AsyncPipe } from '@angular/common';
import { Component, computed, inject, viewChild } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { Observable } from 'rxjs';

import { injectCountryList } from '@core/geo/geo.gateway';
import { AccountStore } from '@core/state/account.store';
import { IUser, IUserAddress } from '@data-access/interfaces/user.interface';
import { injectMyOrdersQuery } from '@data-access/queries/order.queries';
import { injectWalletTransactionsQuery } from '@data-access/queries/wallet.queries';
import { rupees } from '@features/account/wallet/wallet';
import { TitleCasePipe } from '@shared/pipes/title-case.pipe';
import { EditProfileModal } from '@shared/ui/modal/edit-profile-modal/edit-profile-modal';
import { savedAddressLine } from '@shared/util/saved-address';

@Component({
	selector: 'app-dashboard',
	templateUrl: './dashboard.html',
	styleUrls: ['./dashboard.scss'],
	imports: [EditProfileModal, RouterLink, AsyncPipe, TitleCasePipe, TranslocoModule],
})
export class Dashboard {
	private accountStore = inject(AccountStore);
	user$: Observable<IUser> = toObservable(this.accountStore.user) as unknown as Observable<IUser>;

	// The same first pages My account › Wallet and My orders read, so each tile says what its own page says.
	private readonly walletQuery = injectWalletTransactionsQuery(() => ({ page: 1, paginate: 10 }));
	private readonly ordersQuery = injectMyOrdersQuery(() => 1);
	/** The wallet holds rupees, whatever currency the shop is showing. */
	readonly walletBalance = computed(() => rupees(this.walletQuery.data()?.balanceINR ?? 0));
	/** Every order the shopper has placed. */
	readonly ordersCount = computed(() => this.ordersQuery.data()?.total ?? 0);

	readonly ProfileModal = viewChild<EditProfileModal>('profileModal');

	public address: IUserAddress | null;
	private readonly transloco = inject(TranslocoService);
	private readonly countries = injectCountryList();

	constructor() {
		this.user$.subscribe((user) => {
			if (user) {
				this.address = user?.address?.length ? user?.address?.[0] : null;
			}
		});
	}

	/** The first saved address as its card says it, with its PIN or postal code. */
	addressLine(address: IUserAddress): string {
		return `${savedAddressLine(address, this.transloco.getActiveLang(), this.countries())} ${address.pincode}`;
	}
}
