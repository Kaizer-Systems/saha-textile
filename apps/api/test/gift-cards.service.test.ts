import { Logger } from '@nestjs/common';
import type { GiftCard, GiftCardLot, GiftCardPromoBack, Order, OrderPayment } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { refusedDay } from './date-rules-memory';
import { giftCardHarness, giftOrder, orderCard } from './gift-card-store';
import { wholeRound } from './waiting-messages-copy';

/** Gift cards (brief "Gift cards", approved 7 Dec 2026): issuing, adding, checkout, refunds, lapses, reminders. */

const NOW = new Date('2026-12-07T05:00:00.000Z');
const LATER = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const tx = { session: 'tx' } as never;
/** A coded refusal, as the shop and the admin read it. */
const refusal = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });

/** Issues the order's cards and returns the first, with its code read back from the sealed copy. */
async function issued(made: ReturnType<typeof giftCardHarness>, orderId = 'ord_1') {
	const cards = await made.service.issueForOrder(orderId, NOW);
	const card = cards[0] as GiftCard;
	const code = made.codes.unseal((await made.store.sealedCode(card.id)) as string) as string;
	return { cards, card, code };
}

const lot = (over: Partial<GiftCardLot>): GiftCardLot => ({
	id: 'lot_x',
	cardId: 'gc_x',
	customerId: 'cus_1',
	kind: 'loaded',
	amountINR: 1_000,
	leftINR: 1_000,
	expiresOn: '2027-12-07',
	addedOn: '2026-12-07',
	why: { rule: 'validity', months: 12 },
	source: { orderId: null, orderNumber: null, document: null },
	lapsedOn: null,
	reminded: [],
	createdAt: NOW.toISOString(),
	...over,
});

describe('issuing the cards a paid order bought', () => {
	it('makes nothing for a missing, unpaid or already issued order', async () => {
		const made = giftCardHarness({
			orders: [
				giftOrder({ id: 'ord_wait', status: 'awaiting_payment' }),
				giftOrder({ id: 'ord_done', giftCards: [orderCard({ cardId: 'gc_1' })] }),
				giftOrder({ id: 'ord_none', giftCards: undefined }),
			],
		});
		expect(await made.service.issueForOrder('missing', NOW)).toEqual([]);
		expect(await made.service.issueForOrder('ord_wait', NOW)).toEqual([]);
		expect(await made.service.issueForOrder('ord_done', NOW)).toEqual([]);
		expect(await made.service.issueForOrder('ord_none', NOW)).toEqual([]);
	});

	it('issues each card once, books the sale, sends it now, and delivers an order of gift cards alone', async () => {
		const made = giftCardHarness();
		const { card, code } = await issued(made);
		expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{16}$/);
		expect(card).toMatchObject({
			kind: 'sold',
			last4: code.slice(-4),
			expiresOn: '2027-12-07',
			status: 'not_added',
		});
		// Products › Gift card's Sold column counts it under its occasion.
		expect(await made.service.soldByOccasion()).toEqual({ [card.occasionId as string]: 1 });
		expect(made.books.giftCardSold).toHaveBeenCalledWith(
			expect.objectContaining({ amountINR: 5_000, orderNumber: 'ST-2612-000001' }),
			null,
			{ id: 'led_gc' },
			tx,
		);
		expect(made.store.entries[0]).toMatchObject({
			kind: 'sold',
			amountINR: 5_000,
			voucherNumber: 'JV/26-27/000001',
		});
		const order = made.orders.get('ord_1') as Order;
		expect(order.status).toBe('delivered');
		expect(order.giftCards?.[0]).toMatchObject({ cardId: card.id, issuedAt: NOW.toISOString() });
		expect(made.notices.sendCard).toHaveBeenCalledWith(
			expect.objectContaining({ id: card.id }),
			expect.objectContaining({ code, email: 'riya@example.com', mobile: '+919000000001', self: false }),
		);
		// The order's mobile is copied onto the card as issued, and its SMS goes there (owner, 23 Dec 2026, question h).
		expect(card.recipientMobile).toBe('+919000000001');
		expect((await made.store.getCard(card.id))?.sentAt).toBe(NOW.toISOString());
		// Again: nothing new.
		expect(await made.service.issueForOrder('ord_1', NOW)).toEqual([]);
	});

	it('delivers an order of gift cards alone only when its last card has gone (NA-21)', async () => {
		const later = orderCard({ lineId: 'b', sendAt: LATER(600).toISOString() });
		const made = giftCardHarness({ orders: [giftOrder({ giftCards: [orderCard({ lineId: 'a' }), later] })] });
		const status = () => made.orders.get('ord_1')?.status;
		const [, second] = (await made.service.issueForOrder('ord_1', NOW)) as [GiftCard, GiftCard];
		expect(status()).toBe('placed');
		await made.service.sweep(LATER(60));
		expect(status()).toBe('placed');
		// Its day comes, but its email doesn't go: the order still waits.
		made.notices.sendCard.mockResolvedValueOnce(false);
		await made.service.sweep(LATER(600));
		expect(status()).toBe('placed');
		expect(await made.service.sendScheduled(second.id, LATER(605))).toBe(true);
		const order = made.orders.get('ord_1') as Order;
		expect(order).toMatchObject({ status: 'delivered', closedAt: LATER(605).toISOString() });
		expect(order.statusTimeline.at(-1)).toEqual({ status: 'delivered', at: LATER(605).toISOString() });
		expect(order.history.at(-1)).toMatchObject({ from: 'placed', to: 'delivered', byName: 'Gift cards' });
	});

	it('delivers at once an order of cards its buyer gives, sent or not; the round closes one left open', async () => {
		const byHand = giftCardHarness({
			orders: [giftOrder({ giftCards: [orderCard({ delivery: 'self', recipientEmail: null })] })],
		});
		byHand.notices.sendCard.mockResolvedValueOnce(false);
		await byHand.service.issueForOrder('ord_1', NOW);
		expect(byHand.orders.get('ord_1')?.status).toBe('delivered');
		// The server stopped between the card going and the order closing.
		const made = giftCardHarness();
		await issued(made);
		made.orders.set('ord_1', { ...(made.orders.get('ord_1') as Order), status: 'placed' });
		await made.service.sweep(LATER(5));
		expect(made.orders.get('ord_1')?.status).toBe('delivered');
	});

	it('ends an order when the buyer’s money goes back: cancelled if no card stands, delivered if one went', async () => {
		const day = LATER(60 * 24 * 90).toISOString();
		const alone = giftCardHarness({ orders: [giftOrder({ giftCards: [orderCard({ sendAt: day })] })] });
		const { card } = await issued(alone);
		// 60 days after it was bought and still not gone: the money may go back.
		await alone.service.undoSale(card.id, { id: null, name: null }, tx, LATER(60 * 24 * 60));
		expect(alone.orders.get('ord_1')).toMatchObject({ status: 'cancelled', giftCards: [{ cardId: card.id }] });
		const pair = giftCardHarness({
			orders: [giftOrder({ giftCards: [orderCard({ lineId: 'a' }), orderCard({ lineId: 'b', sendAt: day })] })],
		});
		const [, waiting] = (await pair.service.issueForOrder('ord_1', NOW)) as [GiftCard, GiftCard];
		await pair.service.undoSale(waiting.id, { id: null, name: null }, tx, LATER(60));
		expect(pair.orders.get('ord_1')?.status).toBe('delivered');
		// The order's own cancel sets its status itself.
		const cancelled = giftCardHarness({ orders: [giftOrder({ giftCards: [orderCard({ sendAt: day })] })] });
		const { card: third } = await issued(cancelled);
		await cancelled.service.undoSale(third.id, { id: null, name: null }, tx, LATER(60), 'order_cancelled');
		expect(cancelled.orders.get('ord_1')?.status).toBe('placed');
	});

	it('keeps a card someone has added when its order is cancelled', async () => {
		const { made, card } = await holding();
		await expect(
			made.service.undoSale(card.id, { id: 'adm_1', name: null }, tx, NOW, 'order_cancelled'),
		).rejects.toMatchObject(refusal('gift_card_kept_on_cancel'));
		expect((await made.store.getCard(card.id))?.refundedAt).toBeNull();
		expect(made.books.giftCardSaleUndone).not.toHaveBeenCalled();
	});

	it('tries again next round when an order could not be closed, and closes nothing for an order gone meanwhile', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const made = giftCardHarness();
		await issued(made);
		made.orders.set('ord_1', { ...(made.orders.get('ord_1') as Order), status: 'placed' });
		made.orderRepo.update.mockClear();
		made.orderRepo.findById.mockResolvedValueOnce(null);
		await made.service.sweep(LATER(5));
		expect(made.orderRepo.update).not.toHaveBeenCalled();
		made.orderRepo.update.mockRejectedValueOnce(new Error('order_changed'));
		await made.service.sweep(LATER(10));
		expect(made.orders.get('ord_1')?.status).toBe('placed');
		expect(warn).toHaveBeenCalledWith('Order ord_1 not closed after its gift cards went: Error: order_changed');
		await made.service.sweep(LATER(15));
		expect(made.orders.get('ord_1')?.status).toBe('delivered');
		warn.mockRestore();
	});

	it('looks through every placed order of gift cards, however many wait before the one to close', async () => {
		const made = giftCardHarness();
		await issued(made);
		const done = made.orders.get('ord_1') as Order;
		made.orders.clear();
		// 200 paid orders whose cards are not made yet (a round makes some of them), all before the one whose card went.
		made.orderRepo.listGiftCardsToIssue?.mockResolvedValue([]);
		for (let n = 0; n < 200; n += 1) {
			const id = `ord_0${String(n).padStart(3, '0')}`;
			made.orders.set(id, giftOrder({ id }));
		}
		made.orders.set('ord_1', { ...done, status: 'placed' });
		await made.service.sweep(LATER(5));
		expect(made.orderRepo.listGiftCardOrdersPlaced?.mock.calls).toEqual([
			[200, null],
			[200, 'ord_0199'],
		]);
		expect(made.orders.get('ord_1')?.status).toBe('delivered');
		expect(made.orders.get('ord_0000')?.status).toBe('placed');
	});

	it('reuses a card already made for a line, keeps an order with goods as it was, and books with no voucher', async () => {
		const made = giftCardHarness({
			orders: [
				giftOrder({ lines: [{} as never], shipsFromLocationId: 'loc_bar', buyer: undefined, userId: null }),
			],
		});
		made.books.giftCardSold.mockResolvedValueOnce(null as never);
		const first = await made.service.issueForOrder('ord_1', NOW);
		expect(made.store.entries[0]).toMatchObject({ document: null, voucherNumber: null, party: '' });
		expect(made.orders.get('ord_1')?.status).toBe('placed');
		// The order lost its mark (a save that failed after the card was made): the same card is used again.
		made.orders.set('ord_1', { ...(made.orders.get('ord_1') as Order), giftCards: [orderCard()] });
		const again = await made.service.issueForOrder('ord_1', NOW);
		expect(again[0]?.id).toBe(first[0]?.id);
		expect(made.store.cards.size).toBe(1);
	});

	it('issues only the lines still waiting, keeping a line already issued as it is', async () => {
		const made = giftCardHarness({
			orders: [
				giftOrder({
					giftCards: [orderCard({ lineId: 'done', cardId: 'gc_old' }), orderCard({ lineId: 'new' })],
				}),
			],
		});
		const cards = await made.service.issueForOrder('ord_1', NOW);
		expect(cards.map((c) => c.lineId)).toEqual(['new']);
		expect(made.orders.get('ord_1')?.giftCards?.map((l) => l.cardId)).toEqual(['gc_old', cards[0]?.id]);
	});

	it('sends a sold card whose buyer is no longer named, and names nobody on the sale', async () => {
		const made = giftCardHarness({
			orders: [giftOrder({ giftCards: [orderCard({ sendAt: LATER(60).toISOString() })] })],
		});
		const { card } = await issued(made);
		await made.store.saveCard({ ...card, boughtBy: null, fromName: '' });
		expect(await made.service.sendScheduled(card.id, LATER(61))).toBe(true);
		await made.service.add(
			'cus_1',
			{ code: made.codes.unseal((await made.store.sealedCode(card.id)) as string) as string },
			NOW,
		);
		expect(made.store.entries.at(-1)).toMatchObject({ kind: 'added', party: null });
	});

	it('marks the order again after someone saved it meanwhile, and gives up after three tries', async () => {
		const made = giftCardHarness();
		made.orderRepo.update.mockRejectedValueOnce(new Error('order_changed'));
		await made.service.issueForOrder('ord_1', NOW);
		expect(made.orderRepo.update).toHaveBeenCalledTimes(3);
		const stuck = giftCardHarness();
		stuck.orderRepo.update.mockRejectedValue(new Error('order_changed'));
		await expect(stuck.service.issueForOrder('ord_1', NOW)).rejects.toThrow('order_changed');
	});

	it('sends a card once at its own moment when that was moved and its job still holds the old one', async () => {
		const [was, moved] = [120, 240];
		const sale = { orders: [giftOrder({ giftCards: [orderCard({ sendAt: LATER(was).toISOString() })] })] };
		const moveTo = async (made: ReturnType<typeof giftCardHarness>, minutes: number) => {
			const { card } = await issued(made);
			await made.store.saveCard({ ...card, sendAt: LATER(minutes).toISOString() });
			return card.id;
		};
		// Later: the old job comes too early and sends nothing, the round sends it on its new moment.
		const later = giftCardHarness(sale);
		const first = await moveTo(later, moved);
		expect(await later.service.sendScheduled(first, LATER(was))).toBe(false);
		await later.service.sweep(LATER(moved - 1));
		expect(later.notices.sendCard).not.toHaveBeenCalled();
		await later.service.sweep(LATER(moved));
		expect(later.notices.sendCard).toHaveBeenCalledOnce();
		// Earlier: the round sends it on its new moment, and the old job finds it gone.
		const earlier = giftCardHarness(sale);
		const second = await moveTo(earlier, 60);
		await earlier.service.sweep(LATER(60));
		expect(earlier.notices.sendCard).toHaveBeenCalledOnce();
		expect(await earlier.service.sendScheduled(second, LATER(was))).toBe(false);
		expect(earlier.notices.sendCard).toHaveBeenCalledOnce();
	});

	it('waits for a chosen moment with a delayed job; a printable card goes to the buyer at once', async () => {
		const sendAt = LATER(120).toISOString();
		const made = giftCardHarness({
			orders: [
				giftOrder({
					giftCards: [
						orderCard({ lineId: 'later', sendAt }),
						orderCard({ lineId: 'self', delivery: 'self', recipientEmail: null, recipientMobile: null }),
					],
				}),
			],
		});
		const cards = await made.service.issueForOrder('ord_1', NOW);
		const later = cards.find((c) => c.lineId === 'later') as GiftCard;
		expect(later.status).toBe('scheduled');
		expect(made.queue.schedule).toHaveBeenCalledWith(later.id, new Date(sendAt));
		expect(made.notices.sendCard).toHaveBeenCalledWith(
			expect.objectContaining({ delivery: 'self' }),
			expect.objectContaining({ email: 'ananya@example.com', mobile: null, self: true }),
		);
		// The job comes too early, then on time, then a second time: one send.
		expect(await made.service.sendScheduled(later.id, NOW)).toBe(false);
		expect(await made.service.sendScheduled(later.id, LATER(121))).toBe(true);
		expect(await made.service.sendScheduled(later.id, LATER(122))).toBe(false);
		expect(await made.service.sendScheduled('missing', NOW)).toBe(false);
		// A buyer with no email address: nowhere to send the printable card.
		const noEmail = giftCardHarness({
			orders: [
				giftOrder({
					buyer: {
						kind: 'person',
						customerId: 'cus_2',
						businessId: null,
						name: 'Meera',
						email: null,
						mobile: null,
					} as never,
					giftCards: [orderCard({ delivery: 'self', recipientEmail: null, recipientMobile: null })],
				}),
			],
		});
		await noEmail.service.issueForOrder('ord_1', NOW);
		expect(noEmail.notices.sendCard).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ email: null }),
		);
		// A scheduled card with no queue, or one that doesn't answer: the order is complete, and the round sends the card
		// when its moment comes.
		const orders = [giftOrder({ giftCards: [orderCard({ sendAt })] })];
		const away = giftCardHarness({ orders });
		away.queue.schedule.mockRejectedValueOnce(new Error('Redis did not answer within 2000 ms'));
		for (const without of [giftCardHarness({ queue: false, orders }), away]) {
			await without.service.issueForOrder('ord_1', NOW);
			expect(without.notices.sendCard).not.toHaveBeenCalled();
			expect((await without.service.sweep(LATER(121))).sent).toBe(1);
		}
	});

	it('sends no card at its moment that was blocked or refunded since: its job finds it stopped', async () => {
		const sendAt = LATER(120).toISOString();
		const made = giftCardHarness({
			orders: [
				giftOrder({
					giftCards: [orderCard({ lineId: 'a', sendAt }), orderCard({ lineId: 'b', sendAt })],
				}),
			],
		});
		const [blocked, refunded] = (await made.service.issueForOrder('ord_1', NOW)) as [GiftCard, GiftCard];
		await made.service.block(blocked.id, 'Lost phone', { id: 'adm_1', name: null }, NOW);
		await made.service.undoSale(refunded.id, { id: 'adm_1', name: null }, tx, LATER(60));
		for (const { id } of [blocked, refunded]) expect(await made.service.sendScheduled(id, LATER(121))).toBe(false);
		expect(made.notices.sendCard).not.toHaveBeenCalled();
	});

	it('leaves a card unsent when nothing can send it, or its code cannot be opened', async () => {
		const quiet = giftCardHarness({ notices: false });
		const { card } = await issued(quiet);
		expect(card.sentAt).toBeNull();
		expect(await quiet.service.sendScheduled(card.id, NOW)).toBe(false);
		const broken = giftCardHarness();
		broken.notices.sendCard.mockResolvedValueOnce(false);
		const { card: unsent } = await issued(broken);
		expect((await broken.store.getCard(unsent.id))?.sentAt).toBeNull();
		(broken.store.cards.get(unsent.id) as { secret: { codeSealed: string } }).secret.codeSealed = 'v1.bad';
		expect(await broken.service.sendScheduled(unsent.id, NOW)).toBe(false);
		(broken.store.cards.get(unsent.id) as { secret: { codeSealed: string | null } }).secret.codeSealed = null;
		expect(await broken.service.sendScheduled(unsent.id, NOW)).toBe(false);
	});

	it('sends a card that names no order, and then has no order to deliver', async () => {
		const made = giftCardHarness();
		made.notices.sendCard.mockResolvedValueOnce(false);
		const { card } = await issued(made);
		const row = made.store.cards.get(card.id) as { card: GiftCard };
		row.card = { ...row.card, orderId: null };
		const before = structuredClone(made.orders.get('ord_1'));
		expect(await made.service.sendScheduled(card.id, LATER(1))).toBe(true);
		expect((await made.store.getCard(card.id))?.sentAt).toBe(LATER(1).toISOString());
		expect(made.orders.get('ord_1')).toEqual(before);
	});
});

describe('adding a card by its code or its link', () => {
	it('adds once, to one account, with its balance and date', async () => {
		const made = giftCardHarness();
		const { card, code } = await issued(made);
		const added = await made.service.add('cus_1', { code: code.toLowerCase().replace(/(.{4})/g, '$1-') }, NOW);
		expect(added).toEqual({
			cardId: card.id,
			last4: card.last4,
			amountINR: 5_000,
			expiresOn: '2027-12-07',
			balanceINR: 5_000,
		});
		expect((await made.store.getCard(card.id))?.status).toBe('active');
		expect(made.store.entries.at(-1)).toMatchObject({ kind: 'added', party: 'Ananya', customerId: 'cus_1' });
		await expect(made.service.add('cus_1', { code }, NOW)).rejects.toMatchObject(
			refusal('gift_card_already_added'),
		);
		await expect(made.service.add('cus_2', { code }, NOW)).rejects.toMatchObject(refusal('gift_card_code_wrong'));
		expect(made.store.wrong).toHaveLength(1);
	});

	it('adds by the card’s own link, and names the buyer when the card has no from', async () => {
		const made = giftCardHarness({ orders: [giftOrder({ giftCards: [orderCard({ fromName: '' })] })] });
		const { card } = await issued(made);
		await made.service.add('cus_unknown', { link: made.codes.link(card.id) }, NOW);
		expect(made.store.entries.at(-1)).toMatchObject({ party: 'Ananya Das' });
		expect((await made.store.getCard(card.id))?.heldBy).toEqual({ customerId: 'cus_unknown', name: '' });
		await expect(made.service.add('cus_1', { link: `${card.id}.forged` }, NOW)).rejects.toMatchObject(
			refusal('gift_card_code_wrong'),
		);
		await expect(made.service.add('cus_1', {}, NOW)).rejects.toMatchObject(refusal('gift_card_code_wrong'));
		await expect(made.service.add('cus_1', { code: 'K9TM-4WQ2-HX7B-3PRS' }, NOW)).rejects.toMatchObject(
			refusal('gift_card_code_wrong'),
		);
	});

	it('refuses a card given back to its buyer, stopped, or past its date', async () => {
		const made = giftCardHarness({
			orders: [
				giftOrder({
					giftCards: [orderCard({ lineId: 'a' }), orderCard({ lineId: 'b' }), orderCard({ lineId: 'c' })],
				}),
			],
		});
		const cards = await made.service.issueForOrder('ord_1', NOW);
		const codeOf = async (card: GiftCard) =>
			made.codes.unseal((await made.store.sealedCode(card.id)) as string) as string;
		const [refunded, blocked, old] = cards as [GiftCard, GiftCard, GiftCard];
		await made.store.saveCard({ ...refunded, refundedAt: NOW.toISOString() });
		await made.store.saveCard({ ...blocked, blocked: { at: 'x', by: null, reason: 'lost' } });
		for (const row of await made.store.lotsOfCard(old.id))
			made.store.lots.set(row.id, { ...row, expiresOn: '2026-12-01' });
		await expect(made.service.add('cus_1', { code: await codeOf(refunded) }, NOW)).rejects.toMatchObject(
			refusal('gift_card_code_wrong'),
		);
		await expect(made.service.add('cus_1', { code: await codeOf(blocked) }, NOW)).rejects.toMatchObject(
			refusal('gift_card_blocked'),
		);
		await expect(made.service.add('cus_1', { code: await codeOf(old) }, NOW)).rejects.toMatchObject(
			refusal('gift_card_expired'),
		);
	});

	it('adds a promotional code handed out, as promotional money with nobody named', async () => {
		const made = giftCardHarness();
		const promo = await made.service.issuePromotional(
			{ amountINR: 300, reason: 'Stall prize', customerId: null, recipientName: '', expiresOn: '2027-01-31' },
			{ id: null, name: 'Desk' },
			NOW,
		);
		const added = await made.service.add('cus_1', { code: promo.code }, NOW);
		expect(added).toMatchObject({ amountINR: 300, expiresOn: '2027-01-31' });
		expect(made.store.entries.at(-1)).toMatchObject({ kind: 'added', promotional: true, party: null });
	});

	it('pauses adding for 15 minutes after 5 wrong codes in an hour', async () => {
		const made = giftCardHarness();
		for (let i = 0; i < 5; i += 1)
			await expect(made.service.add('cus_1', { code: 'nope' }, LATER(i))).rejects.toMatchObject(
				refusal('gift_card_code_wrong'),
			);
		await expect(made.service.add('cus_1', { code: 'nope' }, LATER(6))).rejects.toMatchObject({
			status: 429,
			response: { issues: [expect.objectContaining({ code: 'gift_card_adding_paused' })] },
		});
	});

	it('opens a card by its link for the add page, never with its code', async () => {
		const made = giftCardHarness();
		const { card } = await issued(made);
		const link = made.codes.link(card.id);
		expect(await made.service.linkView(link, 'bn', NOW)).toEqual({
			amountINR: 5_000,
			recipientName: 'Riya',
			fromName: 'Ananya',
			message: 'Shubho Bijoya!',
			designName: 'দুর্গাপূজা',
			textTone: 'light',
			// Gift card face (11 Dec 2026): the side the words sit on, as the design says.
			wordsSide: 'left',
			sizes: [{ width: 512, format: 'webp', url: 'https://cdn/1.webp', key: 'k1' }],
			expiresOn: '2027-12-07',
			added: false,
			usable: true,
		});
		expect((await made.service.linkView(link, 'hi', NOW)).designName).toBe('Durga Puja');
		await expect(made.service.linkView('', 'en', NOW)).rejects.toMatchObject(refusal('gift_card_not_found'));
		await made.store.saveCard({ ...card, refundedAt: 'x' });
		await expect(made.service.linkView(link, 'en', NOW)).rejects.toMatchObject(refusal('gift_card_not_found'));
		const promo = await made.service.issuePromotional(
			{ amountINR: 500, reason: 'Puja offer', customerId: null, recipientName: '', expiresOn: '2026-12-31' },
			{ id: null, name: null },
			NOW,
		);
		const view = await made.service.linkView(made.codes.link(promo.card.id), 'en', NOW);
		expect(view).toMatchObject({ designName: '', sizes: [], usable: true });
		// A card with nothing open: its own date, and not usable.
		for (const row of await made.store.lotsOfCard(promo.card.id))
			made.store.lots.set(row.id, { ...row, leftINR: 0 });
		expect(await made.service.linkView(made.codes.link(promo.card.id), 'en', NOW)).toMatchObject({
			expiresOn: '2026-12-31',
			usable: false,
		});
		made.designs.length = 0;
		const other = await made.service.issueForOrder('ord_1', NOW);
		expect(other).toEqual([]);
	});
});

/** A customer holding a loaded card (₹2,000 to 10 Jan), a refund lot (₹1,200 to 5 Apr) and a promotional ₹500. */
async function holding() {
	const buyer = {
		kind: 'person',
		customerId: 'cus_1',
		businessId: null,
		name: 'Priya Sharma',
		email: null,
		mobile: null,
	} as never;
	const made = giftCardHarness({
		orders: [
			giftOrder(),
			giftOrder({ id: 'ord_buy', giftCards: [], lines: [{} as never], buyer, userId: 'cus_1' }),
		],
	});
	const { card, code } = await issued(made);
	await made.service.add('cus_1', { code }, NOW);
	const [own] = await made.store.lotsOfCard(card.id);
	made.store.lots.set((own as GiftCardLot).id, { ...(own as GiftCardLot), leftINR: 2_000, expiresOn: '2027-01-10' });
	await made.store.saveCard({ ...((await made.store.getCard(card.id)) as GiftCard), nextExpiresOn: '2027-01-10' });
	await made.store.insertLot(
		lot({
			id: 'lot_refund',
			cardId: card.id,
			kind: 'refund',
			amountINR: 1_200,
			leftINR: 1_200,
			expiresOn: '2027-04-05',
			why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
			source: { orderId: 'ord_0', orderNumber: 'SO/26-27/000142', document: null },
		}),
	);
	const promo = await made.service.issuePromotional(
		{ amountINR: 500, reason: 'Loyal customer', customerId: 'cus_1', recipientName: '', expiresOn: '2027-03-31' },
		{ id: 'adm_1', name: null },
		NOW,
	);
	return { made, card, promo };
}

describe('the gift card balance at checkout', () => {
	it('offers nothing without a balance, and switches off with a gift card in the bag', async () => {
		const made = giftCardHarness();
		const plan = {
			duePaise: 500_000,
			goodsPaise: 500_000,
			giftCardInBag: false,
			use: true,
			inrPerUnit: null,
			waiting: [],
		};
		expect(await made.service.plan('cus_9', plan, (n) => n, NOW)).toEqual({ view: null, draws: [], promoPaise: 0 });
		const { made: held } = await holding();
		const off = await held.service.plan('cus_1', { ...plan, giftCardInBag: true }, (n) => n, NOW);
		expect(off.view).toMatchObject({ balanceINR: 3_700, takesINR: 0, blocked: 'giftCardInBag', draws: [] });
		const unticked = await held.service.plan('cus_1', { ...plan, use: false }, (n) => n, NOW);
		expect(unticked.draws).toEqual([]);
	});

	it('draws the soonest expiry first, promotional money only up to the goods, and names refund lots', async () => {
		const { made, card } = await holding();
		const plan = await made.service.plan(
			'cus_1',
			{ duePaise: 300_000, goodsPaise: 20_000, giftCardInBag: false, use: true, inrPerUnit: 0.0118, waiting: [] },
			(n) => n * 0.0118,
			NOW,
		);
		expect(plan.promoPaise).toBe(20_000);
		expect(plan.view?.draws).toEqual([
			{
				lotId: expect.any(String),
				last4: card.last4,
				kind: 'loaded',
				orderNumber: null,
				amountINR: 2_000,
				expiresOn: '2027-01-10',
			},
			{
				lotId: expect.any(String),
				last4: expect.any(String),
				kind: 'promotional',
				orderNumber: null,
				amountINR: 200,
				expiresOn: '2027-03-31',
			},
			{
				lotId: 'lot_refund',
				last4: card.last4,
				kind: 'refund',
				orderNumber: 'SO/26-27/000142',
				amountINR: 800,
				expiresOn: '2027-04-05',
			},
		]);
		expect(plan.view?.takes).toBeCloseTo(35.4, 5);
		// A stopped card's lots are left out.
		await made.store.saveCard({
			...((await made.store.getCard(card.id)) as GiftCard),
			blocked: { at: 'x', by: null, reason: 'r' },
		});
		expect(
			(
				await made.service.plan(
					'cus_1',
					{ duePaise: 1, goodsPaise: 1, giftCardInBag: false, use: true, inrPerUnit: null, waiting: [] },
					(n) => n,
					NOW,
				)
			).view?.balanceINR,
		).toBe(500);
		// A lot whose card the account no longer holds shows no last four.
		const drift = await holding();
		drift.made.store.lots.set(
			'lot_orphan',
			lot({ id: 'lot_orphan', cardId: 'gc_gone', expiresOn: '2026-12-31', leftINR: 10 }),
		);
		const orphan = await drift.made.service.plan(
			'cus_1',
			{ duePaise: 1_000, goodsPaise: 0, giftCardInBag: false, use: true, inrPerUnit: null, waiting: [] },
			(n) => n,
			NOW,
		);
		expect(orphan.view?.draws[0]).toMatchObject({ lotId: 'lot_orphan', last4: '' });
	});

	it('takes the draws in the order’s step: a payment for the sold money, a discount for the promotional', async () => {
		const { made } = await holding();
		const plan = await made.service.plan(
			'cus_1',
			{ duePaise: 300_000, goodsPaise: 20_000, giftCardInBag: false, use: true, inrPerUnit: null, waiting: [] },
			(n) => n,
			NOW,
		);
		const order = made.orders.get('ord_buy') as Order;
		const taken = await made.service.take(order, plan.draws, { soldTakes: 2_800 }, tx, NOW);
		expect(taken.payment).toMatchObject({
			method: 'giftCard',
			amountINR: 2_800,
			amount: 2_800,
			receiptNumber: 'RC/26-27/000009',
			ledgerId: 'led_gc',
		});
		expect(taken.discounts).toEqual([expect.objectContaining({ lotKind: 'promotional', amountINR: 200 })]);
		expect(made.books.paymentReceived).toHaveBeenCalledWith(taken.payment, order, tx, null);
		const spent = made.store.entries.filter((e) => e.kind === 'spent');
		expect(spent.map((e) => [e.amountINR, e.balanceINR, e.promotional, e.document?.type])).toEqual([
			[-2_000, 1_700, false, 'orderPayment'],
			[-200, 1_500, true, 'order'],
			[-800, 700, false, 'orderPayment'],
		]);
		// The same lots again: their money went.
		await expect(made.service.take(order, plan.draws, { soldTakes: 0 }, tx, NOW)).rejects.toMatchObject(
			refusal('gift_card_balance_changed'),
		);
	});

	it('takes nothing without draws or a customer, and makes no payment for promotional money alone', async () => {
		const { made } = await holding();
		const order = made.orders.get('ord_buy') as Order;
		expect(await made.service.take(order, [], { soldTakes: 0 }, tx, NOW)).toEqual({ payment: null, discounts: [] });
		expect(
			await made.service.take(
				{ ...order, buyer: undefined, userId: null },
				[{} as never],
				{ soldTakes: 0 },
				tx,
				NOW,
			),
		).toEqual({ payment: null, discounts: [] });
		const promoOnly = await made.service.plan(
			'cus_1',
			{ duePaise: 10_000, goodsPaise: 10_000, giftCardInBag: false, use: true, inrPerUnit: null, waiting: [] },
			(n) => n,
			new Date('2027-01-11T05:00:00.000Z'),
		);
		// 11 Jan: the loaded lot is past its date, so the promotional lot (31 Mar) goes before the refund lot (5 Apr).
		const taken = await made.service.take(order, promoOnly.draws, { soldTakes: 0 }, tx, NOW);
		expect(taken.payment).toBeNull();
		expect(made.store.entries.at(-1)).toMatchObject({ voucherNumber: null, document: { type: 'order' } });
	});

	it('gives an unpaid order’s gift card money back to the same lots, voiding its payment', async () => {
		const { made } = await holding();
		const plan = await made.service.plan(
			'cus_1',
			{ duePaise: 300_000, goodsPaise: 20_000, giftCardInBag: false, use: true, inrPerUnit: null, waiting: [] },
			(n) => n,
			NOW,
		);
		const order = made.orders.get('ord_buy') as Order;
		const taken = await made.service.take(order, plan.draws, { soldTakes: 2_800 }, tx, NOW);
		await made.service.returnSpend({ ...order, giftCardDiscounts: taken.discounts }, tx, LATER(60 * 24));
		expect(made.payments[0]?.state).toBe('void');
		expect(made.books.paymentUndone).toHaveBeenCalledTimes(1);
		const back = made.store.entries.filter((e) => e.kind === 'spend_returned');
		expect(back.map((e) => [e.amountINR, e.until])).toEqual([
			[2_000, '2027-01-10'],
			[800, '2027-04-05'],
			[200, '2027-03-31'],
		]);
		expect(back.at(-1)?.balanceINR).toBe(3_700);
		// An older gift card payment kept no draws: nothing of it to give back.
		made.payments.push({
			id: 'pay_old',
			orderId: 'ord_old',
			method: 'giftCard',
			state: 'received',
		} as OrderPayment);
		await made.service.returnSpend({ ...order, id: 'ord_old' }, tx, NOW);
		expect(made.payments.find((p) => p.id === 'pay_old')?.state).toBe('received');
		// Nothing to give back: nothing happens; an order with no customer gives the lots back all the same.
		await made.service.returnSpend({ ...order, id: 'ord_none' }, tx, NOW);
		const anonymous = await holding();
		const plan2 = await anonymous.made.service.plan(
			'cus_1',
			{ duePaise: 100, goodsPaise: 0, giftCardInBag: false, use: true, inrPerUnit: null, waiting: [] },
			(n) => n,
			NOW,
		);
		const order2 = anonymous.made.orders.get('ord_buy') as Order;
		await anonymous.made.service.take(order2, plan2.draws, { soldTakes: 1 }, tx, NOW);
		await anonymous.made.service.returnSpend({ ...order2, buyer: undefined, userId: null }, tx, NOW);
		expect(anonymous.made.store.entries.at(-1)).toMatchObject({
			kind: 'spend_returned',
			customerId: null,
			balanceINR: 1,
		});
	});
});

describe('refunds back to the gift card balance', () => {
	const draws = (cardId: string): OrderPayment['giftCardDraws'] => [
		{
			lotId: 'a',
			cardId,
			last4: '7Q4R',
			lotKind: 'loaded',
			amountINR: 2_000,
			expiresOn: '2027-01-10',
			refundedINR: 0,
		},
		{
			lotId: 'b',
			cardId,
			last4: '7Q4R',
			lotKind: 'refund',
			amountINR: 1_000,
			expiresOn: '2027-04-05',
			refundedINR: 0,
		},
	];

	it('previews the new lots, latest expiry first, with the 90-day grace once per amount', async () => {
		const made = giftCardHarness();
		expect(made.service.refundPreview({ giftCardDraws: draws('gc_1') }, 1_200, '2027-01-05')).toEqual([
			{
				cardId: 'gc_1',
				last4: '7Q4R',
				paidINR: 1_000,
				backINR: 1_000,
				until: '2027-04-05',
				why: { rule: 'once', lotExpiresOn: '2027-04-05' },
			},
			{
				cardId: 'gc_1',
				last4: '7Q4R',
				paidINR: 2_000,
				backINR: 200,
				until: '2027-04-05',
				why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
			},
		]);
		expect(made.service.refundPreview({}, 100, '2027-01-05')).toEqual([]);
	});

	it('puts the share back as new lots on the holder’s account, and on a card nobody holds', async () => {
		const { made, card } = await holding();
		const payment = { id: 'pay_1', giftCardDraws: draws(card.id) } as OrderPayment;
		const back = await made.service.refundToCards(
			payment,
			1_100,
			{
				orderId: 'ord_buy',
				orderNumber: 'SO/26-27/000142',
				document: { type: 'creditNote', id: 'cn_1', number: 'CN/1' },
				by: 'adm_1',
			},
			tx,
			new Date('2027-01-05T05:00:00.000Z'),
		);
		expect(back.lots.map((l) => [l.backINR, l.until])).toEqual([
			[1_000, '2027-04-05'],
			[100, '2027-04-05'],
		]);
		expect(back.payment.giftCardDraws?.map((d) => d.refundedINR)).toEqual([100, 1_000]);
		// Both end on one day, and each has its line: what they add up to is what the card was given back.
		const refunds = made.store.entries.filter((e) => e.kind === 'refund');
		expect(refunds.map((e) => [e.amountINR, e.key])).toEqual([
			[1_000, 'creditNote:cn_1:refund:b'],
			[100, 'creditNote:cn_1:refund:a'],
		]);
		expect(refunds[0]).toMatchObject({
			customerId: 'cus_1',
			until: '2027-04-05',
			voucherNumber: 'CN/1',
			by: 'adm_1',
		});
		const unheld = giftCardHarness();
		const { card: loose } = await issued(unheld);
		const free = await unheld.service.refundToCards(
			{ id: 'pay_2', giftCardDraws: draws(loose.id) } as OrderPayment,
			50,
			{
				orderId: 'ord_1',
				orderNumber: 'X',
				document: { type: 'refundVoucher', id: 'rf_1', number: null },
				by: null,
			},
			tx,
			NOW,
		);
		expect(free.lots).toHaveLength(1);
		expect(unheld.store.entries.at(-1)).toMatchObject({ customerId: null, balanceINR: 0 });
		const none = await unheld.service.refundToCards(
			{ id: 'pay_3' } as OrderPayment,
			0,
			{ orderId: 'o', orderNumber: 'o', document: { type: 't', id: 'i', number: null }, by: null },
			tx,
			NOW,
		);
		expect(none).toEqual({ lots: [], payment: { id: 'pay_3', giftCardDraws: [] } });
	});
});

describe('a credit note’s refund reversed: its gift card lots taken back (B7-ED5)', () => {
	const document = { type: 'creditNote', id: 'cn_1', number: 'CN/1' };
	const input = { orderId: 'ord_buy', orderNumber: 'SO/26-27/000142', document, by: 'adm_1' };
	const AT = new Date('2027-01-05T05:00:00.000Z');
	const draws = (cardId: string): OrderPayment['giftCardDraws'] => [
		{
			lotId: 'a',
			cardId,
			last4: '7Q4R',
			lotKind: 'loaded',
			amountINR: 2_000,
			expiresOn: '2027-01-10',
			refundedINR: 0,
		},
		{
			lotId: 'b',
			cardId,
			last4: '7Q4R',
			lotKind: 'refund',
			amountINR: 1_000,
			expiresOn: '2027-04-05',
			refundedINR: 0,
		},
	];

	it('takes the new lots back while whole, lowers the draws again, once per key; a later round keys its own', async () => {
		const { made, card } = await holding();
		const payment = { id: 'pay_1', giftCardDraws: draws(card.id) } as OrderPayment;
		const back = await made.service.refundToCards(payment, 1_100, input, tx, AT);
		expect(await made.service.refundLotsWhole(document, back.lots)).toBe(true);
		const changed = await made.service.takeBackRefund([back.payment], back.lots, { ...input, round: 1 }, tx, AT);
		expect(changed[0]?.giftCardDraws?.map((d) => d.refundedINR)).toEqual([0, 0]);
		const undone = made.store.entries.filter((e) => e.kind === 'refund_undone');
		expect(undone.map((e) => [e.amountINR, e.customerId, e.key])).toEqual([
			[-1_000, 'cus_1', `creditNote:cn_1:refund_undone~1:${card.id}:2027-04-05:0`],
			[-100, 'cus_1', `creditNote:cn_1:refund_undone~1:${card.id}:2027-04-05:1`],
		]);
		expect(
			[...made.store.lots.values()].filter((l) => l.source.document?.id === 'cn_1').map((l) => l.leftINR),
		).toEqual([0, 0]);
		// The same undo again changes nothing; the lots are no longer whole for another one.
		await made.service.takeBackRefund([back.payment], back.lots, { ...input, round: 1 }, tx, AT);
		expect(made.store.entries.filter((e) => e.kind === 'refund_undone')).toHaveLength(2);
		expect(await made.service.refundLotsWhole(document, back.lots)).toBe(false);
		// Refunded again in round 1: its entries key their round, one for each lot the money was drawn from.
		await made.service.refundToCards(changed[0] as OrderPayment, 1_100, { ...input, round: 1 }, tx, AT);
		expect(made.store.entries.slice(-2).map((e) => [e.amountINR, e.key])).toEqual([
			[1_000, 'creditNote:cn_1:refund~1:b'],
			[100, 'creditNote:cn_1:refund~1:a'],
		]);
	});

	it('refuses while any of a new lot was spent, and takes nothing from a card nobody holds but its own', async () => {
		const { made, card } = await holding();
		const back = await made.service.refundToCards(
			{ id: 'pay_1', giftCardDraws: draws(card.id) } as OrderPayment,
			1_000,
			input,
			tx,
			AT,
		);
		const lot = [...made.store.lots.values()].find((l) => l.source.document?.id === 'cn_1') as GiftCardLot;
		made.store.lots.set(lot.id, { ...lot, leftINR: 400 });
		expect(await made.service.refundLotsWhole(document, back.lots)).toBe(false);
		await expect(
			made.service.takeBackRefund([back.payment], back.lots, { ...input, round: 1 }, tx, AT),
		).rejects.toThrow('credit_note_refund_undo_refused:gift_card_spent');
		// A card nobody holds: the account's balance reads nothing.
		const unheld = giftCardHarness();
		const { card: loose } = await issued(unheld);
		const free = await unheld.service.refundToCards(
			{ id: 'pay_2', giftCardDraws: draws(loose.id) } as OrderPayment,
			50,
			input,
			tx,
			NOW,
		);
		// A payment with no draws kept (never so today) is left as it is.
		const untouched = await unheld.service.takeBackRefund(
			[{ id: 'pay_x' } as OrderPayment],
			free.lots,
			{ ...input, round: 1 },
			tx,
			NOW,
		);
		expect(untouched).toEqual([{ id: 'pay_x', giftCardDraws: [] }]);
		expect(unheld.store.entries.at(-1)).toMatchObject({ kind: 'refund_undone', customerId: null, balanceINR: 0 });
	});
});

describe('B10-PROMO: promotional gift card money back on a cancel or a refund', () => {
	const document = { type: 'refundVoucher', id: 'rf_1', number: 'RF/26-27/000017' };
	const input = { orderId: 'ord_buy', orderNumber: 'ST-2612-000064', document, by: 'adm_1' };
	const AT = new Date('2027-01-05T05:00:00.000Z');
	const promoDraw = (cardId: string, over: Partial<NonNullable<OrderPayment['giftCardDraws']>[number]> = {}) => ({
		lotId: 'lot_promo',
		cardId,
		last4: 'CZQP',
		lotKind: 'promotional' as const,
		amountINR: 500,
		expiresOn: '2027-03-31',
		refundedINR: 0,
		...over,
	});

	it('gives a payment’s promotional share back to its card as promotional balance until the promotion’s date', async () => {
		const { made, card, promo } = await holding();
		const payment = {
			id: 'pay_1',
			giftCardDraws: [
				{
					lotId: 'a',
					cardId: card.id,
					last4: '7Q4R',
					lotKind: 'loaded' as const,
					amountINR: 1_000,
					expiresOn: '2027-01-10',
					refundedINR: 0,
				},
				promoDraw(promo.card.id),
				// A promotion that ended before the refund day: its share is used up, but no lot is made.
				promoDraw(promo.card.id, { lotId: 'lot_ended', amountINR: 300, expiresOn: '2026-12-20' }),
			],
		} as OrderPayment;
		const back = await made.service.refundToCards(payment, 1_800, input, tx, AT);
		expect(back.lots).toEqual([
			{
				cardId: card.id,
				last4: '7Q4R',
				paidINR: 1_000,
				backINR: 1_000,
				until: '2027-04-05',
				why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
			},
			{
				cardId: promo.card.id,
				last4: 'CZQP',
				paidINR: 500,
				backINR: 500,
				until: '2027-03-31',
				why: { rule: 'promotional' },
			},
		]);
		expect(back.payment.giftCardDraws?.map((d) => d.refundedINR)).toEqual([1_000, 500, 300]);
		const newLots = [...made.store.lots.values()].filter((l) => l.source.document?.id === 'rf_1');
		expect(newLots.map((l) => [l.kind, l.amountINR, l.expiresOn, l.why.rule])).toEqual([
			['refund', 1_000, '2027-04-05', 'grace'],
			['promotional', 500, '2027-03-31', 'promotional'],
		]);
		const refunds = made.store.entries.filter((e) => e.kind === 'refund');
		expect(refunds.map((e) => [e.promotional, e.key])).toEqual([
			[false, 'refundVoucher:rf_1:refund:a'],
			[true, 'refundVoucher:rf_1:refund:lot_promo'],
		]);
		// B7-ED5: the promotional lot is undone the same way while unspent, its draw lowered, its move promotional.
		expect(await made.service.refundLotsWhole(document, back.lots)).toBe(true);
		const changed = await made.service.takeBackRefund([back.payment], back.lots, { ...input, round: 1 }, tx, AT);
		expect(changed[0]?.giftCardDraws?.map((d) => d.refundedINR)).toEqual([0, 0, 300]);
		const undone = made.store.entries.filter((e) => e.kind === 'refund_undone');
		expect(undone.map((e) => [e.amountINR, e.promotional])).toEqual([
			[-1_000, false],
			[-500, true],
		]);
	});

	it('refuses to undo once any of the promotional balance given back is spent', async () => {
		const { made, promo } = await holding();
		const back = await made.service.refundToCards(
			{ id: 'pay_1', giftCardDraws: [promoDraw(promo.card.id)] } as OrderPayment,
			500,
			input,
			tx,
			AT,
		);
		const lot = [...made.store.lots.values()].find((l) => l.source.document?.id === 'rf_1') as GiftCardLot;
		made.store.lots.set(lot.id, { ...lot, leftINR: 100 });
		expect(await made.service.refundLotsWhole(document, back.lots)).toBe(false);
		await expect(
			made.service.takeBackRefund([back.payment], back.lots, { ...input, round: 1 }, tx, AT),
		).rejects.toThrow('credit_note_refund_undo_refused:gift_card_spent');
	});

	it('gives an order’s promotional discount back on a cancel: a lot until its date, or ended; once per key', async () => {
		const { made, promo } = await holding();
		const order = {
			id: 'ord_buy',
			orderNumber: 'ST-2612-000064',
			giftCardDiscounts: [
				promoDraw(promo.card.id, { amountINR: 1_750 }),
				promoDraw(promo.card.id, { lotId: 'lot_old', amountINR: 200, expiresOn: '2026-12-01' }),
			],
		};
		const key = { key: 'order:ord_buy:promo:cancel', reason: 'order_cancelled' as const, by: 'adm_1' };
		const lotsBefore = made.store.lots.size;
		const given = await made.service.givePromoBack(order, 195_000, key, tx, NOW);
		expect(given.draws.map((d) => d.refundedINR)).toEqual([1_750, 200]);
		const lotId = given.backs[0]?.lotId as string;
		expect(given.backs).toEqual([
			{
				drawLotId: 'lot_promo',
				cardId: promo.card.id,
				last4: 'CZQP',
				amountINR: 1_750,
				until: '2027-03-31',
				ended: false,
				lotId,
				reason: 'order_cancelled',
				document: { type: 'order', id: 'ord_buy', number: 'ST-2612-000064' },
				round: 0,
				valueINR: 0,
				on: '2026-12-07',
				at: NOW.toISOString(),
				by: 'adm_1',
				undoneAt: null,
			},
			{
				drawLotId: 'lot_old',
				cardId: promo.card.id,
				last4: 'CZQP',
				amountINR: 200,
				until: '2026-12-01',
				ended: true,
				lotId: null,
				reason: 'order_cancelled',
				document: { type: 'order', id: 'ord_buy', number: 'ST-2612-000064' },
				round: 0,
				valueINR: 0,
				on: '2026-12-07',
				at: NOW.toISOString(),
				by: 'adm_1',
				undoneAt: null,
			},
		]);
		expect(made.store.lots.get(lotId)).toMatchObject({
			kind: 'promotional',
			customerId: 'cus_1',
			amountINR: 1_750,
			leftINR: 1_750,
			expiresOn: '2027-03-31',
			why: { rule: 'promotional' },
			source: { orderId: 'ord_buy', document: { type: 'order', id: 'ord_buy' } },
		});
		// No money moved in the books: the entry is promotional, so the gift card check leaves it out; nothing is posted.
		expect(made.store.entries.at(-1)).toMatchObject({
			kind: 'refund',
			promotional: true,
			amountINR: 1_750,
			customerId: 'cus_1',
			until: '2027-03-31',
			key: 'order:ord_buy:promo:cancel:lot_promo',
			voucherNumber: null,
		});
		expect(made.books.paymentUndone).not.toHaveBeenCalled();
		// The same give-back again (a retry): its key is claimed, so no second lot.
		const again = await made.service.givePromoBack(order, 175_000, key, tx, NOW);
		expect(again.backs[0]?.lotId).toBe(lotId);
		expect(made.store.lots.size).toBe(lotsBefore + 1);
		// No promotional money on the order: nothing.
		expect(await made.service.givePromoBack({ id: 'o', orderNumber: 'o' }, 100, key, tx, NOW)).toEqual({
			draws: [],
			backs: [],
		});
	});

	it('gives a credit note’s share back with its round and value, and takes it back while whole on an undo', async () => {
		const { made, promo } = await holding();
		const order = {
			id: 'ord_buy',
			orderNumber: 'ST-2612-000064',
			giftCardDiscounts: [
				promoDraw(promo.card.id, { amountINR: 1_000 }),
				promoDraw(promo.card.id, { lotId: 'lot_two', amountINR: 500, expiresOn: '2027-02-28' }),
			],
		};
		const document = { type: 'creditNote' as const, id: 'cn_1', number: 'CN/26-27/000004' };
		const given = await made.service.givePromoBack(
			order,
			120_000,
			{
				key: 'creditNote:cn_1:promo~1',
				reason: 'credit_note',
				by: 'adm_1',
				document,
				round: 1,
				valuePaise: 300_000,
			},
			tx,
			NOW,
		);
		// Its value is shared like the money, the last part taking what rounding leaves.
		expect(given.backs.map((b) => [b.amountINR, b.valueINR, b.round, b.document?.id])).toEqual([
			[1_000, 2_500, 1, 'cn_1'],
			[200, 500, 1, 'cn_1'],
		]);
		const lots = given.backs.map((b) => made.store.lots.get(b.lotId as string) as GiftCardLot);
		expect(lots.map((l) => [l.kind, l.source.document?.number])).toEqual([
			['promotional', 'CN/26-27/000004'],
			['promotional', 'CN/26-27/000004'],
		]);
		expect(await made.service.promoLotsWhole(given.backs)).toBe(true);
		// An ended part (no lot) and a part whose draw the order no longer holds are undone too, with nothing to take.
		const stray = { ...(given.backs[1] as GiftCardPromoBack), drawLotId: 'gone', lotId: null };
		const ended = { ...(given.backs[1] as GiftCardPromoBack), lotId: null, ended: true };
		const order2 = { ...order, giftCardDiscounts: given.draws };
		const key = { key: 'creditNote:cn_1:promo_undone~2', by: 'adm_1' };
		const off = await made.service.takeBackPromo(order2, [...given.backs, ended, stray], key, tx, NOW);
		expect(off.draws.map((d) => d.refundedINR)).toEqual([0, 0]);
		expect(off.taken).toEqual([100_000, 20_000, 20_000, 20_000]);
		expect(lots.map((l) => made.store.lots.get(l.id)?.leftINR)).toEqual([0, 0]);
		const undone = made.store.entries.filter((e) => e.kind === 'refund_undone');
		expect(undone.map((e) => [e.amountINR, e.promotional, e.document?.id, e.key])).toEqual([
			[-1_000, true, 'cn_1', `creditNote:cn_1:promo_undone~2:${given.backs[0]?.lotId}`],
			[-200, true, 'cn_1', `creditNote:cn_1:promo_undone~2:${given.backs[1]?.lotId}`],
		]);
		// Run again: its keys are claimed, nothing moves twice; the lots are no longer whole for another undo.
		const again = await made.service.takeBackPromo(order2, given.backs, key, tx, NOW);
		expect(again.taken).toEqual(off.taken.slice(0, 2));
		expect(made.store.entries.filter((e) => e.kind === 'refund_undone')).toHaveLength(2);
		expect(await made.service.promoLotsWhole(given.backs)).toBe(false);
		expect(await made.service.promoLotsWhole([{ cardId: promo.card.id, lotId: 'missing' }, ended])).toBe(false);
		expect(await made.service.promoLotsWhole([ended])).toBe(true);
	});

	it('refuses to take promotional balance back once any of it is spent', async () => {
		const { made, promo } = await holding();
		const order = { id: 'ord_buy', orderNumber: 'X', giftCardDiscounts: [promoDraw(promo.card.id)] };
		const given = await made.service.givePromoBack(
			order,
			50_000,
			{ key: 'creditNote:cn_2:promo~0', reason: 'credit_note', by: null },
			tx,
			NOW,
		);
		const lot = made.store.lots.get(given.backs[0]?.lotId as string) as GiftCardLot;
		made.store.lots.set(lot.id, { ...lot, leftINR: 100 });
		await expect(
			made.service.takeBackPromo(
				{ ...order, giftCardDiscounts: undefined },
				given.backs,
				{ key: 'creditNote:cn_2:promo_undone~1', by: null },
				tx,
				NOW,
			),
		).rejects.toThrow('credit_note_refund_undo_refused:gift_card_spent');
	});

	it('takes what is still there for a note undone by a debit note, and says what was not', async () => {
		const { made, promo } = await holding();
		const order = { id: 'ord_buy', orderNumber: 'X', giftCardDiscounts: [promoDraw(promo.card.id)] };
		const givenBack = async (note: string, left: number | null) => {
			const key = { key: `creditNote:${note}:promo~0`, reason: 'credit_note' as const, by: null };
			const given = await made.service.givePromoBack(order, 50_000, key, tx, NOW);
			const lot = made.store.lots.get(given.backs[0]?.lotId as string) as GiftCardLot;
			if (left === null) made.store.lots.delete(lot.id);
			else made.store.lots.set(lot.id, { ...lot, leftINR: left });
			const input = { key: `debitNote:${note}`, by: 'adm_1', spentStays: true };
			const off = await made.service.takeBackPromo(
				{ ...order, giftCardDiscounts: given.draws },
				given.backs,
				input,
				tx,
				NOW,
			);
			return {
				taken: off.taken,
				out: off.draws.map((draw) => draw.refundedINR),
				left: made.store.lots.get(lot.id)?.leftINR,
				said: made.store.entries.at(-1),
			};
		};
		const before = order.giftCardDiscounts[0]?.refundedINR as number;
		// ₹380 of the ₹500 spent: ₹120 comes off, and the draw still says ₹380 went back.
		const part = await givenBack('cn_3', 120);
		expect(part).toMatchObject({ taken: [12_000], out: [before + 380], left: 0 });
		expect(part.said).toMatchObject({ kind: 'refund_undone', amountINR: -120, notTakenINR: 380 });
		expect(part.said?.customerId).not.toBeNull();
		// All of it spent: a line in the card's history, and none on its holder's statement.
		const none = await givenBack('cn_4', 0);
		expect(none).toMatchObject({ taken: [0], out: [before + 500], left: 0 });
		expect(none.said).toMatchObject({ kind: 'refund_undone', amountINR: 0, notTakenINR: 500, customerId: null });
		// None of it spent: nothing more is said.
		expect((await givenBack('cn_5', 500)).said).not.toHaveProperty('notTakenINR');
		// A balance that is not there any more holds nothing.
		expect((await givenBack('cn_6', null)).taken).toEqual([0]);
	});

	it('gives promotional money back to a card nobody holds, with no account balance', async () => {
		const unheld = giftCardHarness();
		const { card: loose } = await issued(unheld);
		const given = await unheld.service.givePromoBack(
			{ id: 'ord_1', orderNumber: 'X', giftCardDiscounts: [promoDraw(loose.id)] },
			10_000,
			{ key: 'order:ord_1:promo:pieces~3', reason: 'pieces_cancelled', by: null },
			tx,
			NOW,
		);
		expect(given.backs[0]).toMatchObject({ amountINR: 100, reason: 'pieces_cancelled', ended: false });
		expect(unheld.store.entries.at(-1)).toMatchObject({ customerId: null, balanceINR: 0, promotional: true });
		await unheld.service.takeBackPromo(
			{ id: 'ord_1', orderNumber: 'X', giftCardDiscounts: given.draws },
			given.backs,
			{ key: 'k', by: null },
			tx,
			NOW,
		);
		expect(unheld.store.entries.at(-1)).toMatchObject({ kind: 'refund_undone', customerId: null, balanceINR: 0 });
	});

	it('gives an unpaid order’s gift card money back once, though the round runs again', async () => {
		const { made } = await holding();
		const plan = await made.service.plan(
			'cus_1',
			{ duePaise: 300_000, goodsPaise: 20_000, giftCardInBag: false, use: true, inrPerUnit: null, waiting: [] },
			(n) => n,
			NOW,
		);
		const order = made.orders.get('ord_buy') as Order;
		const taken = await made.service.take(order, plan.draws, { soldTakes: 2_800 }, tx, NOW);
		const unpaid = { ...order, giftCardDiscounts: taken.discounts };
		await made.service.returnSpend(unpaid, tx, LATER(60));
		const left = [...made.store.lots.values()].map((l) => l.leftINR);
		// A payment that reaches the cancelled order later runs the same step again: nothing comes back twice.
		await made.service.returnSpend(unpaid, tx, LATER(120));
		expect([...made.store.lots.values()].map((l) => l.leftINR)).toEqual(left);
		expect(made.store.entries.filter((e) => e.kind === 'spend_returned')).toHaveLength(3);
	});

	it('gives an unpaid order’s promotional money to its old lot only for what a cancel has not given back', async () => {
		const { made, promo } = await holding();
		const order = made.orders.get('ord_buy') as Order;
		const [own] = await made.store.lotsOfCard(promo.card.id);
		const draw = promoDraw(promo.card.id, { lotId: (own as GiftCardLot).id, amountINR: 200 });
		await made.service.returnSpend({ ...order, giftCardDiscounts: [{ ...draw, refundedINR: 200 }] }, tx, NOW);
		expect(made.store.entries.filter((e) => e.kind === 'spend_returned')).toHaveLength(0);
		await made.service.returnSpend({ ...order, giftCardDiscounts: [{ ...draw, refundedINR: 50 }] }, tx, NOW);
		expect(made.store.entries.filter((e) => e.kind === 'spend_returned').map((e) => e.amountINR)).toEqual([150]);
	});
});

describe('the shopper’s account', () => {
	it('lists the balance, the next lapse, every lot with its state, the cards and the statement', async () => {
		const { made, card, promo } = await holding();
		const plan = await made.service.plan(
			'cus_1',
			{ duePaise: 270_000, goodsPaise: 0, giftCardInBag: false, use: true, inrPerUnit: null, waiting: [] },
			(n) => n,
			NOW,
		);
		await made.service.take(made.orders.get('ord_buy') as Order, plan.draws, { soldTakes: 2_700 }, tx, NOW);
		made.store.lots.set(
			'lot_old',
			lot({
				id: 'lot_old',
				cardId: card.id,
				kind: 'refund',
				leftINR: 0,
				expiresOn: '2026-11-01',
				lapsedOn: '2026-11-01',
			}),
		);
		made.store.lots.set(
			'lot_late',
			lot({ id: 'lot_late', cardId: card.id, kind: 'refund', leftINR: 300, expiresOn: '2026-11-02' }),
		);
		made.store.lots.set(
			'lot_stop',
			lot({ id: 'lot_stop', cardId: promo.card.id, kind: 'refund', leftINR: 10, expiresOn: '2028-01-01' }),
		);
		made.store.lots.set(
			'lot_zero',
			lot({ id: 'lot_zero', cardId: card.id, kind: 'refund', leftINR: 0, expiresOn: '2028-01-01' }),
		);
		made.designs.push({
			...(made.designs[0] as (typeof made.designs)[number]),
			id: 'gcd_bare',
			art: null as never,
			history: [],
		});
		await made.store.saveCard({
			...((await made.store.getCard(promo.card.id)) as GiftCard),
			blocked: { at: 'x', by: null, reason: 'r' },
		});
		const mine = await made.service.mine('cus_1', 'bn', 500, NOW);
		expect(mine).toMatchObject({
			balanceINR: 500,
			nextExpiry: { amountINR: 500, on: '2027-04-05' },
			walletINR: 500,
		});
		expect(mine.cards.map((c) => c.fromName)).toEqual(['Ananya', '']);
		const state = Object.fromEntries(mine.lots.map((l) => [l.lotId, [l.state, l.usedUpOn, l.graceDays]]));
		expect(state['lot_refund']).toEqual(['active', null, 90]);
		expect(state['lot_old']).toEqual(['expired', null, null]);
		expect(state['lot_late']).toEqual(['expired', null, null]);
		expect(state['lot_stop']).toEqual(['blocked', null, null]);
		expect(state['lot_zero']).toEqual(['used_up', null, null]);
		const used = mine.lots.find((l) => l.kind === 'loaded');
		expect(used).toMatchObject({
			state: 'used_up',
			usedUpOn: '2026-12-07',
			designName: 'দুর্গাপূজা',
			sizes: [{ url: 'https://cdn/1.webp' }],
		});
		const promoLot = mine.lots.find((l) => l.kind === 'promotional');
		expect(promoLot).toMatchObject({ state: 'blocked', designName: '', sizes: [] });
		const empty = giftCardHarness();
		expect(await empty.service.mine('cus_9', 'en', 0, NOW)).toMatchObject({
			balanceINR: 0,
			nextExpiry: null,
			lots: [],
		});
		// A buyer with no from: their name.
		const unnamed = giftCardHarness({ orders: [giftOrder({ giftCards: [orderCard({ fromName: '' })] })] });
		const { code } = await issued(unnamed);
		await unnamed.service.add('cus_1', { code }, NOW);
		const lots = (await unnamed.service.mine('cus_1', 'xx', 0, NOW)).lots;
		expect(lots[0]).toMatchObject({ fromName: 'Ananya Das', designName: 'Durga Puja' });
		// The statement, all of it or one card's.
		expect((await made.service.statement('cus_1', { page: 1, pageSize: 25 })).total).toBeGreaterThan(3);
		expect(
			(await made.service.statement('cus_1', { cardId: promo.card.id, page: 1, pageSize: 25 })).entries.every(
				(e) => e.cardId === promo.card.id,
			),
		).toBe(true);
	});
});

describe('the admin', () => {
	it('lists cards with their tiles, the ledger beside the lots', async () => {
		const { made } = await holding();
		const listed = await made.service.list(
			{ filter: 'all', search: '', page: 1, pageSize: 25 },
			new Date('2026-12-15T05:00:00.000Z'),
		);
		expect(listed.tiles).toMatchObject({
			outstandingINR: 5_000,
			ledgerINR: 5_000,
			expiringINR: 2_000,
			expiringCards: 1,
			soldThisMonthINR: 5_000,
			soldThisMonthCards: 1,
			promotionalThisMonth: 1,
			outstandingCards: 2,
		});
		expect(listed.rows.find((r) => r.kind === 'sold')).toMatchObject({ expiringSoon: true });
		const before = await made.service.list({ filter: 'all', search: '', page: 1, pageSize: 25 }, LATER(1));
		expect(before.rows.find((r) => r.kind === 'sold')?.expiringSoon).toBe(false);
		// In February the year's lapses count from the April before.
		const february = await made.service.list(
			{ filter: 'all', search: '', page: 1, pageSize: 25 },
			new Date('2027-02-01T05:00:00.000Z'),
		);
		expect(february.tiles.lapsedThisYearINR).toBe(0);
		made.journal.balancesAt.mockResolvedValueOnce({});
		expect(
			(await made.service.list({ filter: 'all', search: '', page: 1, pageSize: 25 }, NOW)).tiles.ledgerINR,
		).toBe(0);
		const none = giftCardHarness({ chart: 'none' });
		expect(
			(await none.service.list({ filter: 'all', search: '', page: 1, pageSize: 25 }, NOW)).tiles.ledgerINR,
		).toBeNull();
		const fails = giftCardHarness({ chart: 'fails' });
		expect(
			(await fails.service.list({ filter: 'all', search: '', page: 1, pageSize: 25 }, NOW)).tiles.ledgerINR,
		).toBeNull();
	});

	it('names a holder as their account is named now; a deleted account keeps the name of the day', async () => {
		const { made, card } = await holding();
		const names = async () => {
			const rows = (await made.service.list({ filter: 'all', search: '', page: 1, pageSize: 25 }, NOW)).rows;
			return [
				rows.find((row) => row.id === card.id)?.heldBy?.name,
				(await made.service.detail(card.id, NOW)).card.heldBy?.name,
			];
		};
		expect(await names()).toEqual(['Priya Sharma', 'Priya Sharma']);
		made.customers.set('cus_1', { ...made.customers.get('cus_1'), displayName: 'Priya Sen' });
		expect(await names()).toEqual(['Priya Sen', 'Priya Sen']);
		expect((await made.store.getCard(card.id))?.heldBy?.name).toBe('Priya Sharma');
		made.customers.delete('cus_1');
		expect(await names()).toEqual(['Priya Sharma', 'Priya Sharma']);
	});

	it('shows one card with its lots, statement, art at its version, reminder days and what may be done', async () => {
		const { made, card, promo } = await holding();
		const detail = await made.service.detail(card.id, NOW);
		expect(detail).toMatchObject({
			sizes: [{ url: 'https://cdn/1.webp' }],
			remindOn: ['2026-12-11', '2027-01-03'],
			can: { resend: true, block: true, refundToBuyer: false },
		});
		expect(detail.entries[0]?.kind).toBe('added');
		const promoDetail = await made.service.detail(promo.card.id, NOW);
		expect(promoDetail).toMatchObject({ sizes: [], can: { resend: false } });
		made.store.lots.set('only', lot({ id: 'only', cardId: 'gc_refundonly', kind: 'refund' }));
		await made.store.insertCard(
			{ ...card, id: 'gc_refundonly', designVersion: 9, lineId: 'line_refundonly' },
			{ codeHash: 'h', codeSealed: 's' },
		);
		expect((await made.service.detail('gc_refundonly', NOW)).remindOn).toEqual([]);
		await expect(made.service.detail('missing', NOW)).rejects.toMatchObject(refusal('gift_card_not_found'));
	});

	it('resends to the recipient while nobody added it, else to the holder, and refuses a stopped card', async () => {
		const made = giftCardHarness();
		const { card, code } = await issued(made);
		await made.service.resend(card.id, { id: 'adm_1', name: null }, NOW);
		expect(made.notices.sendCard).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ email: 'riya@example.com', mobile: '+919000000001' }),
		);
		await made.service.add('cus_1', { code }, NOW);
		await made.service.resend(card.id, { id: 'adm_1', name: null }, NOW);
		// Once added, a resend goes to the holder's email only: the numbers the buyer typed are not theirs.
		expect(made.notices.sendCard).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ email: 'priya@example.com', mobile: null, self: false }),
		);
		const line = ['adm_1', 'giftCard.resend', 'giftCard', card.id, [], { last4: card.last4 }, { session: 'tx' }];
		expect(made.log.append).toHaveBeenCalledWith(...line);
		made.notices.sendCard.mockResolvedValueOnce(false);
		await expect(made.service.resend(card.id, { id: null, name: null }, NOW)).rejects.toMatchObject(
			refusal('gift_card_not_sent'),
		);
		// A holder the shop no longer knows: no address, nothing sent, and nothing said of it in the edit log.
		made.customers.delete('cus_1');
		const [sends, lines] = [made.notices.sendCard.mock.calls.length, made.log.append.mock.calls.length];
		await expect(made.service.resend(card.id, { id: null, name: null }, NOW)).rejects.toMatchObject(
			refusal('gift_card_not_sent'),
		);
		expect(made.notices.sendCard).toHaveBeenCalledTimes(sends);
		expect(made.log.append).toHaveBeenCalledTimes(lines);
		await made.service.block(card.id, 'Lost', { id: 'adm_1', name: null }, NOW);
		await expect(made.service.resend(card.id, { id: null, name: null }, NOW)).rejects.toMatchObject(
			refusal('gift_card_cannot_resend'),
		);
	});

	it('sends a card again once for each press, and from another copy when the server stopped after saving it', async () => {
		const made = giftCardHarness();
		const { card } = await issued(made);
		const staff = { id: 'adm_1', name: null };
		const keys = () =>
			(made.notices.sendCard.mock.calls as unknown as [GiftCard, { again?: string }][]).map(([, to]) => to.again);
		await made.service.resend(card.id, staff, NOW);
		await made.service.resend(card.id, staff, NOW);
		const [first, one, two] = keys();
		expect([first, one === two, made.waiting.rows.size]).toEqual([undefined, false, 0]);
		// The same press again finds the key of the first.
		await made.service.resent(card.id, String(one), NOW);
		expect(keys().at(-1)).toBe(one);

		const round = async () => {
			for (const row of made.waiting.rows.values()) row.heldUntil = 0;
			await made.waiting.service.round(wholeRound);
		};
		const stopped = async () => {
			made.notices.sendCard.mockRejectedValueOnce(new Error('the server stopped'));
			await expect(made.service.resend(card.id, staff, NOW)).rejects.toThrow('the server stopped');
		};
		await stopped();
		const [row] = [...made.waiting.rows.values()];
		expect(row).toMatchObject({ kind: 'gift_card', recordId: card.id, about: { last4: card.last4 } });
		await round();
		expect([keys().at(-1), made.waiting.rows.size]).toEqual([row?.id, 0]);
		// A card stopped meanwhile, or gone, isn't sent late.
		await stopped();
		await made.service.block(card.id, 'Lost', staff, NOW);
		const sends = keys().length;
		await round();
		await made.waiting.service.keep({ id: 'late', kind: 'gift_card', recordId: 'gc_gone', about: {} }, {});
		await round();
		expect([keys().length, made.waiting.rows.size]).toEqual([sends, 0]);
	});

	it('blocks a card at once, holder or not, once', async () => {
		const made = giftCardHarness({
			orders: [giftOrder({ giftCards: [orderCard({ lineId: 'a' }), orderCard({ lineId: 'b' })] })],
		});
		const [held, loose] = (await made.service.issueForOrder('ord_1', NOW)) as [GiftCard, GiftCard];
		await made.service.add(
			'cus_1',
			{ code: made.codes.unseal((await made.store.sealedCode(held.id)) as string) as string },
			NOW,
		);
		const blocked = await made.service.block(held.id, 'Lost phone', { id: 'adm_1', name: null }, NOW);
		expect(blocked.status).toBe('blocked');
		expect(made.store.entries.at(-1)).toMatchObject({ kind: 'blocked', customerId: 'cus_1', note: 'Lost phone' });
		await made.service.block(loose.id, 'Misused', { id: 'adm_1', name: null }, NOW);
		expect(made.store.entries.at(-1)).toMatchObject({ customerId: null, balanceINR: 0 });
		await expect(made.service.block(held.id, 'Again', { id: null, name: null }, NOW)).rejects.toMatchObject(
			refusal('gift_card_already_stopped'),
		);
		const noQueue = giftCardHarness({ queue: false });
		const { card } = await issued(noQueue);
		await noQueue.service.block(card.id, 'Lost', { id: null, name: null }, NOW);
		await noQueue.store.saveCard({
			...((await noQueue.store.getCard(card.id)) as GiftCard),
			blocked: null,
			refundedAt: 'x',
		});
		await expect(noQueue.service.block(card.id, 'Again', { id: null, name: null }, NOW)).rejects.toMatchObject(
			refusal('gift_card_already_stopped'),
		);
	});

	it('undoes a sale within 7 days while nobody added the card', async () => {
		const made = giftCardHarness();
		const { card } = await issued(made);
		const done = await made.service.undoSale(card.id, { id: 'adm_1', name: null }, tx, LATER(60));
		expect(done).toMatchObject({ status: 'refunded', leftINR: 0 });
		expect(made.books.giftCardSaleUndone).toHaveBeenCalled();
		expect(made.store.entries.at(-1)).toMatchObject({
			kind: 'refunded_to_buyer',
			amountINR: -5_000,
			voucherNumber: 'JV/26-27/000002',
		});
		expect(made.orders.get('ord_1')?.giftCards?.[0]?.refundedAt).toBe(LATER(60).toISOString());
		await expect(made.service.undoSale(card.id, { id: null, name: null }, tx, LATER(60))).rejects.toMatchObject(
			refusal('gift_card_refund_not_allowed'),
		);
		const noVoucher = giftCardHarness({
			queue: false,
			orders: [giftOrder({ giftCards: [orderCard({ lineId: 'x' })], buyer: undefined })],
		});
		const { card: second } = await issued(noVoucher);
		noVoucher.books.giftCardSaleUndone.mockResolvedValueOnce(null as never);
		await noVoucher.store.saveCard({
			...((await noVoucher.store.getCard(second.id)) as GiftCard),
			orderNumber: null,
			boughtBy: null,
			orderId: 'ord_1',
		});
		await noVoucher.service.undoSale(second.id, { id: null, name: null }, tx, NOW);
		expect(noVoucher.store.entries.at(-1)).toMatchObject({ document: null, voucherNumber: null, party: null });
		// Another card on the same order stays as it is.
		const pair = giftCardHarness({
			orders: [giftOrder({ giftCards: [orderCard({ lineId: 'a' }), orderCard({ lineId: 'b' })] })],
		});
		const [one] = (await pair.service.issueForOrder('ord_1', NOW)) as [GiftCard];
		await pair.service.undoSale(one.id, { id: null, name: null }, tx, NOW);
		expect(pair.orders.get('ord_1')?.giftCards?.map((l) => !!l.refundedAt)).toEqual([true, false]);
		// An order whose cards list went missing still records the undo.
		const bare = giftCardHarness({ queue: false });
		const { card: third } = await issued(bare);
		bare.orders.set('ord_1', { ...(bare.orders.get('ord_1') as Order), giftCards: undefined });
		await bare.service.undoSale(third.id, { id: null, name: null }, tx, NOW);
		expect(bare.orders.get('ord_1')?.giftCards).toEqual([]);
	});

	it('ends a promotional card today or later, by India’s day, and at most 36 months on', async () => {
		const { service, store } = giftCardHarness();
		const issue = (expiresOn: string, now: string) =>
			refusedDay(
				service.issuePromotional(
					{ amountINR: 500, reason: 'Puja offer', customerId: null, recipientName: '', expiresOn },
					{ id: null, name: null },
					new Date(now),
				),
			);
		// Half past midnight on 2 December in India, still the evening before in UTC.
		expect(await issue('2026-12-01', '2026-12-01T19:00:00.000Z')).toEqual({
			code: 'gift_card_expiry_past',
			path: 'expiresOn',
			field: 'giftCard.expiresOn',
			sent: '2026-12-01',
			first: '2026-12-02',
			last: '2029-12-02',
		});
		// The day after the last one; at 23:59 the evening before, the last one itself was still a day too far.
		const late = { code: 'date_beyond_own_limit', path: 'expiresOn', field: 'giftCard.expiresOn' };
		expect(await issue('2029-12-03', '2026-12-01T19:00:00.000Z')).toMatchObject({
			...late,
			sent: '2029-12-03',
			last: '2029-12-02',
		});
		expect(await issue('2029-12-02', '2026-12-01T18:29:00.000Z')).toMatchObject({ ...late, last: '2029-12-01' });
		expect(store.cards.size).toBe(0);
		expect(await issue('2026-12-02', '2026-12-01T19:00:00.000Z')).toBe('taken');
		expect(await issue('2029-12-02', '2026-12-01T18:31:00.000Z')).toBe('taken');
	});

	it('issues a promotional card with its reason, to an account or as a code to hand out', async () => {
		const made = giftCardHarness();
		await expect(
			made.service.issuePromotional(
				{ amountINR: 500, reason: 'Old date', customerId: null, recipientName: '', expiresOn: '2026-12-01' },
				{ id: null, name: null },
				NOW,
			),
		).rejects.toMatchObject(refusal('gift_card_expiry_past'));
		await expect(
			made.service.issuePromotional(
				{ amountINR: 500, reason: 'Nobody', customerId: 'cus_9', recipientName: '', expiresOn: '2027-01-01' },
				{ id: null, name: null },
				NOW,
			),
		).rejects.toMatchObject(refusal('customer_not_found'));
		const toHolder = await made.service.issuePromotional(
			{
				amountINR: 500,
				reason: 'Loyal customer',
				customerId: 'cus_2',
				recipientName: '',
				expiresOn: '2027-01-01',
			},
			{ id: 'adm_1', name: null },
			NOW,
		);
		expect(toHolder.card).toMatchObject({
			kind: 'promotional',
			status: 'active',
			heldBy: { customerId: 'cus_2', name: 'Meera Sharma' },
			recipientName: 'Meera Sharma',
			promo: { reason: 'Loyal customer', issuedByName: 'Owner Name' },
		});
		expect(made.books.giftCardSold).not.toHaveBeenCalled();
		const handOut = await made.service.issuePromotional(
			{
				amountINR: 1_000,
				reason: 'Stall prize',
				customerId: null,
				recipientName: 'Winner',
				expiresOn: '2027-01-01',
			},
			{ id: null, name: 'Desk' },
			NOW,
		);
		expect(handOut.code).toHaveLength(16);
		// The save that issued it, sent again after its answer got lost: the same card, and its code with it.
		expect(await made.service.promotional(handOut.card.id)).toEqual(handOut);
		await expect(made.service.promotional('gc_9')).rejects.toMatchObject(refusal('gift_card_not_found'));
		vi.spyOn(made.store, 'sealedCode').mockResolvedValueOnce(null);
		expect((await made.service.promotional(handOut.card.id)).code).toBe('');
		expect(handOut.card).toMatchObject({
			status: 'not_added',
			recipientName: 'Winner',
			promo: { issuedByName: 'Desk' },
		});
		const anonymous = await made.service.issuePromotional(
			{ amountINR: 100, reason: 'Desk test', customerId: null, recipientName: '', expiresOn: '2027-01-01' },
			{ id: null, name: null },
			NOW,
		);
		expect(anonymous.card.promo?.issuedByName).toBe('');
		made.customers.set('cus_3', { id: 'cus_3', displayName: null });
		const noName = await made.service.issuePromotional(
			{ amountINR: 100, reason: 'No name yet', customerId: 'cus_3', recipientName: '', expiresOn: '2027-01-01' },
			{ id: null, name: null },
			NOW,
		);
		expect(noName.card).toMatchObject({ recipientName: '', heldBy: { name: '' } });
	});
});

describe('the round: issue, send, lapse, remind, bring chips up to date', () => {
	it('lapses lots past their day into income, one journal per day, promotional money left out', async () => {
		const { made, card, promo } = await holding();
		await made.store.insertLot(lot({ id: 'lot_empty', cardId: card.id, leftINR: 0, expiresOn: '2027-01-10' }));
		// The round of 11 Jan: the loaded lot (10 Jan) lapses; the promotional one is still open.
		const round = await made.service.sweep(new Date('2027-01-11T00:00:00.000Z'));
		expect(round.lapsed).toBe(1);
		expect(made.books.giftCardsLapsed).toHaveBeenCalledWith('2027-01-10', 200_000, { id: 'led_gc' }, tx);
		const lapsed = made.store.entries.find((e) => e.kind === 'expired');
		expect(lapsed).toMatchObject({ amountINR: -2_000, at: '2027-01-10T18:29:59.999Z', customerId: 'cus_1' });
		// The promotional lot past its day: no journal (no money owed); a lot nobody holds lapses too.
		made.books.giftCardsLapsed.mockClear();
		made.store.lots.set(
			'lot_loose',
			lot({
				id: 'lot_loose',
				cardId: promo.card.id,
				customerId: null,
				kind: 'promotional',
				expiresOn: '2027-03-31',
			}),
		);
		const late = await made.service.sweep(new Date('2027-04-01T00:00:00.000Z'));
		expect(late.lapsed).toBe(2);
		expect(made.books.giftCardsLapsed).not.toHaveBeenCalled();
		expect(made.store.entries.at(-1)).toMatchObject({ customerId: null, balanceINR: 0, promotional: true });
		// Money given back to a lot that has lapsed lapses again: a line and a journal of its own.
		const again = await holding();
		await again.made.service.sweep(new Date('2027-01-11T00:00:00.000Z'));
		const [past] = [...again.made.store.lots.values()].filter((row) => row.expiresOn === '2027-01-10');
		for (const back of [300, 200]) {
			await again.made.store.giveToLot(past?.id as string, back * 100);
			expect((await again.made.service.sweep(new Date('2027-01-11T00:05:00.000Z'))).lapsed).toBe(1);
			expect(again.made.books.giftCardsLapsed).toHaveBeenLastCalledWith(
				'2027-01-10',
				back * 100,
				{ id: 'led_gc' },
				tx,
			);
		}
		const lines = again.made.store.entries.filter((entry) => entry.kind === 'expired');
		expect(lines.map((entry) => [entry.key, entry.amountINR])).toEqual([
			[`lot:${past?.id}:expired`, -2_000],
			[`lot:${past?.id}:expired:2`, -300],
			[`lot:${past?.id}:expired:3`, -200],
		]);
		// A lot another round emptied meanwhile is passed over.
		const raced = await holding();
		const due = await raced.made.store.lapseDue('2027-01-11');
		raced.made.store.lapseDue = async () => due.map((l) => ({ ...l }));
		for (const row of due) raced.made.store.lots.set(row.id, { ...row, leftINR: 0 });
		expect((await raced.made.service.sweep(new Date('2027-01-11T00:00:00.000Z'))).lapsed).toBe(0);
	});

	it('reminds a holder 30 and 7 days before, once, and only with someone to tell', async () => {
		const { made, card } = await holding();
		const first = await made.service.sweep(new Date('2026-12-11T00:00:00.000Z'));
		expect(first.reminded).toBe(1);
		expect(made.notices.remind).toHaveBeenCalledWith(
			expect.objectContaining({ id: card.id }),
			expect.objectContaining({ expiresOn: '2027-01-10' }),
			expect.objectContaining({ id: 'cus_1' }),
			{ round: 30, days: 30 },
		);
		expect((await made.service.sweep(new Date('2026-12-11T00:00:00.000Z'))).reminded).toBe(0);
		// Before its day; a stopped card; a holder the shop no longer knows; a lot of a card gone; no one to send.
		const quiet = await holding();
		expect((await quiet.made.service.sweep(new Date('2026-12-10T00:00:00.000Z'))).reminded).toBe(0);
		await quiet.made.store.saveCard({
			...((await quiet.made.store.getCard(quiet.card.id)) as GiftCard),
			blocked: { at: 'x', by: null, reason: 'r' },
		});
		expect((await quiet.made.service.sweep(new Date('2026-12-11T00:00:00.000Z'))).reminded).toBe(0);
		const unknown = await holding();
		unknown.made.customers.delete('cus_1');
		expect((await unknown.made.service.sweep(new Date('2026-12-11T00:00:00.000Z'))).reminded).toBe(0);
		const orphan = await holding();
		orphan.made.store.lots.set('lot_orphan', lot({ id: 'lot_orphan', cardId: 'gc_gone', expiresOn: '2027-01-10' }));
		orphan.made.store.cards.delete(orphan.card.id);
		expect((await orphan.made.service.sweep(new Date('2026-12-11T00:00:00.000Z'))).reminded).toBe(0);
		const mute = giftCardHarness({ notices: false });
		await mute.store.insertCard({ ...(card as GiftCard), id: 'gc_m' }, { codeHash: 'hm', codeSealed: 's' });
		await mute.store.insertLot(lot({ id: 'lot_m', cardId: 'gc_m', expiresOn: '2027-01-10' }));
		expect((await mute.service.sweep(new Date('2026-12-11T00:00:00.000Z'))).reminded).toBe(0);
	});

	it('sends a reminder whose day was missed, and says how many days are left', async () => {
		const { made } = await holding();
		// The round did not run on 11 Dec: the 30-day reminder goes on the 14th.
		expect((await made.service.sweep(new Date('2026-12-14T00:00:00.000Z'))).reminded).toBe(1);
		expect(made.notices.remind.mock.calls.at(-1)?.at(-1)).toEqual({ round: 30, days: 27 });
		expect((await made.service.sweep(new Date('2026-12-15T00:00:00.000Z'))).reminded).toBe(0);
		expect((await made.service.sweep(new Date('2027-01-05T00:00:00.000Z'))).reminded).toBe(1);
		expect(made.notices.remind.mock.calls.at(-1)?.at(-1)).toEqual({ round: 7, days: 5 });
	});

	it('marks a reminder only when it went; one that could not go keeps why and is tried once a day', async () => {
		const { made } = await holding();
		const [first] = [...made.store.lots.values()];
		made.notices.remind.mockResolvedValueOnce('switched_off');
		expect((await made.service.sweep(new Date('2026-12-11T00:00:00.000Z'))).reminded).toBe(0);
		expect(first).toMatchObject({
			reminded: [],
			reminderHeld: { days: 30, on: '2026-12-11', reason: 'switched_off' },
		});
		await made.service.sweep(new Date('2026-12-11T06:00:00.000Z'));
		expect(made.notices.remind).toHaveBeenCalledTimes(1);
		expect((await made.service.sweep(new Date('2026-12-12T00:00:00.000Z'))).reminded).toBe(1);
		expect(first).toMatchObject({ reminded: [30], reminderHeld: null });
	});

	it('leaves out the 30-day reminder of money added after its day; the 7-day one still goes', async () => {
		const made = giftCardHarness();
		const { card } = await issued(made);
		await made.store.insertLot(lot({ cardId: card.id, addedOn: '2026-12-13', expiresOn: '2027-01-10' }));
		expect((await made.service.sweep(new Date('2026-12-14T00:00:00.000Z'))).reminded).toBe(0);
		expect(made.notices.remind).not.toHaveBeenCalled();
		expect((await made.service.sweep(new Date('2027-01-03T00:00:00.000Z'))).reminded).toBe(1);
		expect(made.notices.remind.mock.calls.at(-1)?.at(-1)).toEqual({ round: 7, days: 7 });
	});

	it('reminds every lot due, however many there are', async () => {
		const { made, card } = await holding();
		for (let n = 0; n < 450; n += 1)
			made.store.lots.set(`lot_${n}`, lot({ id: `lot_${n}`, cardId: card.id, expiresOn: '2027-01-10' }));
		expect((await made.service.sweep(new Date('2026-12-11T00:00:00.000Z'))).reminded).toBe(451);
	});

	it('issues cards for orders paid elsewhere and brings stale chips up to date; works without the issue query', async () => {
		const made = giftCardHarness({ orders: [giftOrder({ status: 'processing', lines: [{} as never] })] });
		const round = await made.service.sweep(NOW);
		expect(round.issued).toBe(1);
		const [card] = await made.store.cardsForOrder('ord_1');
		await made.store.saveCard({ ...(card as GiftCard), status: 'active', nextExpiresOn: '2026-01-01' });
		await made.service.sweep(NOW);
		expect((await made.store.getCard((card as GiftCard).id))?.nextExpiresOn).toBe('2027-12-07');
		const older = giftCardHarness({ issueSweep: false });
		expect((await older.service.sweep(NOW)).issued).toBe(0);
	});
});

describe('a card a code finds under the previous key', () => {
	it('tries every hash the code may be stored under', async () => {
		const made = giftCardHarness();
		const { card, code } = await issued(made);
		const row = made.store.cards.get(card.id) as { secret: { codeHash: string } };
		row.secret.codeHash = 'stored-under-an-older-key';
		const candidates = vi.spyOn(made.codes, 'candidates').mockReturnValue(['nothing', 'stored-under-an-older-key']);
		await made.service.add('cus_1', { code }, NOW);
		expect(candidates).toHaveBeenCalled();
	});
});
