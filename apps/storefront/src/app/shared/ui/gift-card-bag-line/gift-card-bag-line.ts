import { Component, computed, inject, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { bagLineKey, bagLineParams } from '@core/gift-cards/gift-card-words';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { SettingStore } from '@core/state/setting.store';

import type { CartGiftCard } from '@saha-textile/contracts';

/**
 * A gift card's line in the bag, the cart and the checkout summary (brief S2): "Gift card · ₹5,000 for Riya, sends
 * 21 Oct", then "Durga Puja design" under it.
 */
@Component({
	selector: 'app-gift-card-bag-line',
	templateUrl: './gift-card-bag-line.html',
	imports: [TranslocoModule],
})
export class GiftCardBagLine {
	private readonly settings = inject(SettingStore);
	private readonly locale = inject(ACTIVE_LOCALE);

	readonly card = input.required<CartGiftCard>();

	readonly key = computed(() => bagLineKey(this.card()));
	readonly params = computed(() =>
		bagLineParams(this.card(), this.settings.selectedCurrency()?.symbol ?? '', this.locale),
	);
}
