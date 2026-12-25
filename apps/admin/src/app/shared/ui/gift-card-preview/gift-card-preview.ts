import { Component, computed, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/purchasing';

import { injectBrandQuery } from '@core/brand/brand.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { rupees } from '@core/purchasing/purchasing-format';

import type { GiftCardArtSize, GiftCardTextTone, GiftCardWordsSide } from '@saha-textile/contracts';

/** The preview's sample names (gift card face brief, owner 11 Dec 2026). */
export const GIFT_CARD_SAMPLE_TO = 'Piya';
export const GIFT_CARD_SAMPLE_FROM = 'Shinjan';
/** A preview never shows a real code (real codes only in the email and on the printed card). */
export const GIFT_CARD_CODE_PLACEHOLDER = 'XXXX XXXX XXXX XXXX';

/**
 * A gift card as it looks (gift card face brief, approved 11 Dec 2026): the design's art with the face laid over it in
 * the page itself, so the words stay sharp and translatable. The face: the Brand Kit's full logo on a woven label,
 * "Gift card" in a soft italic serif, the amount, "For … · from …", all inside one side's 42 %, and the full-width
 * frosted code band. The design's text tone picks light or dark lettering and the band's tint. Without art, the plain
 * brand card with its dotted borders. "Show the safe zones" lays the template's guides over it.
 */
@Component({
	selector: 'app-gift-card-preview',
	templateUrl: './gift-card-preview.html',
	styleUrl: './gift-card-preview.scss',
	imports: [TranslocoModule, AdminDatePipe],
})
export class GiftCardPreview {
	private readonly brand = injectBrandQuery();

	readonly sizes = input<readonly GiftCardArtSize[]>([]);
	/** A picture chosen but not yet saved (Add a design), shown in place of the sizes. */
	readonly localArt = input<string | null>(null);
	readonly textTone = input<GiftCardTextTone>('light');
	/** Which side the words sit on: the art's calm side. */
	readonly wordsSide = input<GiftCardWordsSide>('left');
	readonly amountINR = input(0);
	/** Read out with the card only; the face never shows the occasion. */
	readonly occasion = input('');
	readonly recipient = input('');
	readonly from = input('');
	/** No real card behind it (a design): the sample names stand in. */
	readonly sample = input(false);
	/** Masked on a card's page ("•••• 7Q4R"); empty shows the placeholder code. */
	readonly code = input('');
	/** The card's last day (YYYY-MM-DD); empty reads as a year from today. */
	readonly validUntil = input('');
	readonly safeZones = input(false);

	readonly plain = computed(() => !this.localArt() && !this.sizes().length);
	readonly amount = computed(() => rupees(this.amountINR()).replace(/\.00$/, ''));
	readonly to = computed(() => this.recipient() || (this.sample() ? GIFT_CARD_SAMPLE_TO : ''));
	readonly sender = computed(() => this.from() || (this.sample() ? GIFT_CARD_SAMPLE_FROM : ''));
	readonly shownCode = computed(() => this.code() || GIFT_CARD_CODE_PLACEHOLDER);
	readonly until = computed(() => {
		if (this.validUntil()) return this.validUntil();
		const [year, month, day] = istDay(new Date()).split('-').map(Number) as [number, number, number];
		return istDay(new Date(Date.UTC(year + 1, month - 1, day)));
	});
	/** The shop's full logo (the label is white, so the light logo always). */
	readonly logo = computed(() => this.brand.data()?.logo ?? null);
	readonly shopName = computed(() => this.brand.data()?.shopName || 'Saha Textile');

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
