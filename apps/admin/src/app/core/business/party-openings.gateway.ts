import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, type Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import { BUSINESSES_KEY } from './businesses.gateway';

import type {
	AccountMoney,
	AccountMoneyWrite,
	AdvanceUseWrite,
	LedgerEntry,
	PartyOpening,
	PartyOpeningPayWrite,
	PartyOpenings,
	PartyOpeningWrite,
	PaymentVoucher,
	SupplierPrepayments,
} from '@saha-textile/contracts';

/**
 * What customers and suppliers owed, or had paid ahead, when the books started, and money paid ahead put on what it
 * pays (Suppliers, Businesses). A supplier and the business it is share one record, so one id serves both pages.
 */
@Injectable({ providedIn: 'root' })
export class PartyOpeningsGateway {
	private readonly http = inject(HttpClient);
	private readonly at = (kind: 'businesses' | 'suppliers', id: string, path: string) =>
		`${runtimeConfig.apiUrl}/admin/${kind}/${encodeURIComponent(id)}/${path}`;

	list(businessId: string): Observable<PartyOpenings> {
		return this.http.get<PartyOpenings>(this.at('businesses', businessId, 'openings'));
	}

	add(businessId: string, write: PartyOpeningWrite): Observable<PartyOpening> {
		return this.http.post<PartyOpening>(this.at('businesses', businessId, 'openings'), write, PAGE_EXPLAINS_ERRORS);
	}

	undo(businessId: string, openingId: string, reason: string): Observable<PartyOpening> {
		return this.http.post<PartyOpening>(
			this.at('businesses', businessId, `openings/${encodeURIComponent(openingId)}/undo`),
			{ reason },
			PAGE_EXPLAINS_ERRORS,
		);
	}

	pay(
		businessId: string,
		openingId: string,
		write: PartyOpeningPayWrite,
	): Observable<{ opening: PartyOpening; voucher: PaymentVoucher }> {
		return this.http.post<{ opening: PartyOpening; voucher: PaymentVoucher }>(
			this.at('businesses', businessId, `openings/${encodeURIComponent(openingId)}/pay`),
			write,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	accountMoney(businessId: string): Observable<AccountMoney> {
		return this.http.get<AccountMoney>(this.at('businesses', businessId, 'account-money'));
	}

	useAccountMoney(businessId: string, write: AccountMoneyWrite): Observable<LedgerEntry> {
		return this.http.post<LedgerEntry>(
			this.at('businesses', businessId, 'account-money'),
			write,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	undoAccountMoney(businessId: string, documentId: string, reason: string): Observable<LedgerEntry> {
		return this.http.post<LedgerEntry>(
			this.at('businesses', businessId, `account-money/${encodeURIComponent(documentId)}/undo`),
			{ reason },
			PAGE_EXPLAINS_ERRORS,
		);
	}

	useAdvance(supplierId: string, write: AdvanceUseWrite): Observable<SupplierPrepayments> {
		return this.http.post<SupplierPrepayments>(
			this.at('suppliers', supplierId, 'advance-uses'),
			write,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	undoAdvanceUse(supplierId: string, useId: string, reason: string): Observable<SupplierPrepayments> {
		return this.http.post<SupplierPrepayments>(
			this.at('suppliers', supplierId, `advance-uses/${encodeURIComponent(useId)}/undo`),
			{ reason },
			PAGE_EXPLAINS_ERRORS,
		);
	}
}

/** A party's opening balances; under the businesses' key, so a change to its accounts reads them again. */
export function injectPartyOpeningsQuery(businessId: () => string | null, enabled: () => boolean) {
	const gateway = inject(PartyOpeningsGateway);
	return injectQuery(() => ({
		queryKey: [...BUSINESSES_KEY, 'openings', businessId()],
		queryFn: () => firstValueFrom(gateway.list(businessId() as string)),
		enabled: !!businessId() && enabled(),
	}));
}

/** A customer's money on their account that no order has used yet; asked only for those who may put it on one. */
export function injectAccountMoneyQuery(businessId: () => string | null, enabled: () => boolean) {
	const gateway = inject(PartyOpeningsGateway);
	return injectQuery(() => ({
		queryKey: [...BUSINESSES_KEY, 'account-money', businessId()],
		queryFn: () => firstValueFrom(gateway.accountMoney(businessId() as string)),
		enabled: !!businessId() && enabled(),
	}));
}
