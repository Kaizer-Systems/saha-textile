import { Component, computed, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { rupees } from '@core/purchasing/purchasing-format';

import type { GiftCardArtSize, GiftCardTextTone } from '@saha-textile/contracts';

/**
 * A gift card as it looks (brief "Gift cards": the art with the words laid over it in the page itself, so they stay
 * sharp and translatable): the design's art at the version wanted (AVIF, then WebP, then the email JPEG), or the plain
 * brand card with its dotted borders when there is none. "Show the safe zones" lays the template's guides over it.
 */
@Component({
	selector: 'app-gift-card-preview',
	templateUrl: './gift-card-preview.html',
	styleUrl: './gift-card-preview.scss',
	imports: [TranslocoModule],
})
export class GiftCardPreview {
	readonly sizes = input<readonly GiftCardArtSize[]>([]);
	/** A picture chosen but not yet saved (Add a design), shown in place of the sizes. */
	readonly localArt = input<string | null>(null);
	readonly textTone = input<GiftCardTextTone>('light');
	readonly amountINR = input(0);
	readonly occasion = input('');
	readonly recipient = input('');
	readonly from = input('');
	/** Masked on a card's page ("•••• 7Q4R"); empty leaves it out. */
	readonly code = input('');
	readonly safeZones = input(false);

	readonly plain = computed(() => !this.localArt() && !this.sizes().length);
	readonly amount = computed(() => rupees(this.amountINR()).replace(/\.00$/, ''));

	/** The sizes of one format, as a `srcset`. */
	srcset(format: 'avif' | 'webp'): string {
		return this.sizes()
			.filter((size) => size.format === format)
			.map((size) => `${size.url} ${size.width}w`)
			.join(', ');
	}

	/** The picture a browser without AVIF or WebP shows: the email's JPEG, else the largest size. */
	readonly fallback = computed(() => {
		const sizes = this.sizes();
		const jpeg = sizes.find((size) => size.format === 'jpeg');
		return (jpeg ?? [...sizes].sort((a, b) => b.width - a.width)[0])?.url ?? '';
	});
}
