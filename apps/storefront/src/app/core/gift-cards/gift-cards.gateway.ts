import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, type Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { backgroundRequest } from '@core/interceptors/background-request';

import type {
	GiftCardAdded,
	GiftCardChoice,
	GiftCardStatement,
	GiftCardStatementFile,
	ShopGiftCardLink,
	ShopGiftCardPage,
	ShopGiftCards,
} from '@saha-textile/contracts';

/** The gift card's own reads and writes; every refusal is said by the screen that asked, so none toasts. */
@Injectable({ providedIn: 'root' })
export class GiftCardsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}${path}`;
	private readonly quiet = { withCredentials: true, context: backgroundRequest() };

	/** The gift card page: on sale or not, the amounts, the occasions and their designs, in the page's language. */
	page(locale: string): Observable<ShopGiftCardPage> {
		return this.http.get<ShopGiftCardPage>(this.api('/storefront/gift-cards/page'), {
			...this.quiet,
			params: { locale },
		});
	}

	/** A gift card into the bag: its own line, product `gift-card`, its design as the variation. */
	addToBag(choice: GiftCardChoice): Observable<unknown> {
		return this.http.post(
			this.api('/cart/current/lines'),
			{ productId: 'gift-card', variationId: choice.designId, quantity: 1, giftCard: choice },
			this.quiet,
		);
	}

	mine(locale: string): Observable<ShopGiftCards> {
		return this.http.get<ShopGiftCards>(this.api('/storefront/gift-cards'), { ...this.quiet, params: { locale } });
	}

	/** Adds a card by its code (as typed) or by its own link. */
	add(input: { code: string } | { link: string }): Observable<GiftCardAdded> {
		return this.http.post<GiftCardAdded>(this.api('/storefront/gift-cards/add'), input, this.quiet);
	}

	statement(cardId: string | null, pageSize = 100): Observable<GiftCardStatement> {
		let params = new HttpParams().set('page', 1).set('pageSize', pageSize);
		if (cardId) params = params.set('cardId', cardId);
		return this.http.get<GiftCardStatement>(this.api('/storefront/gift-cards/statement'), {
			...this.quiet,
			params,
		});
	}

	/** The statement as a PDF or an Excel file, read with the session so it can be saved. */
	statementFile(format: GiftCardStatementFile, cardId: string | null): Observable<Blob> {
		const params = cardId ? new HttpParams().set('cardId', cardId) : new HttpParams();
		return this.http.get(this.api(`/storefront/gift-cards/statement/${format}`), {
			...this.quiet,
			params,
			responseType: 'blob',
		});
	}

	/** The page a card's own link opens: the card, never its code. */
	link(link: string, locale: string): Observable<ShopGiftCardLink> {
		return this.http.get<ShopGiftCardLink>(this.api(`/storefront/gift-cards/link/${encodeURIComponent(link)}`), {
			...this.quiet,
			params: { locale },
		});
	}
}

/** The gift card page's data, kept for a minute (the footer and account menu read it too, for "on sale"). */
export function injectGiftCardPageQuery(locale: () => string) {
	const gateway = inject(GiftCardsGateway);
	return injectQuery(() => ({
		queryKey: ['gift-cards', 'page', locale()],
		queryFn: () => firstValueFrom(gateway.page(locale())),
		staleTime: 60_000,
	}));
}

/** The signed-in shopper's gift cards and wallet balance. */
export function injectMyGiftCardsQuery(locale: () => string, enabled: () => boolean = () => true) {
	const gateway = inject(GiftCardsGateway);
	return injectQuery(() => ({
		queryKey: ['gift-cards', 'mine', locale()],
		queryFn: () => firstValueFrom(gateway.mine(locale())),
		enabled: enabled(),
	}));
}

/** The statement, newest first, one card's or every card's. */
export function injectGiftCardStatementQuery(cardId: () => string | null, enabled: () => boolean = () => true) {
	const gateway = inject(GiftCardsGateway);
	return injectQuery(() => ({
		queryKey: ['gift-cards', 'statement', cardId()],
		queryFn: () => firstValueFrom(gateway.statement(cardId())),
		enabled: enabled(),
	}));
}
