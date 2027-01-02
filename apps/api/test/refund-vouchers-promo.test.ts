import type {
	CreditNote,
	GiftCardDraw,
	GiftCardPromoBack,
	Order,
	OrderPayment,
	RefundVoucher,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { refundGateway, RefundMemory } from './selling-refund-memory';

/**
 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own date;
 * no money entry"): Cancel and refund and Cancel pieces give an order's promotional gift card money back to its cards,
 * recorded on the order in the same step, posting nothing; and gift card or wallet money is never paid by hand or tried
 * again at a gateway (the owner's note on B10-RF3).
 */

const NOW = new Date('2026-12-23T05:00:00.000Z');
const actor = { id: 'adm_1', name: null };

const promo: GiftCardDraw = {
	lotId: 'lot_promo',
	cardId: 'gc_promo',
	last4: 'CZQP',
	lotKind: 'promotional',
	amountINR: 1_750,
	expiresOn: '2027-03-31',
	refundedINR: 0,
};

const online = (over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id: 'pay_gw',
		orderId: 'ord_1',
		method: 'gateway',
		state: 'received',
		amountINR: 3_250,
		currency: 'INR',
		amount: 3_250,
		reference: 'R1',
		gateway: { id: 'ccavenue', attemptId: 'att_1', reference: '113000123', requestId: null },
		receivedOn: '2026-12-22',
		receiptNumber: 'RC/26-27/000013',
		...over,
	}) as OrderPayment;

/** ST-2612-000064 as checkout makes it: ₹5,000 of goods, ₹1,750 of it promotional (a discount), ₹3,250 paid online. */
const order = (over: Partial<Order> = {}): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2612-000064',
		revision: 3,
		shipsFromLocationId: 'loc_bar',
		buyer: { kind: 'person', name: 'Priya Sharma', customerId: 'cus_1' },
		lines: [
			{ lineId: 'a', quantity: 2, lineTotalINR: 4_000, couponINR: 1_400 },
			{ lineId: 'b', quantity: 1, lineTotalINR: 1_000, couponINR: 350 },
		],
		giftCardDiscounts: [promo],
		...over,
	}) as Order;

function setup(
	options: {
		order?: Order;
		giftCards?: boolean;
		payments?: OrderPayment[];
		/** The lines on an issued tax invoice, with or without the service that makes their credit notes. */
		invoiced?: string[];
		creditNotes?: boolean;
		/** Credit notes the order has already. */
		notes?: CreditNote[];
	} = {},
) {
	const memory = new RefundMemory({ ...(options.order ?? order()) }, [...(options.payments ?? [online()])]);
	memory.creditNotes.push(...(options.notes ?? []));
	const giftCards = {
		refundToCards: vi.fn(),
		givePromoBack: vi.fn(
			async (
				from: Order,
				sharePaise: number,
				input: { key: string; reason: GiftCardPromoBack['reason']; by: string | null; valuePaise?: number },
			) => ({
				draws: (from.giftCardDiscounts ?? []).map((draw) => ({
					...draw,
					refundedINR: draw.refundedINR + sharePaise / 100,
				})),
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
						valueINR: (input.valuePaise ?? 0) / 100,
						on: '2026-12-23',
						at: NOW.toISOString(),
						by: input.by,
					},
				],
			}),
		),
	};
	const posted: unknown[] = [];
	let n = 0;
	const creditNotes = {
		notSent: async () => ({ id: `cns_${++n}`, version: 1 }),
		issue: async (id: string) => ({ id, number: 'CN/26-27/000004' }),
		priceAdjustment: async () => ({ id: `cna_${++n}`, number: null }),
	};
	const service = new RefundVouchersService(
		memory.adminOrders as never,
		{ findById: async (id: string) => (id === memory.order.id ? memory.order : null) } as never,
		memory.paymentStore as never,
		{
			listForOrder: async () =>
				options.invoiced
					? [{ id: 'ti_1', status: 'issued', lines: options.invoiced.map((lineId) => ({ lineId })) }]
					: [],
		} as never,
		memory.voucherStore as never,
		{ list: async () => [] } as never,
		{ inr: refundGateway({}).port, paypal: null } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{ issue: async () => `RF/26-27/00001${++n}`, refundRegistration: async () => null } as never,
		{
			post: async (request: unknown) => (posted.push(request), { id: `jv_${posted.length}` }),
			ensureRoleLedger: async () => 'led_x',
			chart: async () => ({ ledgers: [], groups: [] }),
		} as never,
		{ append: async () => undefined } as never,
		(options.creditNotes === false ? null : creditNotes) as never,
		{ move: async (input: unknown) => input } as never,
		null as never,
		null as never,
		(options.giftCards === false ? null : giftCards) as never,
	);
	return { service, giftCards, vouchers: memory.vouchers, posted, current: () => memory.order };
}

const cancelWrite = {
	comment: null,
	cancel: { reason: 'outOfStock', note: null },
	revision: 3,
	refund: { how: 'gateway' },
} as never;

describe('B10-PROMO: Cancel and refund leaves the promotional money to the order’s own cancel step', () => {
	it('makes a voucher for the money only, and gives no promotional money back itself', async () => {
		const made = setup();
		const vouchers = await made.service.cancelAndRefund('ord_1', cancelWrite, actor, NOW);
		// The money: the online ₹3,250 only; the promotional ₹1,750 was never a payment, so it has no voucher.
		expect(vouchers.map((v) => [v.how, v.amountINR])).toEqual([['gateway', 3_250]]);
		expect(made.giftCards.givePromoBack).not.toHaveBeenCalled();
		expect(made.posted).toHaveLength(1);
	});
});

describe('B10-PROMO: Cancel pieces gives back the promotional share of every piece it cancels', () => {
	const cancelOf = (...pieces: [lineId: string, quantity: number][]) =>
		({
			comment: null,
			cancel: { reason: 'outOfStock', note: null },
			revision: 3,
			refund: { how: 'gateway' },
			pieces: pieces.map(([lineId, quantity]) => ({ lineId, quantity })),
		}) as never;

	it('measures them on the lines before the cancel; pieces on a tax invoice get theirs named for their credit note', async () => {
		const made = setup({ invoiced: ['b'] });
		await made.service.cancelWaitingPieces('ord_1', cancelOf(['a', 1], ['b', 1]), actor, NOW);
		// One piece of line a cost ₹1,300 of the ₹3,250 the lines cost: 40% of the ₹1,750 out is ₹700.
		expect(made.giftCards.givePromoBack).toHaveBeenNthCalledWith(
			1,
			// The order as it was before the pieces went.
			expect.objectContaining({ revision: 3, lines: order().lines }),
			70_000,
			{ key: 'order:ord_1:promo:pieces~3', reason: 'pieces_cancelled', valuePaise: 130_000, by: 'adm_1' },
			{},
			NOW,
		);
		// The piece of line b cost ₹650: 20% of it is ₹350, out of the ₹1,050 then left.
		expect(made.giftCards.givePromoBack).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ lines: order().lines, giftCardDiscounts: [{ ...promo, refundedINR: 700 }] }),
			35_000,
			{
				key: 'creditNote:cns_1:promo~0',
				reason: 'pieces_cancelled',
				document: { type: 'creditNote', id: 'cns_1', number: 'CN/26-27/000004' },
				valuePaise: 65_000,
				by: 'adm_1',
			},
			{},
			NOW,
		);
		expect(made.current().promoBacks?.map(({ amountINR, valueINR }) => [amountINR, valueINR])).toEqual([
			[700, 1_300],
			[350, 650],
		]);
		expect(made.current().giftCardDiscounts).toEqual([{ ...promo, refundedINR: 1_050 }]);
	});

	it('names it for the draft note of a piece an older tax invoice billed while it was still kept for the order', async () => {
		const [a, b] = order().lines;
		const made = setup({ order: order({ lines: [a, { ...b, held: true }] as never }), invoiced: ['b'] });
		await made.service.cancelWaitingPieces('ord_1', cancelOf(['b', 1]), actor, NOW);
		expect(made.giftCards.givePromoBack).toHaveBeenCalledTimes(1);
		expect(made.giftCards.givePromoBack.mock.calls[0]?.slice(1, 3)).toEqual([
			35_000,
			expect.objectContaining({
				key: 'creditNote:cna_1:promo~0',
				document: { type: 'creditNote', id: 'cna_1', number: null },
			}),
		]);
	});

	it('of two equal pieces gives ₹875 with each, whichever cancel takes it', async () => {
		const line = { lineId: 'a', quantity: 2, lineTotalINR: 5_000, couponINR: 1_750 };
		for (const invoiced of [undefined, ['a']]) {
			const made = setup({ order: order({ lines: [line] as never }), invoiced });
			await made.service.cancelWaitingPieces('ord_1', cancelOf(['a', 1]), actor, NOW);
			expect(made.current().promoBacks?.map((back) => back.amountINR)).toEqual([875]);
			// The next press is made on the order as the first one left it.
			const { revision } = made.current();
			const again = { ...(cancelOf(['a', 1]) as object), revision } as never;
			await made.service.cancelWaitingPieces('ord_1', again, actor, NOW);
			expect(made.current().promoBacks?.map((back) => back.amountINR)).toEqual([875, 875]);
			expect(made.current().giftCardDiscounts).toEqual([{ ...promo, refundedINR: 1_750 }]);
		}
	});

	it('the last two of three pieces take all that is left, also when one came back on a credit note before', async () => {
		const line = { lineId: 'a', quantity: 3, lineTotalINR: 5_000, couponINR: 100, promoINR: 100 };
		const returned = {
			id: 'cn_1',
			status: 'issued',
			kind: 'goods_returned',
			reason: 'Wrong colour',
			returnId: 'ret_1',
			shipmentId: null,
			totalINR: 1_633,
			refund: { status: 'paid' },
			lines: [{ lineId: 'a', quantity: 1 }],
		} as never;
		const made = setup({
			order: order({
				lines: [line] as never,
				// The returned piece had ₹33.33 of the ₹100; the other two have ₹66.67.
				giftCardDiscounts: [{ ...promo, amountINR: 100, refundedINR: 33.33 }],
			}),
			notes: [returned],
		});
		await made.service.cancelWaitingPieces('ord_1', cancelOf(['a', 2]), actor, NOW);
		expect(made.giftCards.givePromoBack.mock.calls.map(([, sharePaise]) => sharePaise)).toEqual([6_667]);
		expect(made.current().giftCardDiscounts?.[0]?.refundedINR).toBe(100);
	});

	it('adds to what came back before, and gives nothing for pieces with no share or without the gift card service', async () => {
		const earlier = {
			drawLotId: 'lot_promo',
			cardId: 'gc_promo',
			last4: 'CZQP',
			amountINR: 350,
			until: '2027-03-31',
			ended: false,
			lotId: 'gcl_old',
			reason: 'pieces_cancelled' as const,
			document: null,
			round: 0,
			valueINR: 0,
			on: '2026-12-22',
			at: '2026-12-22T05:00:00.000Z',
			by: 'adm_1',
			undoneAt: null,
		};
		const again = setup({ order: order({ promoBacks: [earlier] }) });
		await again.service.cancelWaitingPieces('ord_1', cancelOf(['a', 1]), actor, NOW);
		expect(again.current().promoBacks?.map((back) => back.lotId)).toEqual(['gcl_old', 'gcl_new']);
		// With nothing that makes its credit note, a piece on a tax invoice still gets its share, for the order.
		const noNotes = setup({ invoiced: ['b'], creditNotes: false });
		await noNotes.service.cancelWaitingPieces('ord_1', cancelOf(['b', 1]), actor, NOW);
		expect(noNotes.giftCards.givePromoBack.mock.calls[0]?.slice(1, 3)).toEqual([
			35_000,
			expect.objectContaining({ key: 'order:ord_1:promo:pieces~3' }),
		]);
		const free = { lineId: 'c', quantity: 1, lineTotalINR: 0, couponINR: 0 };
		const nothing = setup({ order: order({ lines: [...order().lines, free] as never }) });
		await nothing.service.cancelWaitingPieces('ord_1', cancelOf(['c', 1]), actor, NOW);
		expect(nothing.giftCards.givePromoBack).not.toHaveBeenCalled();
		const noService = setup({ giftCards: false });
		await noService.service.cancelWaitingPieces('ord_1', cancelOf(['a', 1]), actor, NOW);
		expect(noService.current().promoBacks).toBeUndefined();
		expect(noService.current().giftCardDiscounts).toEqual([promo]);
	});
});

describe('B10-PROMO: money held for pieces left out goes back with their promotional share', () => {
	const held = { amountINR: 1_300, since: '2026-12-22T05:00:00.000Z', choice: 'hold', settledAt: null };
	const leftOut = { quantity: 1, reason: 'damaged', noteNumber: 'SO/26-27/000004', at: NOW.toISOString(), by: null };
	const give = { revision: 3, refund: { how: 'gateway' } } as never;

	it('gives back the left-out piece’s share as on a cancel, keeping its value with it', async () => {
		const made = setup({
			order: order({
				moneyLeft: held as never,
				lines: [
					{ lineId: 'a', quantity: 2, lineTotalINR: 4_000, couponINR: 1_400, leftOut: [leftOut] },
					{ lineId: 'b', quantity: 1, lineTotalINR: 1_000, couponINR: 350 },
				] as never,
			}),
		});
		const vouchers = await made.service.giveBackLeft('ord_1', give, actor, NOW);
		expect(vouchers.map((v) => [v.how, v.amountINR, v.reason])).toEqual([['gateway', 1_300, 'pieces_left_out']]);
		// One piece of line a cost ₹1,300 of the ₹3,250 the lines cost: 40% of the ₹1,750 out is ₹700.
		expect(made.giftCards.givePromoBack).toHaveBeenCalledWith(
			expect.objectContaining({ revision: 3 }),
			70_000,
			{ key: 'order:ord_1:promo:left', reason: 'pieces_left_out', valuePaise: 130_000, by: 'adm_1' },
			{},
			NOW,
		);
		expect(made.current().promoBacks).toEqual([expect.objectContaining({ reason: 'pieces_left_out' })]);
		// No money entry for it: the only posting is the money's refund.
		expect(made.posted).toHaveLength(1);
	});

	it('gives nothing back when no piece was left out', async () => {
		const made = setup({ order: order({ moneyLeft: held as never }) });
		await expect(made.service.giveBackLeft('ord_1', give, actor, NOW)).rejects.toThrow('money_left_none');
		expect(made.vouchers).toEqual([]);
		expect(made.giftCards.givePromoBack).not.toHaveBeenCalled();
	});

	it('gives the money only when the promotional share went back as the stock-out note was decided (OS-18)', async () => {
		const back = { reason: 'pieces_left_out', undoneAt: null, amountINR: 700, lotId: 'gcl_note' };
		const leftA = { lineId: 'a', quantity: 2, lineTotalINR: 4_000, couponINR: 1_400, leftOut: [leftOut] };
		for (const [undoneAt, times] of [
			[null, 0],
			// That give-back was taken back since: it is given here, once.
			[NOW.toISOString(), 1],
		] as const) {
			const made = setup({
				order: order({
					moneyLeft: held as never,
					lines: [leftA, { lineId: 'b', quantity: 1, lineTotalINR: 1_000, couponINR: 350 }] as never,
					promoBacks: [{ ...back, undoneAt }] as never,
				}),
			});
			const vouchers = await made.service.giveBackLeft('ord_1', give, actor, NOW);
			expect(vouchers.map((v) => v.amountINR)).toEqual([1_300]);
			expect(made.giftCards.givePromoBack).toHaveBeenCalledTimes(times);
		}
	});
});

describe('gift card and wallet money never go by hand or through a gateway again (B10-RF3 note)', () => {
	it('refuses Pay by bank transfer and Try again for a gift card or wallet voucher, whatever its status', async () => {
		const made = setup();
		const base = {
			orderId: 'ord_1',
			orderNumber: 'ST-2612-000064',
			paymentId: 'pay_gw',
			receiptNumber: 'RC/26-27/000014',
			receiptDate: '2026-12-22',
			payee: 'Priya Sharma',
			amountINR: 1_750,
			markupINR: 0,
			currency: 'INR',
			amount: 1_750,
			reference: 'GRFpaygc',
			reason: 'order_cancelled',
			refusal: null,
			ledgerId: null,
			chargeINR: 0,
			buyerAsked: null,
			locationId: 'loc_bar',
			voucherId: null,
			createdAt: NOW.toISOString(),
			createdBy: null,
			updatedAt: NOW.toISOString(),
			date: '2026-12-23',
		};
		made.vouchers.push(
			{ ...base, id: 'rf_gc', number: 'RF/26-27/000017', how: 'gift_card', status: 'failed' } as RefundVoucher,
			{
				...base,
				id: 'rf_w',
				number: 'RF/26-27/000018',
				how: 'wallet',
				status: 'waiting_for_gateway',
			} as RefundVoucher,
		);
		const byHand = { ledgerId: 'led_hdfc', reference: 'UTR123456' };
		for (const id of ['rf_gc', 'rf_w']) {
			await expect(made.service.byHand(id, byHand, 'adm_1', NOW)).rejects.toThrow('refund_voucher_to_balance');
			await expect(made.service.retry(id, 'adm_1', NOW)).rejects.toThrow('refund_voucher_to_balance');
		}
		expect(made.vouchers.map((v) => v.status)).toEqual(['failed', 'waiting_for_gateway']);
	});
});
