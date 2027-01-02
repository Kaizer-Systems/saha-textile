import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, type Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { onceFor } from '@core/interceptors/once-saves';
import { queryParams } from '@core/purchasing/purchasing.gateway';

import type {
	AdminGiftCardDesigns,
	AdminGiftCardDetail,
	AdminGiftCardList,
	AdminGiftCardListQuery,
	GiftCard,
	GiftCardArtUpload,
	GiftCardDesign,
	GiftCardDesignUpdate,
	GiftCardDesignWrite,
	GiftCardOccasion,
	GiftCardOccasionUpdate,
	GiftCardOccasionWrite,
	GiftCardSettings,
	GiftCardSettingsWrite,
	PromotionalGiftCardIssued,
	PromotionalGiftCardWrite,
	RefundVoucher,
} from '@saha-textile/contracts';

export const GIFT_CARD_KEYS = {
	all: ['gift-cards'] as const,
	list: (query: Partial<AdminGiftCardListQuery>) => ['gift-cards', 'list', query] as const,
	card: (id: string) => ['gift-cards', 'card', id] as const,
	settings: ['gift-cards', 'settings'] as const,
	designs: ['gift-cards', 'designs'] as const,
};

/**
 * Gift cards (brief "Gift cards", approved 7 Dec 2026): Customers › Gift cards, one card's page, promotional cards,
 * Settings › Gift cards, and Products › Gift card's occasions and designs with their art.
 */
@Injectable({ providedIn: 'root' })
export class GiftCardsGateway {
	private readonly http = inject(HttpClient);
	private readonly cards = (path = '') => `${runtimeConfig.apiUrl}/admin/gift-cards${path}`;
	private readonly designs = (path = '') => `${runtimeConfig.apiUrl}/admin/gift-card-designs${path}`;
	private readonly id = (value: string) => encodeURIComponent(value);

	list(query: Partial<AdminGiftCardListQuery>): Observable<AdminGiftCardList> {
		return this.http.get<AdminGiftCardList>(this.cards(), { params: queryParams(query) });
	}

	card(id: string): Observable<AdminGiftCardDetail> {
		return this.http.get<AdminGiftCardDetail>(this.cards(`/${this.id(id)}`));
	}

	resend(id: string): Observable<GiftCard> {
		return this.http.post<GiftCard>(this.cards(`/${this.id(id)}/resend`), {});
	}

	block(id: string, reason: string): Observable<GiftCard> {
		return this.http.post<GiftCard>(this.cards(`/${this.id(id)}/block`), { reason });
	}

	refundToBuyer(id: string): Observable<{ card: GiftCard; vouchers: RefundVoucher[] }> {
		return this.http.post<{ card: GiftCard; vouchers: RefundVoucher[] }>(
			this.cards(`/${this.id(id)}/refund-to-buyer`),
			{},
		);
	}

	promotional(write: PromotionalGiftCardWrite): Observable<PromotionalGiftCardIssued> {
		return this.http.post<PromotionalGiftCardIssued>(this.cards('/promotional'), write);
	}

	settings(): Observable<GiftCardSettings> {
		return this.http.get<GiftCardSettings>(this.cards('/settings'));
	}

	saveSettings(write: GiftCardSettingsWrite): Observable<GiftCardSettings> {
		return this.http.put<GiftCardSettings>(this.cards('/settings'), write);
	}

	listDesigns(): Observable<AdminGiftCardDesigns> {
		return this.http.get<AdminGiftCardDesigns>(this.designs());
	}

	addOccasion(write: GiftCardOccasionWrite): Observable<GiftCardOccasion> {
		return this.http.post<GiftCardOccasion>(this.designs('/occasions'), write);
	}

	saveOccasion(id: string, write: GiftCardOccasionUpdate): Observable<GiftCardOccasion> {
		return this.http.put<GiftCardOccasion>(this.designs(`/occasions/${this.id(id)}`), write);
	}

	/** `expectedIds`: the order they stood in before. */
	orderOccasions(ids: readonly string[], expectedIds: readonly string[]): Observable<void> {
		return this.http.put<void>(this.designs('/occasions/order'), { ids, expectedIds });
	}

	/** `file` names one of several added from their files. */
	addDesign(write: GiftCardDesignWrite, file?: string): Observable<GiftCardDesign> {
		return this.http.post<GiftCardDesign>(this.designs('/designs'), write, file ? { context: onceFor(file) } : {});
	}

	saveDesign(id: string, write: GiftCardDesignUpdate): Observable<GiftCardDesign> {
		return this.http.put<GiftCardDesign>(this.designs(`/designs/${this.id(id)}`), write);
	}

	orderDesigns(ids: readonly string[], expectedIds: readonly string[]): Observable<void> {
		return this.http.put<void>(this.designs('/designs/order'), { ids, expectedIds });
	}

	/** Each file put in storage, and its key there. */
	private readonly stored = new WeakMap<File, string>();

	/**
	 * A design's picture put in storage; the key it gives goes with the design's save (`artKey`). `type` is what the file is,
	 * whatever its name says. A file is sent once: Save pressed again is then the same save, and is found if it had been
	 * saved after all.
	 */
	async storeArt(file: File, type: string): Promise<string> {
		const before = this.stored.get(file);
		if (before) return before;
		const address = this.designs('/art/upload');
		const upload = await firstValueFrom(this.http.post<GiftCardArtUpload>(address, { contentType: type }));
		await this.putFile(upload, file);
		this.stored.set(file, upload.key);
		return upload.key;
	}

	/**
	 * Straight to storage, at the signed address, with exactly the headers its signature covers (outside the app's
	 * interceptors, as the media library's uploads go). Refused with `gift_card_art_upload_failed`.
	 */
	private async putFile(upload: GiftCardArtUpload, file: Blob): Promise<void> {
		const put = await fetch(upload.url, { method: 'PUT', headers: upload.headers, body: file });
		if (!put.ok) throw new Error('gift_card_art_upload_failed');
	}
}

export function injectGiftCardList(query: () => Partial<AdminGiftCardListQuery>) {
	const gateway = inject(GiftCardsGateway);
	return injectQuery(() => ({
		queryKey: GIFT_CARD_KEYS.list(query()),
		queryFn: () => firstValueFrom(gateway.list(query())),
	}));
}

export function injectGiftCard(id: () => string) {
	const gateway = inject(GiftCardsGateway);
	return injectQuery(() => ({
		queryKey: GIFT_CARD_KEYS.card(id()),
		queryFn: () => firstValueFrom(gateway.card(id())),
		enabled: !!id(),
	}));
}

export function injectGiftCardSettings() {
	const gateway = inject(GiftCardsGateway);
	return injectQuery(() => ({
		queryKey: GIFT_CARD_KEYS.settings,
		queryFn: () => firstValueFrom(gateway.settings()),
	}));
}

export function injectGiftCardDesigns() {
	const gateway = inject(GiftCardsGateway);
	return injectQuery(() => ({
		queryKey: GIFT_CARD_KEYS.designs,
		queryFn: () => firstValueFrom(gateway.listDesigns()),
	}));
}
