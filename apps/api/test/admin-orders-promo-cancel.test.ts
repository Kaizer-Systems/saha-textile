import { Order, OrderSettings } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';

/**
 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own date;
 * no money entry"): an order cancelled, from the status menu or by Cancel and refund, gives its promotional gift card
 * money back to its cards in the cancel's own step, saved on the order with it.
 */

const NOW = new Date('2026-12-23T10:00:00.000Z');
const address = {
	fullName: 'Priya Sharma',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const promo = {
	lotId: 'lot_promo',
	cardId: 'gc_promo',
	last4: 'CZQP',
	lotKind: 'promotional' as const,
	amountINR: 1_750,
	expiresOn: '2027-03-31',
	refundedINR: 0,
};
// An order the promotional card paid all of: ₹1,750 of goods and nothing to pay online, so the status menu cancels it.
const order = (patch: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000064',
		currency: 'INR',
		lines: [
			{
				lineId: 'l1',
				productId: 'p1',
				title: { en: 'Kanjivaram saree' },
				sku: 'SAR-1',
				quantity: 1,
				unitPriceINR: 1_750,
				unitPricePaid: 1_750,
				lineTotalINR: 1_750,
				lineTotalPaid: 1_750,
				couponINR: 1_750,
			},
		],
		subtotalINR: 1_750,
		subtotalPaid: 1_750,
		totalINR: 0,
		totalPaid: 0,
		status: 'placed',
		paymentStatus: 'paid',
		channel: 'shop',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
		addresses: { billing: address, delivery: address },
		giftCardDiscounts: [promo],
		createdAt: '2026-12-22T05:00:00.000Z',
		...patch,
	});

const harness = (start: Order, withGiftCards = true) => {
	let stored = start;
	const giftCards = {
		givePromoBack: vi.fn(async (from: Order, sharePaise: number, input: { reason: string; by: string | null }) => ({
			draws: (from.giftCardDiscounts ?? []).map((d) => ({ ...d, refundedINR: d.amountINR })),
			backs: [
				{
					drawLotId: 'lot_promo',
					cardId: 'gc_promo',
					last4: 'CZQP',
					amountINR: sharePaise / 100,
					until: '2027-03-31',
					ended: false,
					lotId: 'gcl_new',
					reason: input.reason,
					document: { type: 'order', id: 'ord_1', number: 'ST-2612-000064' },
					round: 0,
					valueINR: 0,
					on: '2026-12-23',
					at: NOW.toISOString(),
					by: input.by,
					undoneAt: null,
				},
			],
		})),
	};
	const args: unknown[] = [
		{
			findById: async () => stored,
			update: async (next: Order) => {
				stored = { ...next, revision: next.revision + 1 };
				return stored;
			},
		},
		{ listByOrder: async () => [] },
		{ listByOrder: async () => [] },
		{ listByOrder: async () => [], courierNames: async () => [] },
		{ get: async () => OrderSettings.parse({}) },
		{ findById: async () => null },
		{ balance: async () => 0, append: async () => undefined },
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ childNumber: async () => 'x', issue: async () => 'y' },
		{ check: async (input: object) => input },
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) },
		{ release: async () => undefined, sell: async () => new Map() },
	];
	// The optional ones up to the gift card service, which is last.
	while (args.length < 33) args.push(null);
	args.push(withGiftCards ? giftCards : null);
	const service = new (AdminOrdersService as unknown as new (...all: unknown[]) => AdminOrdersService)(...args);
	return { service, giftCards, stored: () => stored };
};

const actor = { id: 'adm_1', name: 'Staff' };
const cancel = {
	to: 'cancelled',
	comment: null,
	shipped: null,
	delivered: null,
	cancel: { reason: 'customerAsked', note: null },
	lineIds: [],
	revision: 0,
} as never;

describe('B10-PROMO: a cancelled order gives its promotional money back in the cancel’s own step', () => {
	it('gives back all of it still out, and keeps it on the order with the cancel', async () => {
		const h = harness(order());
		await h.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(h.giftCards.givePromoBack).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'ord_1' }),
			175_000,
			{ key: 'order:ord_1:promo:cancel', reason: 'order_cancelled', by: 'adm_1' },
			{ tx: 1 },
			NOW,
		);
		expect(h.stored()).toMatchObject({
			status: 'cancelled',
			giftCardDiscounts: [expect.objectContaining({ refundedINR: 1_750 })],
			promoBacks: [expect.objectContaining({ amountINR: 1_750, lotId: 'gcl_new' })],
		});
	});

	it('adds to what came back before, and gives nothing when nothing is out or with no gift card service', async () => {
		const earlier = (
			await (async () => {
				const h = harness(order());
				await h.service.changeStatus('ord_1', cancel, actor, NOW);
				return h.stored().promoBacks ?? [];
			})()
		)[0];
		const part = harness(order({ giftCardDiscounts: [{ ...promo, refundedINR: 700 }], promoBacks: [earlier] }));
		await part.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(part.giftCards.givePromoBack.mock.calls[0]?.[1]).toBe(105_000);
		expect(part.stored().promoBacks).toHaveLength(2);
		const none = harness(order({ giftCardDiscounts: undefined }));
		await none.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(none.giftCards.givePromoBack).not.toHaveBeenCalled();
		expect(none.stored().promoBacks).toBeUndefined();
		const noService = harness(order(), false);
		await noService.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(noService.stored()).toMatchObject({ status: 'cancelled', giftCardDiscounts: [promo] });
		expect(noService.stored().promoBacks).toBeUndefined();
	});
});
