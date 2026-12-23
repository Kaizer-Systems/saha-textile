import { describe, expect, it, vi } from 'vitest';

import { BooksPostingService } from '../src/ledger/books-posting';

/**
 * Order to Invoice brief, picture 4: money held on order A, used on a new order B. One receipt voucher on B's payment,
 * a debit and a credit on Customer advances: B counts the credit, A the debit; a void turns both round.
 */
type Line = { ledgerId: string; debitPaise: number; creditPaise: number };
const move = (paise: number): Line[] => [
	{ ledgerId: 'led_adv', debitPaise: paise, creditPaise: 0 },
	{ ledgerId: 'led_adv', debitPaise: 0, creditPaise: paise },
];

function setup(options: { voided?: boolean; orders?: boolean } = {}) {
	const vouchers = new Map<string, { lines: Line[] }>([
		// A's own UPI receipt (₹6,300) and its invoice (₹4,200): ₹2,100 held.
		['receipt:pay_a', { lines: [{ ledgerId: 'led_adv', debitPaise: 0, creditPaise: 630_000 }] }],
		['taxInvoice:inv_a', { lines: [{ ledgerId: 'led_adv', debitPaise: 420_000, creditPaise: 0 }] }],
		// B's held-money payment: the money moves inside Customer advances (a bank line is never on this voucher).
		['receipt:pay_b', { lines: [...move(210_000), { ledgerId: 'led_bank', debitPaise: 0, creditPaise: 0 }] }],
	]);
	if (options.voided) vouchers.set('receipt:pay_b:void', { lines: move(210_000).reverse() });
	const ledger = {
		voucherByKey: vi.fn(async (key: string) => vouchers.get(key) ?? null),
		chart: vi.fn(async () => ({ ledgers: [{ id: 'led_adv', systemKey: 'customer_advances', active: true }] })),
	};
	const payments: Record<string, unknown[]> = {
		ord_a: [{ id: 'pay_a', method: 'upi' }],
		ord_b: [{ id: 'pay_b', method: 'heldMoney' }],
	};
	const orders: Record<string, unknown> = {
		ord_a: { id: 'ord_a', moneyLeft: { usedOn: [{ paymentId: 'pay_b' }] } },
		ord_b: { id: 'ord_b', moneyLeft: null },
	};
	const service = new BooksPostingService(
		ledger as never,
		{ get: async () => null } as never,
		{ list: async () => [] } as never,
		{ listForOrder: async (id: string) => (id === 'ord_a' ? [{ id: 'inv_a' }] : []) } as never,
		{ listByOrder: async (id: string) => payments[id] ?? [] } as never,
		{ listForOrder: async () => [] } as never,
		{ booksSetUp: async () => true } as never,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		(options.orders === false ? null : { findById: async (id: string) => orders[id] ?? null }) as never,
	);
	return { service };
}

describe('held money used on a new order, in the books', () => {
	it('counts for the new order and no longer for the first one', async () => {
		const { service } = setup();
		expect(await service.advanceHeldINR('ord_b')).toBe(2_100);
		expect(await service.advanceHeldINR('ord_a')).toBe(0);
	});

	it('goes back to the first order when the payment is voided', async () => {
		const { service } = setup({ voided: true });
		expect(await service.advanceHeldINR('ord_b')).toBe(0);
		expect(await service.advanceHeldINR('ord_a')).toBe(2_100);
	});

	it('reads no moves without the orders, and none for an order that held nothing', async () => {
		expect(await setup({ orders: false }).service.advanceHeldINR('ord_a')).toBe(2_100);
		expect(await setup().service.advanceHeldINR('ord_c')).toBe(0);
	});
});
