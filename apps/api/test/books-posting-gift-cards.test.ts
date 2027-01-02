import { describe, expect, it, vi } from 'vitest';

import { BooksPostingService } from '../src/ledger/books-posting';

/** Gift cards in the books (brief "Gift cards" § In the books, 7 Dec 2026). */

function setup(options: { notSetUp?: boolean; cards?: boolean } = {}) {
	const vouchers = new Map<string, { lines: { ledgerId: string; debitPaise: number; creditPaise: number }[] }>([
		['receipt:pay_1', { lines: [{ ledgerId: 'led_adv', debitPaise: 0, creditPaise: 1_000_000 }] }],
		['giftCardSale:gc_1', { lines: [{ ledgerId: 'led_adv', debitPaise: 500_000, creditPaise: 0 }] }],
	]);
	const ledger = {
		post: vi.fn(async (request: { idempotencyKey: string }) => ({
			id: `jv_${request.idempotencyKey}`,
			number: 'JV/1',
		})),
		voucherByKey: vi.fn(async (key: string) => vouchers.get(key) ?? null),
		vouchersOfSource: vi.fn(async (_type: string, _id: string, _context: unknown): Promise<unknown[]> => []),
		ensureRoleLedger: vi.fn(async (role: string) => `led_${role}`),
		chart: vi.fn(async () => ({ ledgers: [{ id: 'led_adv', systemKey: 'customer_advances', active: true }] })),
	};
	const service = new BooksPostingService(
		ledger as never,
		{ get: async () => null } as never,
		{
			list: async () => [
				{ id: 'loc_wh', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
			],
		} as never,
		{ listForOrder: async () => [] } as never,
		{ listByOrder: async () => [{ id: 'pay_1' }] } as never,
		{ listForOrder: async () => [] } as never,
		{ booksSetUp: async () => !options.notSetUp } as never,
		undefined,
		undefined,
		undefined,
		undefined,
		(options.cards === false ? undefined : { cardsForOrder: async () => [{ id: 'gc_1' }] }) as never,
	);
	return { service, ledger, vouchers };
}

const card = { id: 'gc_1', last4: '7Q4R', amountINR: 5_000, orderNumber: 'ST-1' };

describe('gift cards in the books', () => {
	it('posts a sale from the order’s advance to Gift cards outstanding, with no GST', async () => {
		const { service, ledger } = setup();
		await service.giftCardSold(card, 'loc_bar', { id: 'led_gc' }, {} as never);
		expect(ledger.post).toHaveBeenCalledWith(
			expect.objectContaining({
				narration: 'Gift card ••••7Q4R sold on order ST-1',
				idempotencyKey: 'giftCardSale:gc_1',
				source: { type: 'giftCard', id: 'gc_1', number: '7Q4R' },
				lines: [
					{ ledger: { role: 'customer_advances' }, debitPaise: 500_000, locationId: 'loc_bar' },
					{ ledger: { id: 'led_gc' }, creditPaise: 500_000, locationId: 'loc_bar' },
				],
			}),
			{},
			null,
		);
	});

	it('undoes a sale given back to its buyer, and lapses unused lots into income, one journal a day', async () => {
		const { service, ledger } = setup();
		await service.giftCardSaleUndone(card, null, { id: 'led_gc' }, {} as never);
		expect(ledger.post).toHaveBeenLastCalledWith(
			expect.objectContaining({
				idempotencyKey: 'giftCardSale:gc_1:undone',
				lines: [
					{ ledger: { id: 'led_gc' }, debitPaise: 500_000, locationId: 'loc_wh' },
					{ ledger: { role: 'customer_advances' }, creditPaise: 500_000, locationId: 'loc_wh' },
				],
			}),
			{},
			null,
		);
		await service.giftCardsLapsed('2027-01-10', 200_000, { id: 'led_gc' }, {} as never);
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'gift_cards_lapsed',
			'Gift cards lapsed',
			'indirect_incomes',
			null,
		);
		expect(ledger.post).toHaveBeenLastCalledWith(
			expect.objectContaining({
				date: '2027-01-10',
				idempotencyKey: 'giftCardLapse:2027-01-10',
				lines: [
					{ ledger: { id: 'led_gc' }, debitPaise: 200_000, locationId: 'loc_wh' },
					{ ledger: { id: 'led_gift_cards_lapsed' }, creditPaise: 200_000, locationId: 'loc_wh' },
				],
			}),
			{},
			null,
		);
	});

	it('gives what lapses later for the same day a journal of its own, and never takes an earlier one for it', async () => {
		const { service, ledger, vouchers } = setup();
		const step = {} as never;
		const lapse = () => service.giftCardsLapsed('2027-01-10', 30_000, { id: 'led_gc' }, step);
		ledger.vouchersOfSource.mockResolvedValue([{ id: 'jv_1' }]);
		await lapse();
		expect(ledger.vouchersOfSource).toHaveBeenCalledWith('giftCardLapse', '2027-01-10', step);
		expect(ledger.post).toHaveBeenLastCalledWith(
			expect.objectContaining({
				date: '2027-01-10',
				source: { type: 'giftCardLapse', id: '2027-01-10', number: '2027-01-10' },
				idempotencyKey: 'giftCardLapse:2027-01-10:2',
			}),
			step,
			null,
		);
		// Its key known already: the emptied lots would be without a journal, so the step is refused.
		ledger.post.mockClear();
		vouchers.set('giftCardLapse:2027-01-10:2', { lines: [] });
		await expect(lapse()).rejects.toThrow('gift_card_lapse_key_taken:giftCardLapse:2027-01-10:2');
		expect(ledger.post).not.toHaveBeenCalled();
	});

	it('posts nothing before the books are set up', async () => {
		const { service, ledger } = setup({ notSetUp: true });
		expect(await service.giftCardSold(card, null, { id: 'led_gc' }, {} as never)).toBeNull();
		expect(await service.giftCardSaleUndone(card, null, { id: 'led_gc' }, {} as never)).toBeNull();
		expect(await service.giftCardsLapsed('2027-01-10', 1, { id: 'led_gc' }, {} as never)).toBeNull();
		expect(ledger.post).not.toHaveBeenCalled();
	});

	it('takes a gift card sold on the order out of what its advance still holds', async () => {
		expect(await setup().service.advanceHeldINR('ord_1')).toBe(5_000);
		expect(await setup({ cards: false }).service.advanceHeldINR('ord_1')).toBe(10_000);
	});
});
