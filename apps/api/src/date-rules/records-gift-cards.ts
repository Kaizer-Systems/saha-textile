import { Injectable } from '@nestjs/common';
import type { GIFT_CARD_DATE_FIELDS } from '@saha-textile/contracts';

import type { DateReader } from './date-records';

/**
 * The moment a gift card goes. Its buyer picks it in the shop, whose page carries the last one (`ShopGiftCardPage`), and
 * no screen of the admin enters it; whoever may read the cards may read its limits. It follows no other day.
 */
@Injectable()
export class GiftCardDateRecords {
	readonly readers: Readonly<Record<(typeof GIFT_CARD_DATE_FIELDS)[number], DateReader>> = {
		'giftCard.sendAt': {
			ask: ['customer.index'],
			enter: 'customer.update',
			place: null,
			read: async () => ({}),
		},
	};
}
