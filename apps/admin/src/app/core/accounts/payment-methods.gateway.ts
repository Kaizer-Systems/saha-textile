import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { onceFor } from '@core/interceptors/once-saves';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	PaymentChoices,
	PaymentChoicesQuery,
	PaymentInstrumentChoice,
	PaymentMethodChoice,
	PaymentMethodBankWrite,
	PaymentMethodEdit,
	PaymentMethodFeesWrite,
	PaymentMethodKind,
	PaymentProviders,
	PaymentProvidersQuery,
	PaymentMethodsView,
	PaymentMethodWrite,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The page words every refusal itself, so the writes keep the global error toast out. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

export const PAYMENT_METHOD_KEYS = {
	all: ['payment-methods'] as const,
	choices: (query: PaymentChoicesQuery) => ['payment-methods', 'choices', query] as const,
	providers: (kind: PaymentProvidersQuery['kind']) => ['payment-methods', 'providers', kind] as const,
};

/**
 * One icon per kind (brief 26 revision 9, agreed with the orders screens on 30 Nov): a method staff add gets its
 * kind's icon, wherever payments are listed.
 */
export const PAYMENT_KIND_ICON: Readonly<Record<PaymentMethodKind, string>> = {
	cash: 'ri-cash-line',
	bankTransfer: 'ri-bank-line',
	upi: 'ri-qr-code-line',
	card: 'ri-bank-card-2-line',
	cashOnDelivery: 'ri-hand-coin-line',
	gateway: 'ri-secure-payment-line',
};

/** F4's second field: the instrument chosen, or the only usable one, picked by itself; null while it must be asked. */
export function instrumentOf(method: PaymentMethodChoice, chosen: string): string | null {
	if (chosen) return chosen;
	const usable = method.instruments.filter((row) => !row.off);
	return usable.length === 1 ? (usable[0] as PaymentInstrumentChoice).id : null;
}

/** The one instrument a method has, when usable: shown rather than asked ("Plutus 2 (the only one here)"). */
export function onlyInstrument(method: PaymentMethodChoice): string | null {
	const only = method.instruments.length === 1 ? (method.instruments[0] as PaymentInstrumentChoice) : null;
	return only && !only.off ? only.path.join(' › ') : null;
}

/** Settings › Payment methods (brief 26 revision 9) and the lists payment screens offer. */
@Injectable({ providedIn: 'root' })
export class PaymentMethodsGateway {
	private readonly http = inject(HttpClient);
	private readonly url = (path = '') => `${runtimeConfig.apiUrl}/admin/payment-methods${path}`;

	view(): Observable<PaymentMethodsView> {
		return this.http.get<PaymentMethodsView>(this.url());
	}
	choices(query: PaymentChoicesQuery): Observable<PaymentChoices> {
		const params: Record<string, string> = { screen: query.screen };
		if (query.locationId) params['locationId'] = query.locationId;
		return this.http.get<PaymentChoices>(this.url('/choices'), { params });
	}
	/** F5: the card machine providers or couriers a payout file comes from. */
	providers(kind: PaymentProvidersQuery['kind']): Observable<PaymentProviders> {
		return this.http.get<PaymentProviders>(this.url('/providers'), { params: { kind } });
	}
	/** `opening` tells one opening of the form on the page from the next. */
	add(write: PaymentMethodWrite, opening: string): Observable<PaymentMethodsView> {
		return this.http.post<PaymentMethodsView>(this.url(), write, {
			context: onceFor(opening).set(QUIET_ERRORS, true),
		});
	}
	edit(id: string, write: PaymentMethodEdit): Observable<PaymentMethodsView> {
		return this.http.post<PaymentMethodsView>(this.url(`/${encodeURIComponent(id)}`), write, QUIET);
	}
	setBank(id: string, write: PaymentMethodBankWrite): Observable<PaymentMethodsView> {
		return this.http.post<PaymentMethodsView>(this.url(`/${encodeURIComponent(id)}/bank`), write, QUIET);
	}
	/** Revision 10, H9: who sends a provider's fee invoices, and where its charges go. */
	setFees(id: string, write: PaymentMethodFeesWrite): Observable<PaymentMethodsView> {
		return this.http.post<PaymentMethodsView>(this.url(`/${encodeURIComponent(id)}/fees`), write, QUIET);
	}
	clearBank(id: string, version: number): Observable<PaymentMethodsView> {
		return this.http.post<PaymentMethodsView>(
			this.url(`/${encodeURIComponent(id)}/bank/clear`),
			{ version },
			QUIET,
		);
	}
	remove(id: string): Observable<PaymentMethodsView> {
		return this.http.post<PaymentMethodsView>(this.url(`/${encodeURIComponent(id)}/remove`), {}, QUIET);
	}
}
