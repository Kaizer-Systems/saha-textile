import { Component, computed, inject, input } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';

import { artSrcset, artUrl, monthYear } from '@core/gift-cards/gift-card-words';
import { injectBrandQuery } from '@data-access/queries/brand.queries';

import type { GiftCardArtSize, GiftCardTextTone, GiftCardWordsSide } from '@saha-textile/contracts';

/** A shop page never shows a real code: real codes are only in the email and on the printed card. */
export const GIFT_CARD_CODE_PLACEHOLDER = 'XXXX XXXX XXXX XXXX';

/**
 * A gift card as the shop draws it (gift card face brief, approved 11 Dec 2026; the same face as the admin's preview
 * and the emailed card): the design's art in AVIF or WebP, and over it the Brand Kit's full logo on a woven label,
 * "Gift card" in a soft italic serif, the amount and "For … · from …" inside one side's 42 %, and the full-width
 * frosted code band with the placeholder code and the month it is valid till. Light lettering over dark art, dark over
 * light. Without art, the plain brand card. The words stay sharp, readable by screen readers through the card's
 * description, and translatable.
 */
@Component({
	selector: 'app-gift-card-preview',
	templateUrl: './gift-card-preview.html',
	styleUrls: ['./gift-card-preview.scss'],
	imports: [TranslocoModule],
})
export class GiftCardPreview {
	private readonly brand = injectBrandQuery();
	private readonly lang = inject(TranslocoService).getActiveLang();

	readonly sizes = input<readonly GiftCardArtSize[]>([]);
	readonly textTone = input<GiftCardTextTone>('light');
	/** Which side the words sit on: the art's calm side. */
	readonly wordsSide = input<GiftCardWordsSide>('left');
	readonly amount = input('');
	/** Who it is for and who it is from, as typed (the page's placeholders stand in until then). */
	readonly to = input('');
	readonly from = input('');
	/** The card's last day (YYYY-MM-DD); empty leaves the month out. */
	readonly validUntil = input('');
	/** What a screen reader hears for the whole card. */
	readonly label = input('');
	/** The width the page draws it at, so the browser picks a size. */
	readonly width = input(560);
	/** A small card (account list, bag line, design tiles): the label, the amount and an empty band. */
	readonly mini = input(false);

	readonly code = GIFT_CARD_CODE_PLACEHOLDER;
	readonly plain = computed(() => !this.sizes().length);
	readonly avif = computed(() => artSrcset(this.sizes(), 'avif'));
	readonly webp = computed(() => artSrcset(this.sizes(), 'webp'));
	readonly fallback = computed(() => artUrl(this.sizes(), 'webp', this.width()));
	readonly media = computed(() => `${this.width()}px`);
	readonly until = computed(() => (this.validUntil() ? monthYear(this.validUntil(), this.lang) : ''));
	/** The shop's full logo (the label is white, so the light logo always). */
	readonly logo = computed(() => this.brand.data()?.logo ?? null);
	readonly shopName = computed(() => this.brand.data()?.shopName || 'Saha Textile');
}
