import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Cart } from '@saha-textile/contracts';

import { CartService } from '../src/cart/cart.service';
import { loadConfig } from '../src/config/app-config';

const config = loadConfig({
	JWT_ACCESS_SECRET: 'a'.repeat(32),
	JWT_REFRESH_SECRET: 'b'.repeat(32),
	CSRF_SECRET: 'c'.repeat(32),
});

function cart(overrides: Partial<Cart> = {}): Cart {
	return {
		id: 'cart_1',
		userId: 'user_a',
		guestToken: null,
		currency: 'INR',
		lines: [],
		...overrides,
	};
}

describe('CartService ownership / BOLA', () => {
	const repo = {
		findById: vi.fn(),
		findByUserId: vi.fn(),
		findByGuestToken: vi.fn(),
		save: vi.fn(async (c: Cart) => c),
		deleteById: vi.fn(),
		adoptGuestCart: vi.fn(),
	};
	const service = new CartService(repo as never, config);

	beforeEach(() => {
		vi.clearAllMocks();
		repo.save.mockImplementation(async (c: Cart) => c);
	});

	it('lets user A read their own cart', async () => {
		repo.findById.mockResolvedValueOnce(cart());
		await expect(
			service.getCart('cart_1', {
				principal: {
					userId: 'user_a',
					sessionId: 's',
					audience: 'storefront',
					role: null,
					permissions: [],
				},
			}),
		).resolves.toMatchObject({ id: 'cart_1' });
	});

	it('hides user B cart from user A (404, no existence leak)', async () => {
		repo.findById.mockResolvedValueOnce(cart({ userId: 'user_b' }));
		await expect(
			service.getCart('cart_1', {
				principal: {
					userId: 'user_a',
					sessionId: 's',
					audience: 'storefront',
					role: null,
					permissions: [],
				},
			}),
		).rejects.toThrow(NotFoundException);
	});

	it('rejects guest proof A against guest cart B', async () => {
		const guest = service.mintGuestToken();
		const other = service.mintGuestToken();
		repo.findById.mockResolvedValueOnce(cart({ userId: null, guestToken: guest.hash }));
		await expect(service.getCart('cart_1', { guestToken: other.raw })).rejects.toThrow(NotFoundException);
	});

	it('allows the matching guest proof', async () => {
		const guest = service.mintGuestToken();
		repo.findById.mockResolvedValueOnce(cart({ userId: null, guestToken: guest.hash }));
		await expect(service.getCart('cart_1', { guestToken: guest.raw })).resolves.toMatchObject({ id: 'cart_1' });
	});

	it('adopts a guest cart when the user has none', async () => {
		const guest = service.mintGuestToken();
		repo.findByGuestToken.mockResolvedValueOnce(
			cart({
				id: 'cart_guest',
				userId: null,
				guestToken: guest.hash,
				lines: [
					{
						id: 'line_1',
						productId: 'p1',
						variationId: null,
						quantity: 1,
						addons: [],
						bundle: null,
						free: [],
					},
				],
			}),
		);
		// The store takes the guest bag and makes it the account's in one step (`adoptGuestCart`).
		repo.adoptGuestCart.mockResolvedValueOnce(cart({ id: 'cart_guest', userId: 'cus_1', guestToken: null }));

		const merged = await service.mergeGuestCartForUser('cus_1', guest.raw);
		expect(merged).toMatchObject({ id: 'cart_guest', userId: 'cus_1', guestToken: null });
		expect(repo.adoptGuestCart).toHaveBeenCalledWith(
			expect.objectContaining({ guestCartId: 'cart_guest', guestTokenHash: guest.hash, userId: 'cus_1' }),
		);
		expect(repo.save).not.toHaveBeenCalled();
		expect(repo.deleteById).not.toHaveBeenCalled();
	});

	it('sums duplicate lines, in the store’s one step that takes the guest cart', async () => {
		const guest = service.mintGuestToken();
		repo.findByGuestToken.mockResolvedValueOnce(
			cart({
				id: 'cart_guest',
				userId: null,
				guestToken: guest.hash,
				lines: [
					{
						id: 'line_g',
						productId: 'p1',
						variationId: null,
						quantity: 2,
						addons: [],
						bundle: null,
						free: [],
					},
				],
			}),
		);
		repo.findByUserId.mockResolvedValueOnce(
			cart({
				id: 'cart_user',
				userId: 'cus_1',
				lines: [
					{
						id: 'line_u',
						productId: 'p1',
						variationId: null,
						quantity: 1,
						addons: [],
						bundle: null,
						free: [],
					},
				],
			}),
		);

		// The store's step, as the stand-in can do it: the account's bag with the guest's lines joined by `merge`.
		const account = cart({
			id: 'cart_user',
			userId: 'cus_1',
			lines: [
				{ id: 'line_u', productId: 'p1', variationId: null, quantity: 1, addons: [], bundle: null, free: [] },
			],
		});
		const guestLines: Cart['lines'] = [
			{ id: 'line_g', productId: 'p1', variationId: null, quantity: 2, addons: [], bundle: null, free: [] },
		];
		repo.adoptGuestCart.mockImplementationOnce(
			async (input: { merge: (into: Cart['lines'], from: Cart['lines']) => Cart['lines'] }) => ({
				...account,
				lines: input.merge(account.lines, guestLines),
			}),
		);

		const merged = await service.mergeGuestCartForUser('cus_1', guest.raw);
		expect(merged?.id).toBe('cart_user');
		expect(merged?.lines).toEqual([
			{ id: 'line_u', productId: 'p1', variationId: null, quantity: 3, addons: [], bundle: null, free: [] },
		]);
		expect(repo.adoptGuestCart).toHaveBeenCalledWith(
			expect.objectContaining({ guestCartId: 'cart_guest', guestTokenHash: guest.hash, userId: 'cus_1' }),
		);
		expect(repo.deleteById).not.toHaveBeenCalled();
	});

	it('ignores a stolen guest cookie already bound to another user', async () => {
		const guest = service.mintGuestToken();
		repo.findByGuestToken.mockResolvedValueOnce(
			cart({ id: 'cart_stolen', userId: 'cus_other', guestToken: guest.hash }),
		);
		repo.findByUserId.mockResolvedValueOnce(cart({ id: 'cart_user', userId: 'cus_1' }));

		const merged = await service.mergeGuestCartForUser('cus_1', guest.raw);
		expect(merged?.id).toBe('cart_user');
		expect(repo.save).not.toHaveBeenCalled();
		expect(repo.deleteById).not.toHaveBeenCalled();
	});

	it('rejects missing guest proof', async () => {
		const guest = service.mintGuestToken();
		repo.findById.mockResolvedValueOnce(cart({ userId: null, guestToken: guest.hash }));
		await expect(service.getCart('cart_1', { guestToken: null })).rejects.toThrow(NotFoundException);
	});

	it('allows cart.index support-read; role alone is not enough', async () => {
		repo.findById.mockResolvedValue(cart({ userId: 'cus_b' }));
		const staffNoPerm = {
			principal: {
				userId: 'adm_1',
				sessionId: 's',
				audience: 'admin' as const,
				role: 'staff' as const,
				permissions: [] as string[],
			},
			allowReadPermissions: ['cart.index'] as const,
		};
		await expect(service.getCart('cart_1', staffNoPerm)).rejects.toThrow(NotFoundException);

		const staffWithPerm = {
			...staffNoPerm,
			principal: { ...staffNoPerm.principal, permissions: ['cart.index'] },
		};
		await expect(service.getCart('cart_1', staffWithPerm)).resolves.toMatchObject({ id: 'cart_1' });
	});

	it('blocks foreign-cart order adoption without guest proof', async () => {
		repo.findById.mockResolvedValueOnce(cart({ userId: 'user_b' }));
		await expect(
			service.getCartForOrder('cart_1', {
				principal: {
					userId: 'user_a',
					sessionId: 's',
					audience: 'storefront',
					role: null,
					permissions: [],
				},
			}),
		).rejects.toThrow(NotFoundException);
	});
});
