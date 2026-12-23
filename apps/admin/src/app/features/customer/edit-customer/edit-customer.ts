import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';

import { map } from 'rxjs';

import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import { CustomerMoneyHeld } from '../customer-money-held/customer-money-held';
import { CustomerOwed } from '../customer-owed/customer-owed';
import { CustomerWallet } from '../customer-wallet/customer-wallet';
import { FormCustomer } from '../form-customer/form-customer';

import type { WalletOwnerRef } from '@core/orders/orders.gateway';

@Component({
	selector: 'app-edit-customer',
	templateUrl: './edit-customer.html',
	styleUrls: ['./edit-customer.scss'],
	imports: [PageWrapper, FormCustomer, CustomerMoneyHeld, CustomerWallet, CustomerOwed],
})
export class EditCustomer {
	private readonly route = inject(ActivatedRoute);

	/** Wallet brief W8: the customer whose wallet shows under their details. */
	readonly owner = toSignal(
		this.route.paramMap.pipe(
			map((params): WalletOwnerRef | null => {
				const id = params.get('id');
				return id ? { kind: 'customer', id } : null;
			}),
		),
		{ initialValue: null },
	);
}
