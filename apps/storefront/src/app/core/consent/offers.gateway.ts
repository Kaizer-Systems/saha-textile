import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { backgroundRequest } from '@core/interceptors/background-request';

import type {
	AccountOffersResponse,
	AccountOffersUpdateRequest,
	NewsletterConfirmResult,
	NewsletterSubscribeRequest,
	NewsletterSubscribeResult,
	OffersLinkStatus,
	OffersRestoreResult,
	OffersResumeRequest,
	OffersStopRequest,
	OffersStopResult,
	OffersUndoRequest,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/**
 * Offers by email and SMS on the shop (consent brief, approved by the owner on 23 Dec 2026): the account's two
 * switches, the stop page's personal links, and the newsletter for guests. Every refusal is said by the screen that
 * asked, so none toasts.
 */
@Injectable({ providedIn: 'root' })
export class OffersGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}${path}`;
	private readonly quiet = { withCredentials: true, context: backgroundRequest() };

	/** Account › Notifications: both switches (no record yet means both off). */
	accountOffers(): Observable<AccountOffersResponse> {
		return this.http.get<AccountOffersResponse>(this.api('/storefront/account/offers'), this.quiet);
	}

	/**
	 * One switch on or off, saved at once. The request has no language field, so the page's language (in which the
	 * row's words are kept) goes as `?locale=`.
	 */
	setAccountOffer(body: AccountOffersUpdateRequest, locale?: string): Observable<AccountOffersResponse> {
		return this.http.put<AccountOffersResponse>(this.api('/storefront/account/offers'), body, {
			...this.quiet,
			params: locale ? { locale } : {},
		});
	}

	/** What a personal stop link would stop. Opening the page changes nothing. */
	readLink(token: string): Observable<OffersLinkStatus> {
		return this.http.post<OffersLinkStatus>(this.api('/offers/link'), { token }, this.quiet);
	}

	/** Confirm on the stop page: this channel only, or all offers. */
	stop(body: OffersStopRequest): Observable<OffersStopResult> {
		return this.http.post<OffersStopResult>(this.api('/offers/stop'), body, this.quiet);
	}

	/** Undo on the done page: turns back on exactly what that stop turned off. */
	undo(body: OffersUndoRequest): Observable<OffersRestoreResult> {
		return this.http.post<OffersRestoreResult>(this.api('/offers/undo'), body, this.quiet);
	}

	/** Turn back on, for a link whose channel is already off. */
	resume(body: OffersResumeRequest): Observable<OffersRestoreResult> {
		return this.http.post<OffersRestoreResult>(this.api('/offers/resume'), body, this.quiet);
	}

	/** The newsletter box and popup: a guest gets a confirm link; signed in, email offers turn on at once. */
	subscribe(body: NewsletterSubscribeRequest): Observable<NewsletterSubscribeResult> {
		return this.http.post<NewsletterSubscribeResult>(this.api('/newsletter/subscribe'), body, this.quiet);
	}

	/** The guest's confirm link, sent by the page after it opens. */
	confirmNewsletter(token: string): Observable<NewsletterConfirmResult> {
		return this.http.post<NewsletterConfirmResult>(this.api('/newsletter/confirm'), { token }, this.quiet);
	}
}
