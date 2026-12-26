import type { Cart, CartLine, GiftCardChoice } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { CartLinesService } from '../src/cart/cart-lines.service';
import { CartService, lineKey } from '../src/cart/cart.service';
import { loadConfig } from '../src/config/app-config';

/** A gift card in the bag (brief "Gift cards", 7 Dec 2026): its own line, priced by the gift card rules. */

const config = loadConfig({
	JWT_ACCESS_SECRET: 'a'.repeat(32),
	JWT_REFRESH_SECRET: 'b'.repeat(32),
	CSRF_SECRET: 'c'.repeat(32),
});
const shopper = { userId: 'cus_1', sessionId: 's', audience: 'storefront', role: null, permissions: [] } as never;

const choice = (over: Partial<GiftCardChoice> = {}): GiftCardChoice => ({
	designId: 'gcd_1',
	amount: 5_000,
	currency: 'INR',
	delivery: 'send',
	recipientName: 'Riya',
	recipientContact: 'riya@example.com',
	recipientMobile: { countryCallingCode: '91', number: '9830012345' },
	message: '',
	fromName: 'Ananya',
	sendAt: null,
	...over,
});

const harness = (lines: CartLine[] = []) => {
	let saved: Cart | null = lines.length
		? { id: 'cart_1', userId: 'cus_1', guestToken: null, currency: 'INR', lines }
		: null;
	const carts = {
		findById: vi.fn(),
		findByUserId: vi.fn(async () => saved),
		findByGuestToken: vi.fn(async () => null),
		save: vi.fn(async (cart: Cart) => {
			saved = cart;
			return cart;
		}),
		deleteById: vi.fn(),
	};
	const giftCards = {
		price: vi.fn(async (picked: GiftCardChoice) => {
			if (picked.designId === 'hidden') throw new Error('gift_card_design_unavailable');
			return {
				amountINR: picked.amount,
				view: {
					...picked,
					occasionId: 'gco_1',
					designName: 'Durga Puja',
					textTone: 'light',
					amountINR: picked.amount,
				},
			};
		}),
	};
	const service = new CartLinesService(
		carts as never,
		new CartService(carts as never, config),
		{ cartRead: vi.fn() } as never,
		giftCards as never,
		{ listKeepingPieces: async () => [] },
	);
	return { service, carts, giftCards };
};

describe('a gift card in the bag', () => {
	it('adds each card as its own line of one, priced by the rupees it holds', async () => {
		const { service, giftCards } = harness();
		const first = await service.add(
			{ productId: 'gift-card', variationId: 'gcd_1', quantity: 1, giftCard: choice() },
			{ principal: shopper },
		);
		const second = await service.add(
			{ productId: 'gift-card', variationId: 'gcd_1', quantity: 1, giftCard: choice({ amount: 1_000 }) },
			{ principal: shopper },
		);
		expect(first.view.lines).toHaveLength(1);
		expect(second.view.lines).toHaveLength(2);
		expect(second.view.lines[1]).toMatchObject({
			productId: 'gift-card',
			title: 'Gift card',
			sku: 'GIFT-CARD',
			variantLabel: 'Durga Puja',
			quantity: 1,
			lineTotalINR: 1_000,
			available: null,
			problem: null,
			giftCard: { amount: 1_000 },
		});
		expect(second.view.subtotalINR).toBe(6_000);
		expect(giftCards.price).toHaveBeenCalledWith(expect.objectContaining({ designId: 'gcd_1' }), 'en');
	});

	it('refuses a gift card line that isn’t whole: no choice, another product, another design, more than one', async () => {
		const { service } = harness();
		for (const input of [
			{ productId: 'gift-card', variationId: 'gcd_1', quantity: 1 },
			{ productId: 'p1', variationId: 'gcd_1', quantity: 1, giftCard: choice() },
			{ productId: 'gift-card', variationId: 'gcd_2', quantity: 1, giftCard: choice() },
			{ productId: 'gift-card', variationId: 'gcd_1', quantity: 2, giftCard: choice() },
		])
			await expect(service.add(input as never, { principal: shopper })).rejects.toMatchObject({
				response: { issues: [expect.objectContaining({ code: 'gift_card_line_invalid' })] },
			});
	});

	it('keeps one card a line, and shows a card whose design went as unavailable', async () => {
		const line: CartLine = {
			id: 'line_gc',
			productId: 'gift-card',
			variationId: 'hidden',
			quantity: 1,
			addons: [],
			bundle: null,
			free: [],
			giftCard: choice({ designId: 'hidden' }),
		};
		const { service } = harness([line]);
		const view = await service.update('line_gc', { quantity: 1 }, { principal: shopper });
		expect(view.lines[0]).toMatchObject({
			problem: 'unavailable',
			lineTotalINR: 0,
			variantLabel: null,
			giftCard: null,
		});
		expect(view.subtotalINR).toBe(0);
		await expect(service.update('line_gc', { quantity: 2 }, { principal: shopper })).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'gift_card_one_per_line' })] },
		});
	});

	it('never merges two gift card lines when a guest signs in', () => {
		const card = (id: string): CartLine => ({
			id,
			productId: 'gift-card',
			variationId: 'gcd_1',
			quantity: 1,
			addons: [],
			bundle: null,
			free: [],
			giftCard: choice(),
		});
		expect(lineKey(card('a'))).not.toBe(lineKey(card('b')));
	});
});
