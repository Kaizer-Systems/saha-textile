import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { backgroundRequest, lostAnswerOnPage } from '@core/interceptors/background-request';

import type {
	CheckoutConfirm,
	CheckoutHandoff,
	CheckoutPaymentOutcome,
	CheckoutPlace,
	CheckoutQuote,
	CheckoutRequest,
	PayPageView,
	PayPageWallet,
	PayPageWalletPay,
	PayPageWalletResult,
	SavedAddressWrite,
	ShopCurrency as ContractShopCurrency,
} from '@saha-textile/contracts';

/** One cart line as the server prices it, with what the checkout's summary draws (picture, MRP). */
export interface CheckoutCartLine {
	id: string;
	title: string;
	quantity: number;
	unitPriceINR: number;
	mrpINR: number | null;
	image: { roles: Record<string, Array<{ url: string }>> } | null;
	/** Fabric by the metre: what is left of it reads as a length. */
	soldBy?: 'piece' | 'metre';
	shortestCutTenths?: number | null;
}

/** A currency the API prices in (`GET /currency`): the list the checkout's quote is checked against. */
export type ShopCurrency = ContractShopCurrency;

/**
 * The shop checkout (shipping brief shop01–shop06; orders brief shop07–shop17): the server prices
 * every step (addresses, shipping with its reason, coupons, the gateway the currency picks) and the
 * shop only shows its answer. Saved addresses go through the checked address-book routes.
 */
@Injectable({ providedIn: 'root' })
export class CheckoutGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}${path}`;

	cart(): Observable<{ lines: CheckoutCartLine[] }> {
		return this.http.get<{ lines: CheckoutCartLine[] }>(this.api('/cart/current'));
	}

	/** The page says above Pay why there is no price, so a refused quote gets no notice of its own. */
	quote(body: CheckoutRequest): Observable<CheckoutQuote> {
		return this.http.post<CheckoutQuote>(this.api('/storefront/checkout/quote'), body, {
			context: backgroundRequest(),
		});
	}

	/** Why Pay was refused, or got no answer, stands on the page where it belongs, so it gets no notice of its own. */
	place(body: CheckoutPlace): Observable<CheckoutHandoff> {
		return this.http.post<CheckoutHandoff>(this.api('/storefront/checkout/place'), body, {
			context: backgroundRequest(),
		});
	}

	attempt(attemptId: string): Observable<CheckoutPaymentOutcome> {
		return this.http.get<CheckoutPaymentOutcome>(
			this.api(`/storefront/checkout/attempts/${encodeURIComponent(attemptId)}`),
		);
	}

	/** The return page says itself that the payment could not be checked, and where to look. */
	confirm(attemptId: string, body: CheckoutConfirm): Observable<CheckoutPaymentOutcome> {
		return this.http.post<CheckoutPaymentOutcome>(
			this.api(`/storefront/checkout/attempts/${encodeURIComponent(attemptId)}/confirm`),
			body,
			{ context: lostAnswerOnPage() },
		);
	}

	/**
	 * Saved addresses with the country rules (shop15, shop16, shop17 "Save to my addresses"). The pop-up says why one was
	 * not saved, so it gets no notice of its own.
	 */
	saveAddress(addressId: string | null, body: SavedAddressWrite): Observable<unknown> {
		const base = this.api('/storefront/account/address-book');
		const options = { context: backgroundRequest() };
		return addressId
			? this.http.put(`${base}/${encodeURIComponent(addressId)}`, body, options)
			: this.http.post(base, body, options);
	}

	/** The currencies the API prices in; the currency popups keep to these (shop04, shop05). */
	currencies(): Observable<ShopCurrency[]> {
		return this.http.get<ShopCurrency[]>(this.api('/currency'));
	}

	/** Our pay page (shop10, shop11): the order, its total and the gateway's request, or why it ended. */
	payPage(token: string): Observable<PayPageView> {
		return this.http.get<PayPageView>(this.api(`/storefront/pay/${encodeURIComponent(token)}`));
	}

	/** Delivery charges brief Q7: the pay page's wallet step, priced against the request the link opens now. */
	payPageWallet(token: string): Observable<PayPageWallet> {
		return this.http.get<PayPageWallet>(this.api(`/storefront/pay/${encodeURIComponent(token)}/wallet`));
	}

	/**
	 * Q7: pay the link with the wallet ticked, sending what the screen showed to be checked again (W5). The line above Pay
	 * says it when no answer came.
	 */
	payWithWallet(token: string, body: PayPageWalletPay): Observable<PayPageWalletResult> {
		return this.http.post<PayPageWalletResult>(
			this.api(`/storefront/pay/${encodeURIComponent(token)}/wallet`),
			body,
			{ context: lostAnswerOnPage() },
		);
	}
}

/** Sends the browser to the gateway: a plain redirect, or CCAvenue's signed form post. */
export function followHandoff(handoff: CheckoutHandoff['handoff'], doc: Document): void {
	if (handoff.kind === 'redirect') {
		doc.location.assign(handoff.url);
		return;
	}
	if (handoff.kind === 'form-post') {
		const form = doc.createElement('form');
		form.method = 'POST';
		form.action = handoff.url;
		for (const [name, value] of Object.entries(handoff.fields)) {
			const input = doc.createElement('input');
			input.type = 'hidden';
			input.name = name;
			input.value = value;
			form.appendChild(input);
		}
		doc.body.appendChild(form);
		form.submit();
	}
}
