import type { OrderPayment, RefundVoucher } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { refusalsInWords } from './refusals-in-words';
import { refundGateway, RefundMemory } from './selling-refund-memory';

refusalsInWords('gc_refusal_', 'rf_problem_');

/** Gift card money in refund vouchers (brief "Gift cards", 7 Dec 2026): back to the gift card balance as new lots. */

const NOW = new Date('2026-12-08T05:00:00.000Z');
const actor = { id: 'adm_1', name: null };

const pay = (over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id: 'pay_gw',
		orderId: 'ord_1',
		method: 'gateway',
		state: 'received',
		amountINR: 4_500,
		currency: 'INR',
		amount: 4_500,
		reference: 'R1',
		gateway: { id: 'ccavenue', attemptId: 'att_1', reference: '113000123', requestId: null },
		receivedOn: '2026-12-07',
		receiptNumber: 'RC/26-27/000013',
		...over,
	}) as OrderPayment;

const giftPay = pay({
	id: 'pay_gc',
	method: 'giftCard',
	amountINR: 3_000,
	amount: 3_000,
	gateway: null,
	reference: '7Q4R',
	receiptNumber: 'RC/26-27/000014',
	giftCardDraws: [
		{
			lotId: 'lot_1',
			cardId: 'gc_1',
			last4: '7Q4R',
			lotKind: 'loaded',
			amountINR: 3_000,
			expiresOn: '2027-01-10',
			refundedINR: 0,
		},
	],
});

function setup(payments: OrderPayment[]) {
	const posted: { lines: { ledger: unknown; creditPaise?: number }[] }[] = [];
	const memory = new RefundMemory(
		{
			id: 'ord_1',
			orderNumber: 'ST-2612-000001',
			shipsFromLocationId: 'loc_bar',
			buyer: { name: 'Priya Sharma', customerId: 'cus_1' },
			lines: [{ lineId: 'a', quantity: 2, lineTotalINR: 1_000 }],
		},
		[...payments],
	);
	const gateway = refundGateway({});
	const giftCards = {
		refundToCards: vi.fn(async (payment: OrderPayment, amountINR: number) => ({
			lots: [
				{
					cardId: 'gc_1',
					last4: '7Q4R',
					paidINR: 3_000,
					backINR: amountINR,
					until: '2027-03-08',
					why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
				},
			],
			payment: {
				...payment,
				giftCardDraws: [{ ...(payment.giftCardDraws?.[0] as object), refundedINR: amountINR }],
			},
		})),
	};
	let n = 0;
	const service = new RefundVouchersService(
		memory.adminOrders as never,
		{ findById: async (id: string) => (id === 'ord_1' ? memory.order : null) } as never,
		memory.paymentStore as never,
		{ listForOrder: async () => [] } as never,
		memory.voucherStore as never,
		{ list: async () => [] } as never,
		{ inr: gateway.port, paypal: null } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{ issue: async () => `RF/26-27/00000${++n}`, refundRegistration: async () => null } as never,
		{
			post: async (request: (typeof posted)[number]) => (posted.push(request), { id: `jv_${posted.length}` }),
			ensureRoleLedger: async (role: string) => `led_${role}`,
			chart: async () => ({ ledgers: [], groups: [] }),
		} as never,
		{ append: async () => undefined } as never,
		null as never,
		{ move: async (input: unknown) => input } as never,
		null as never,
		null as never,
		giftCards as never,
	);
	return { service, memory, vouchers: memory.vouchers, posted, giftCards, asked: gateway.asked };
}

describe('a gift card payment refunded by a voucher', () => {
	it('cancels and gives the gift card share back as new lots, crediting Gift cards outstanding', async () => {
		const made = setup([pay(), giftPay]);
		const made2 = await made.service.cancelAndRefund(
			'ord_1',
			{
				comment: null,
				cancel: { reason: 'customerAsked', note: null },
				revision: 1,
				refund: { how: 'gateway' },
			} as never,
			actor,
			NOW,
		);
		const gift = made2.find((v) => v.paymentId === 'pay_gc') as RefundVoucher;
		expect(gift).toMatchObject({
			how: 'gift_card',
			reference: expect.stringMatching(/^Grf[0-9a-f]+$/),
			amountINR: 3_000,
			giftCardLots: [expect.objectContaining({ until: '2027-03-08' })],
		});
		expect(made.giftCards.refundToCards).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'pay_gc', giftCardDraws: giftPay.giftCardDraws }),
			3_000,
			{
				orderId: 'ord_1',
				orderNumber: 'ST-2612-000001',
				document: { type: 'refundVoucher', id: gift.id, number: gift.number },
				by: 'adm_1',
			},
			{},
			new Date(gift.createdAt),
		);
		expect(made.posted.at(-1)?.lines.at(-1)).toMatchObject({
			ledger: { id: 'led_gift_cards_outstanding' },
			creditPaise: 300_000,
		});
		// The payment keeps what came back on its draw, and reads Refunded.
		expect(made.memory.payments.find((p) => p.id === 'pay_gc')).toMatchObject({
			state: 'refunded',
			giftCardDraws: [{ refundedINR: 3_000 }],
		});
		// The other payment goes back through the gateway, as asked.
		expect(made2.find((v) => v.paymentId === 'pay_gw')?.how).toBe('gateway');
	});

	it('gives the shop’s own refund of a gift card payment back to the gift card balance too', async () => {
		const made = setup([giftPay]);
		const voucher = await made.service.automatic(
			{
				id: 'ord_1',
				orderNumber: 'ST-2612-000001',
				shipsFromLocationId: 'loc_bar',
				buyer: { name: 'P', customerId: 'cus_1' },
			} as never,
			giftPay,
			{ reference: 'GXpaygc', outcome: 'accepted', reason: 'order_cancelled' },
			NOW,
		);
		expect(voucher).toMatchObject({ how: 'gift_card', amountINR: 3_000 });
	});
});

describe('the gift card balance as the way back, as the refund popup names it (brief "Gift cards" A3)', () => {
	const cancel = (refund: unknown) =>
		({ comment: null, cancel: { reason: 'customerAsked', note: null }, revision: 1, refund }) as never;
	const wallet = pay({ id: 'pay_w', method: 'wallet', amountINR: 1_000, amount: 1_000, gateway: null });

	it('takes `gift_card` when gift cards paid all of it, or with only the wallet’s own share beside them', async () => {
		const only = await setup([giftPay]).service.cancelAndRefund('ord_1', cancel({ how: 'gift_card' }), actor, NOW);
		expect(only.map((v) => [v.paymentId, v.how])).toEqual([['pay_gc', 'gift_card']]);
		const withWallet = await setup([giftPay, wallet]).service.cancelAndRefund(
			'ord_1',
			cancel({ how: 'gift_card' }),
			actor,
			NOW,
		);
		expect(withWallet.map((v) => [v.paymentId, v.how])).toEqual([
			['pay_gc', 'gift_card'],
			['pay_w', 'wallet'],
		]);
	});

	it('refuses a bank transfer, the gateway or the wallet for gift card money, before anything is cancelled', async () => {
		const byHand = { how: 'bank_transfer', ledgerId: 'led_bank', reference: 'E2E-GIFT-CARD' };
		for (const refund of [byHand, { how: 'gateway' }]) {
			const made = setup([giftPay]);
			await expect(made.service.cancelAndRefund('ord_1', cancel(refund), actor, NOW)).rejects.toThrow(
				'refund_gift_card_goes_back_to_card',
			);
			expect(made.vouchers).toEqual([]);
		}
		await expect(
			setup([giftPay, wallet]).service.cancelAndRefund(
				'ord_1',
				cancel({ how: 'wallet', buyerAsked: null }),
				actor,
				NOW,
			),
		).rejects.toThrow('refund_gift_card_goes_back_to_card');
	});

	it('refuses `gift_card` while rupee money still needs its own way back, on a cancel and on pieces', async () => {
		await expect(
			setup([pay(), giftPay]).service.cancelAndRefund('ord_1', cancel({ how: 'gift_card' }), actor, NOW),
		).rejects.toThrow('refund_gift_card_rest_needs_a_way');
		await expect(
			setup([pay()]).service.cancelWaitingPieces(
				'ord_1',
				{ ...(cancel({ how: 'gift_card' }) as object), pieces: [{ lineId: 'a', quantity: 1 }] } as never,
				actor,
				NOW,
			),
		).rejects.toThrow('refund_gift_card_rest_needs_a_way');
	});
});

describe('a bought gift card’s money back to its buyer (within 7 days, not added)', () => {
	it('plans the way back through the gateway first, saves the vouchers to send, then sends them', async () => {
		const wallet = pay({ id: 'pay_w', method: 'wallet', amountINR: 1_000, amount: 1_000, gateway: null });
		const made = setup([wallet, pay()]);
		const plan = await made.service.giftCardRefundPlan('ord_1', 5_000);
		expect(plan.order.id).toBe('ord_1');
		expect(plan.parts.map(([payment, inr]) => [payment.id, inr])).toEqual([
			['pay_gw', 4_500],
			['pay_w', 500],
		]);
		// What the gateway payment covers alone takes nothing from the others.
		expect((await made.service.giftCardRefundPlan('ord_1', 4_500)).parts).toHaveLength(1);
		const intents = await made.service.giftCardIntents(plan.order, 'gc_9', 5_000, actor, NOW, {} as never);
		expect(intents.map((v) => [v.paymentId, v.how, v.amountINR, v.status, v.eventKey, v.reason])).toEqual([
			['pay_gw', 'gateway', 4_500, 'to_send', 'gift_card:gc_9', 'gift_card_refunded'],
			['pay_w', 'wallet', 500, 'to_send', 'gift_card:gc_9', 'gift_card_refunded'],
		]);
		// Nothing was asked of the gateway before its voucher existed.
		expect(made.asked).toEqual([]);
		const sent = await made.service.sendGiftCardRefund(intents, actor);
		expect(sent.map((v) => [v.status, v.actions])).toEqual([
			['refunded', []],
			['refunded', []],
		]);
		expect(made.asked).toEqual([expect.objectContaining({ amountMinor: 450_000 })]);
		// The same card is never given back twice.
		await expect(made.service.giftCardIntents(plan.order, 'gc_9', 100, actor, NOW, {} as never)).rejects.toThrow(
			'refund_already_started',
		);
	});

	it('refuses money typed in by hand, and more than was paid', async () => {
		const upi = pay({ id: 'pay_upi', method: 'upi', gateway: null });
		await expect(setup([upi]).service.giftCardRefundPlan('ord_1', 1_000)).rejects.toThrow(
			'gift_card_refund_needs_gateway',
		);
		const noReference = pay({ gateway: { id: 'ccavenue', attemptId: 'a', reference: null, requestId: null } });
		await expect(setup([noReference]).service.giftCardRefundPlan('ord_1', 1_000)).rejects.toThrow(
			'gift_card_refund_needs_gateway',
		);
		await expect(setup([pay()]).service.giftCardRefundPlan('ord_1', 10_000)).rejects.toThrow(
			'gift_card_refund_more_than_paid',
		);
		await expect(setup([pay()]).service.giftCardRefundPlan('ord_missing', 1)).rejects.toThrow('order_not_found');
	});
});
