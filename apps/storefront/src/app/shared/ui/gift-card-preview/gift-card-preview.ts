import { Component, computed, input } from '@angular/core';

import { artSrcset, artUrl } from '@core/gift-cards/gift-card-words';

import type { GiftCardArtSize, GiftCardTextTone } from '@saha-textile/contracts';

/**
 * A gift card as the shop draws it (brief § the image pipeline: "the card is the art with the words laid over it in the
 * page itself"): the design's art in AVIF or WebP, and over it the wordmark, the amount, who it is for and from, the
 * occasion and (on a sent card) the code, in white over dark art or dark over light. Without art, the plain brand card.
 * The words stay sharp, readable by screen readers through the card's description, and translatable.
 */
@Component({
	selector: 'app-gift-card-preview',
	templateUrl: './gift-card-preview.html',
	styleUrls: ['./gift-card-preview.scss'],
})
export class GiftCardPreview {
	readonly sizes = input<readonly GiftCardArtSize[]>([]);
	readonly textTone = input<GiftCardTextTone>('light');
	readonly amount = input('');
	readonly to = input('');
	/** "For", in the page's language, before the name. */
	readonly forWord = input('For');
	/** "with love from Ananya", in the page's language. */
	readonly fromLine = input('');
	readonly occasion = input('');
	readonly code = input('');
	/** What a screen reader hears for the whole card. */
	readonly label = input('');
	/** The width the page draws it at, so the browser picks a size. */
	readonly width = input(560);
	/** A small card (account list, bag line): the words that fit, no occasion or code. */
	readonly mini = input(false);

	readonly plain = computed(() => !this.sizes().length);
	readonly avif = computed(() => artSrcset(this.sizes(), 'avif'));
	readonly webp = computed(() => artSrcset(this.sizes(), 'webp'));
	readonly fallback = computed(() => artUrl(this.sizes(), 'webp', this.width()));
	readonly media = computed(() => `${this.width()}px`);
}
