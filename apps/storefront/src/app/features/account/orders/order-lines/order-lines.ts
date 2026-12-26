import { Component, computed, input } from '@angular/core';
import { RouterModule } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';

import { quantityIn, quantityText } from '@core/catalog/metre-length';

import { orderMoney } from '../order-money';
import { lineParts, notSentKey } from '../order-trail';
import { orderLineGroups } from './order-line-groups';

import type { Phrase } from '../order-parcels';
import type { ShopOrderView } from '@saha-textile/contracts';

/**
 * An order's lines as cards (owner, 22 Nov 2026: the order page on phones, no sideways scroll, "next level"): each
 * line of its own is a card with its picture, name, choices and money; a set's pieces, their free items and its
 * extras hang beneath it on a rail, numbered, as the cart draws them. Usable wherever an order is shown whole (the
 * order page today; a thank-you page later).
 */
@Component({
	selector: 'app-order-lines',
	templateUrl: './order-lines.html',
	styleUrls: ['./order-lines.scss'],
	imports: [TranslocoModule, RouterModule],
})
export class OrderLines {
	readonly order = input.required<ShopOrderView>();
	/** OD11: where each line's pieces are, for a split order ("1 in parcel 1 · 1 waiting to ship"). */
	readonly where = input<Record<string, Phrase[]>>({});

	readonly groups = computed(() => orderLineGroups(this.order().lines));
	readonly money = orderMoney;
	/** Picture 6: a line's rows (two when some of its pieces couldn't be sent), and the words under the second. */
	readonly parts = lineParts;
	readonly notSentKey = notSentKey;
	readonly quantityIn = quantityIn;
	readonly quantityText = quantityText;
	/** The buyer's other orders that took the place of the pieces that couldn't be sent. */
	readonly replacedBy = computed(() => this.order().notSent?.replacedBy ?? []);
}
