import { AsyncPipe } from '@angular/common';
import { Component, inject, viewChild } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Observable } from 'rxjs';

import { injectCountryList } from '@core/geo/geo.gateway';
import { AccountStore } from '@core/state/account.store';
import { IAccountUser } from '@data-access/interfaces/account.interface';
import { IUserAddress } from '@data-access/interfaces/user.interface';
import { TitleCasePipe } from '@shared/pipes/title-case.pipe';
import { Button } from '@shared/ui/button/button';
import { AddressModal } from '@shared/ui/modal/address-modal/address-modal';
import { DeleteModal } from '@shared/ui/modal/delete-modal/delete-modal';
import { NoData } from '@shared/ui/no-data/no-data';
import { savedAddressLine } from '@shared/util/saved-address';

import { ShopAddressPopup } from './shop-address-popup';

@Component({
	selector: 'app-adresses',
	templateUrl: './adresses.html',
	styleUrls: ['./adresses.scss'],
	imports: [Button, NoData, AddressModal, DeleteModal, AsyncPipe, TitleCasePipe, TranslocoModule],
})
export class Adresses {
	private accountStore = inject(AccountStore);

	user$: Observable<IAccountUser> = toObservable(this.accountStore.user) as Observable<IAccountUser>;

	readonly AddressModal = viewChild<AddressModal>('addressModal');
	readonly DeleteModal = viewChild<DeleteModal>('deleteModal');

	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly countries = injectCountryList();

	addressLine(address: IUserAddress): string {
		return savedAddressLine(address, this.transloco.getActiveLang(), this.countries());
	}

	/** shop15, shop16: add or edit with the country rules (the checked address-book routes). */
	openAddress(row: IUserAddress | null): void {
		const popup = this.modals.open(ShopAddressPopup, { centered: true, size: 'lg', windowClass: 'theme-modal' });
		(popup.componentInstance as ShopAddressPopup).start(row, !(this.accountStore.user()?.address?.length ?? 0));
	}

	delete(action: string, data: IUserAddress) {
		// `address_id` is the server's own id; `id` beside it is a display-only numeric hash.
		if (action === 'delete' && data.address_id) void this.accountStore.deleteAddress(data.address_id);
	}
}
