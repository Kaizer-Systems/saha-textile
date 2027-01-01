import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { queryParams } from '@core/purchasing/purchasing.gateway';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type {
	AdminZoneRow,
	Business,
	BusinessListQuery,
	BusinessListResponse,
	BusinessAddressWrite,
	BusinessOpenOrder,
	BusinessReceiptWrite,
	BusinessStandingWrite,
	BusinessWrite,
	BusinessZoneWrite,
	LedgerQuery,
	LedgerStatement,
	ReceiptBounced,
	ReceiptUndone,
	SetOffChoices,
	SetOffSettingWrite,
	SetOffReverseWrite,
	SetOffWrite,
} from '@saha-textile/contracts';

/** Every business screen reads under this key, so a change refreshes them all. */
export const BUSINESSES_KEY = ['admin-businesses'] as const;

/**
 * Admin › Customers › Businesses (orders and checkout brief bz01–bz06, so01–so04): one record for a
 * business that buys from us, sells to us or both, each side with its own account.
 */
@Injectable({ providedIn: 'root' })
export class BusinessesGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/businesses${path}`;
	private readonly id = (value: string) => encodeURIComponent(value);

	list(query: Partial<BusinessListQuery>): Observable<BusinessListResponse> {
		return this.http.get<BusinessListResponse>(this.api(), { params: queryParams(query) });
	}

	get(id: string): Observable<Business> {
		return this.http.get<Business>(this.api(`/${this.id(id)}`));
	}

	/** `context`: what the form says of this save when it sends more than one (`once-saves.ts`). */
	save(id: string | null, body: BusinessWrite, context = new HttpContext()): Observable<Business> {
		return id
			? this.http.put<Business>(this.api(`/${this.id(id)}`), body, PAGE_EXPLAINS_ERRORS)
			: this.http.post<Business>(this.api(), body, { context: context.set(QUIET_ERRORS, true) });
	}

	setStanding(id: string, body: BusinessStandingWrite): Observable<Business> {
		return this.http.post<Business>(this.api(`/${this.id(id)}/standing`), body, PAGE_EXPLAINS_ERRORS);
	}

	setZone(id: string, body: BusinessZoneWrite): Observable<Business> {
		return this.http.post<Business>(this.api(`/${this.id(id)}/zone`), body, PAGE_EXPLAINS_ERRORS);
	}

	ledger(id: string, query: Partial<LedgerQuery> & Pick<LedgerQuery, 'side'>): Observable<LedgerStatement> {
		return this.http.get<LedgerStatement>(this.api(`/${this.id(id)}/ledger`), { params: queryParams(query) });
	}

	/** bz02: a business's delivery addresses, checked against the country rules on the server. */
	addAddress(id: string, body: BusinessAddressWrite, context = new HttpContext()): Observable<Business> {
		return this.http.post<Business>(this.api(`/${this.id(id)}/addresses`), body, {
			context: context.set(QUIET_ERRORS, true),
		});
	}

	replaceAddress(id: string, addressId: string, body: BusinessAddressWrite): Observable<Business> {
		return this.http.put<Business>(
			this.api(`/${this.id(id)}/addresses/${this.id(addressId)}`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** `revision`: the business as it was on the form; saved by somebody since, the removal is refused. */
	removeAddress(id: string, addressId: string, revision: number): Observable<Business> {
		return this.http.delete<Business>(this.api(`/${this.id(id)}/addresses/${this.id(addressId)}`), {
			params: { revision },
			...PAGE_EXPLAINS_ERRORS,
		});
	}

	/** bz06: the orders on account that still owe money, oldest first (the receipt's Settles table). */
	openOrders(id: string): Observable<BusinessOpenOrder[]> {
		return this.http.get<BusinessOpenOrder[]>(this.api(`/${this.id(id)}/open-orders`), PAGE_EXPLAINS_ERRORS);
	}

	recordReceipt(id: string, body: BusinessReceiptWrite): Observable<unknown> {
		return this.http.post(this.api(`/${this.id(id)}/receipts`), body, PAGE_EXPLAINS_ERRORS);
	}

	setSetOff(id: string, body: SetOffSettingWrite): Observable<Business> {
		return this.http.post<Business>(this.api(`/${this.id(id)}/set-off-setting`), body, PAGE_EXPLAINS_ERRORS);
	}

	/** A receipt (RC) or journal voucher (JV) of the account, on its document format. */
	documentPdf(id: string, documentId: string): Observable<Blob> {
		return this.http.get(this.api(`/${this.id(id)}/documents/${this.id(documentId)}/pdf`), {
			responseType: 'blob',
			...PAGE_EXPLAINS_ERRORS,
		});
	}

	/** A-31 "Cheque bounced": a receipt on account whose money came and failed. */
	receiptBounced(id: string, receiptId: string, body: ReceiptBounced): Observable<ReceiptUndone> {
		return this.http.post<ReceiptUndone>(
			this.api(`/${this.id(id)}/receipts/${this.id(receiptId)}/bounced`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** A-31 "Receipt entered wrongly": a receipt on account that never happened. */
	receiptEnteredWrongly(id: string, receiptId: string, reason: string): Observable<ReceiptUndone> {
		return this.http.post<ReceiptUndone>(
			this.api(`/${this.id(id)}/receipts/${this.id(receiptId)}/entered-wrongly`),
			{ reason },
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** so04: undoes a set-off on a day with its reason: a reversing entry, both accounts and its papers as before. */
	reverseSetOff(id: string, documentId: string, body: SetOffReverseWrite): Observable<unknown> {
		return this.http.post(
			this.api(`/${this.id(id)}/set-offs/${this.id(documentId)}/reverse`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** What they owe us, what we owe them (unpaid bills plus set-offs), and whether a set-off can be recorded (A-34). */
	balances(id: string): Observable<{ theyOweUsINR: number; weOweThemINR: number; setOffOpen: boolean }> {
		return this.http.get<{ theyOweUsINR: number; weOweThemINR: number; setOffOpen: boolean }>(
			this.api(`/${this.id(id)}/balances`),
		);
	}

	/** Whether the company's set-off switch is on: an agreement can be saved on a business only while it is. */
	setOffSwitch(): Observable<{ on: boolean }> {
		return this.http.get<{ on: boolean }>(this.api('/set-off-switch'));
	}

	/** What a set-off dated `on` could settle on both sides, the oldest first, and the most it can come to. */
	setOffChoices(id: string, on: string): Observable<SetOffChoices> {
		return this.http.get<SetOffChoices>(this.api(`/${this.id(id)}/set-off-choices`), {
			params: { on },
			...PAGE_EXPLAINS_ERRORS,
		});
	}

	recordSetOff(id: string, body: SetOffWrite): Observable<unknown> {
		return this.http.post(this.api(`/${this.id(id)}/set-offs`), body, PAGE_EXPLAINS_ERRORS);
	}

	zones(): Observable<AdminZoneRow[]> {
		return this.http.get<AdminZoneRow[]>(`${runtimeConfig.apiUrl}/admin/zones`);
	}
}

export function injectBusinessesQuery(query: () => Partial<BusinessListQuery>) {
	const gateway = inject(BusinessesGateway);
	return injectQuery(() => ({
		queryKey: [...BUSINESSES_KEY, 'list', query()],
		queryFn: () => firstValueFrom(gateway.list(query())),
		placeholderData: (previous: BusinessListResponse | undefined) => previous,
	}));
}

export function injectBusinessQuery(id: () => string | null) {
	const gateway = inject(BusinessesGateway);
	return injectQuery(() => ({
		queryKey: [...BUSINESSES_KEY, 'one', id()],
		queryFn: () => firstValueFrom(gateway.get(id() as string)),
		enabled: !!id(),
	}));
}

export function injectBusinessLedgerQuery(id: () => string | null, side: () => 'receivable' | 'payable') {
	const gateway = inject(BusinessesGateway);
	return injectQuery(() => ({
		queryKey: [...BUSINESSES_KEY, 'ledger', id(), side()],
		queryFn: () => firstValueFrom(gateway.ledger(id() as string, { side: side(), pageSize: 200 })),
		enabled: !!id(),
	}));
}

/** The zones a business can be put in; RETAIL first. */
export function injectZoneChoicesQuery(enabled: () => boolean = () => true) {
	const gateway = inject(BusinessesGateway);
	return injectQuery(() => ({
		queryKey: [...BUSINESSES_KEY, 'zones'],
		queryFn: () => firstValueFrom(gateway.zones()),
		enabled: enabled(),
		staleTime: 60_000,
	}));
}

/** Whether the company's set-off switch is on (Settings › Features); read only by those who may settle. */
export function injectSetOffSwitchQuery(enabled: () => boolean) {
	const gateway = inject(BusinessesGateway);
	return injectQuery(() => ({
		queryKey: [...BUSINESSES_KEY, 'set-off-switch'],
		queryFn: () => firstValueFrom(gateway.setOffSwitch()),
		enabled: enabled(),
	}));
}

export function injectBusinessBalancesQuery(id: () => string | null) {
	const gateway = inject(BusinessesGateway);
	return injectQuery(() => ({
		queryKey: [...BUSINESSES_KEY, 'balances', id()],
		queryFn: () => firstValueFrom(gateway.balances(id() as string)),
		enabled: !!id(),
	}));
}
