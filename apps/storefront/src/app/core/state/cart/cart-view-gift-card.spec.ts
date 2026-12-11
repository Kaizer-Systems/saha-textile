import { describe, expect, it } from 'vitest';

import { ApiCartLine, cartItem } from './cart-view';

import type { CartGiftCard } from '@saha-textile/contracts';

const line = (over: Partial<ApiCartLine> = {}): ApiCartLine => ({
	id: 'line_gc',
	productId: 'gift-card',
	slug: 'gift-cards',
	title: 'Gift card',
	image: null,
	sku: 'GIFT-CARD',
	variationId: 'gcd_1',
	variantLabel: 'Durga Puja',
	quantity: 1,
	available: null,
	basePriceINR: 5000,
	unitPriceINR: 5000,
	mrpINR: null,
	lineTotalINR: 5000,
	options: [],
	measurements: [],
	problem: null,
	...over,
});

describe('a gift card’s line in the bag', () => {
	it('carries who it is for and when it goes; other lines carry none', () => {
		const giftCard = { recipientName: 'Riya', amount: 5000, currency: 'INR' } as CartGiftCard;
		const card = cartItem(line({ giftCard }));
		expect(card.gift_card).toBe(giftCard);
		// Nothing to edit in the options popup: the design is the line's variation.
		expect(card.line_config).toBeUndefined();
		const plain = cartItem(line());
		expect(plain.gift_card).toBeNull();
		expect(plain.line_config).toBeDefined();
	});
});
