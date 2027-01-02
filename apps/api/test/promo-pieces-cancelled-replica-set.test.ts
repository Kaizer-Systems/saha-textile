import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoCreditNoteRepository,
	MongoGiftCardRepository,
	OrderModel,
	StockOutNoteModel,
} from '@saha-textile/adapters-db-mongo';
import { CouponWrite, type CreditNote, type Order } from '@saha-textile/contracts';
import { addDays, financialYearOfDay, istDay } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { ReturnsService } from '../src/returns/returns.service';
import { canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { bootForDiscounts, discountShop, type DiscountShop } from './accuracy/discount-shop';

/**
 * B10-PROMO: pieces cancelled after a first parcel has left give their share of the order's promotional gift card money
 * back with the cancel, whether a tax invoice holds them or not, on the whole API and a real replica set. The share was
 * given with the refund of their credit note, measured on an order that no longer held them: cancelling one of two equal
 * pieces gave back what was used for both.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/promo-pieces-cancelled-replica-set.test.ts
 */
const DATABASE = 'saha_textile_promo_pieces_cancelled_test';
const GOODS = {
	p_saree: { priceINR: 2_500, stands: { in: 'store', costINR: 900 } },
	p_shawl: { priceINR: 2_500, stands: { in: 'barasat', costINR: 900 } },
} as const;
const USED = 1_700;
/** These orders are paid from the wallet, so their refunds go back there. */
const TO_WALLET = { how: 'wallet', buyerAsked: null } as const;

describe.skipIf(!canRun())('the promotional share of cancelled pieces', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: DiscountShop;
	const returns = () => service(app, ReturnsService);

	beforeAll(async () => {
		app = await bootForDiscounts(DATABASE);
		shop = await discountShop(app, financialYearOfDay(istDay(new Date()), 4).from, GOODS);
	}, 240_000);
	beforeEach(() => shop.anotherShopper());
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});
	afterAll(async () => {
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	/**
	 * An order paid with ₹1,700 of a promotional card and the rest from the wallet. The store's pieces are on their tax
	 * invoice, and one of its sarees has left: `line` is theirs. A coupon takes `offINR` off the goods first. An order with
	 * a shawl is one packed before places listed their pieces on stock-out notes: only such an order leaves with a line on
	 * no tax invoice, every other waits until each of its lines is on one or left out.
	 */
	const oneLeft = async (
		pieces: Record<string, number>,
		days?: number,
		coupon?: { code: string; offINR: number },
	) => {
		await shop.promotional(USED, days);
		const count = Object.values(pieces).reduce((sum, quantity) => sum + quantity, 0);
		await shop.inWallet(count * 2_500 - (coupon?.offINR ?? 0) - USED);
		const { id, lines } = await shop.bought(pieces, {
			useGiftCards: true,
			useWallet: true,
			couponCodes: coupon ? [coupon.code] : [],
		});
		const line = (product: string) => lines.find((row) => row.productId === product)?.lineId as string;
		await shop.invoiced(id, [shop.store]);
		if (pieces.p_shawl) {
			const { deletedCount } = await StockOutNoteModel.deleteOne({ orderId: id, locationId: shop.barasat });
			expect(deletedCount).toBe(1);
			await OrderModel.updateOne({ _id: id }, { $set: { status: 'packed' } });
		}
		await shop.sent(id, { pieces: [{ lineId: line('p_saree'), quantity: 1 }] });
		return { id, line };
	};
	const noteOf = async (id: string): Promise<CreditNote> => {
		const [note, ...others] = await new MongoCreditNoteRepository().listForOrder(id);
		expect(others).toEqual([]);
		return note as CreditNote;
	};
	/** The give-backs that stand, as the order keeps them; its draw and the card's own balances say the same. */
	const given = async (id: string) => {
		const order: Order = await shop.stored(id);
		const [draw] = order.giftCardDiscounts ?? [];
		const standing = (order.promoBacks ?? []).filter((back) => !back.undoneAt);
		const sum = Math.round(standing.reduce((total, back) => total + back.amountINR * 100, 0)) / 100;
		expect(draw).toMatchObject({ amountINR: USED, refundedINR: sum });
		// Whatever was cancelled, returned and undone: never more than was used.
		expect(sum).toBeLessThanOrEqual(USED);
		const lots = (await new MongoGiftCardRepository().lotsOfCard(draw?.cardId as string)).filter(
			(lot) => lot.source.orderId === id,
		);
		for (const back of standing.filter((row) => row.lotId))
			expect(lots.find((lot) => lot.id === back.lotId)?.amountINR).toBe(back.amountINR);
		return standing.map(({ amountINR, reason, document }) => [amountINR, reason, document?.type]);
	};
	const refunded = (note: Pick<CreditNote, 'id'>) => returns().refund(note.id, TO_WALLET, OWNER_ID);
	const undone = (note: Pick<CreditNote, 'id'>) =>
		returns().undoRefund(
			note.id,
			{ how: 'never_left', on: null, ledgerId: null, reference: '', reason: 'Sent to the wrong wallet' },
			OWNER_ID,
		);

	it('one of two equal pieces gives half, once: its refund and that refund’s undo change nothing, the other gives the rest', async () => {
		const { id, line } = await oneLeft({ p_saree: 2 });
		await shop.cancelled(id, [{ lineId: line('p_saree'), quantity: 1 }]);
		const note = await noteOf(id);
		expect(note).toMatchObject({ kind: 'not_sent', status: 'issued', totalINR: 1_650 });
		const first = [850, 'pieces_cancelled', 'creditNote'];
		expect(await given(id)).toEqual([first]);
		const [back] = (await shop.stored(id)).promoBacks ?? [];
		expect(back).toMatchObject({ valueINR: 850, document: { id: note.id, number: note.number } });

		await refunded(note);
		expect(await given(id)).toEqual([first]);
		await undone(note);
		expect(await given(id)).toEqual([first]);
		await refunded(note);
		expect(await given(id)).toEqual([first]);

		await shop.delivered(id);
		const other = await shop.credited(await shop.cameBack(id, [{ lineId: line('p_saree'), quantity: 1 }]));
		expect(await given(id)).toEqual([first]);
		await refunded(other);
		expect(await given(id)).toEqual([first, [850, 'credit_note', 'creditNote']]);
	});

	it('of three pieces, one on a tax invoice and one not yet: each gives its third, and the last one what is left', async () => {
		const { id, line } = await oneLeft({ p_saree: 2, p_shawl: 1 });
		await shop.cancelled(id, [{ lineId: line('p_saree'), quantity: 1 }]);
		await shop.cancelled(id, [{ lineId: line('p_shawl'), quantity: 1 }]);
		await refunded(await noteOf(id));
		const both = await given(id);
		expect(both.map(([, ...why]) => why)).toEqual([
			['pieces_cancelled', 'creditNote'],
			['pieces_cancelled', 'order'],
		]);
		for (const [amount] of both) expect(amount).toBeCloseTo(USED / 3, 1);
		await shop.delivered(id);
		await refunded(await shop.credited(await shop.cameBack(id, [{ lineId: line('p_saree'), quantity: 1 }])));
		const all = await given(id);
		expect(all).toHaveLength(3);
		expect(all.reduce((sum, [amount]) => sum + Math.round(Number(amount) * 100), 0)).toBe(USED * 100);
	});

	it('a coupon on some of the goods, the rest paid: each piece gives what the promotion paid of it, whatever goes first', async () => {
		await service(app, CouponsService).create(
			CouponWrite.parse({
				code: 'HALFSAREE',
				title: 'Half off the sarees',
				kind: 'percentOff',
				value: 50,
				scope: { kind: 'products', productIds: ['p_saree'] },
				usesPerCustomer: null,
			}),
			OWNER_ID,
		);
		// After the coupon the two sarees cost ₹2,500, as the shawl does: half of the ₹1,700 each.
		const { id, line } = await oneLeft({ p_saree: 2, p_shawl: 1 }, undefined, { code: 'HALFSAREE', offINR: 2_500 });
		const figures = async () => {
			const { lines } = await shop.stored(id);
			return lines.map(({ productId, quantity, couponINR, promoINR }) => [
				productId,
				quantity,
				couponINR,
				promoINR,
			]);
		};
		expect(await figures()).toEqual([
			['p_saree', 2, 3_350, 850],
			['p_shawl', 1, 850, 850],
		]);
		await shop.cancelled(id, [{ lineId: line('p_saree'), quantity: 1 }]);
		// What is left of the line keeps its own part of both.
		expect(await figures()).toEqual([
			['p_saree', 1, 1_675, 425],
			['p_shawl', 1, 850, 850],
		]);
		await shop.cancelled(id, [{ lineId: line('p_shawl'), quantity: 1 }]);
		await shop.delivered(id);
		await refunded(await shop.credited(await shop.cameBack(id, [{ lineId: line('p_saree'), quantity: 1 }])));
		expect((await given(id)).map(([amount]) => amount)).toEqual([425, 850, 425]);
	});

	it('an order from before its lines said what the promotion paid of them is measured by what the pieces cost', async () => {
		const { id, line } = await oneLeft({ p_saree: 2 });
		await OrderModel.updateOne({ _id: id }, { $unset: { 'lines.$[].promoINR': 1 } });
		await shop.cancelled(id, [{ lineId: line('p_saree'), quantity: 1 }]);
		expect((await shop.stored(id)).promoBacks).toMatchObject([{ amountINR: 850, valueINR: 1_650 }]);
		await shop.delivered(id);
		await refunded(await shop.credited(await shop.cameBack(id, [{ lineId: line('p_saree'), quantity: 1 }])));
		expect((await given(id)).map(([amount]) => amount)).toEqual([850, 850]);
	});

	it('both in one cancel, pressed twice at the same moment: one cancel, each piece’s share once', async () => {
		const { id, line } = await oneLeft({ p_saree: 2, p_shawl: 1 });
		const { revision } = await shop.stored(id);
		const press = () =>
			shop.cancelled(
				id,
				[
					{ lineId: line('p_saree'), quantity: 1 },
					{ lineId: line('p_shawl'), quantity: 1 },
				],
				revision,
			);
		const pressed = await Promise.allSettled([press(), press()]);
		expect(pressed.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		await noteOf(id);
		const standing = await given(id);
		expect(standing.map(([, , type]) => type)).toEqual(['order', 'creditNote']);
		for (const [amount] of standing) expect(amount).toBeCloseTo(USED / 3, 1);
	});

	it('a cancel that stops while the share goes back leaves everything as it was', async () => {
		const { id, line } = await oneLeft({ p_saree: 2, p_shawl: 1 });
		const before = await shop.stored(id);
		const gifts = service(app, GiftCardsService);
		const give = gifts.givePromoBack.bind(gifts);
		const gives = vi
			.spyOn(gifts, 'givePromoBack')
			.mockImplementationOnce(give)
			.mockRejectedValueOnce(new Error('the server stops here'));
		await expect(
			shop.cancelled(id, [
				{ lineId: line('p_saree'), quantity: 1 },
				{ lineId: line('p_shawl'), quantity: 1 },
			]),
		).rejects.toThrow('the server stops here');
		expect(gives).toHaveBeenCalledTimes(2);
		expect(await shop.stored(id)).toEqual(before);
		expect(await new MongoCreditNoteRepository().listForOrder(id)).toEqual([]);
		expect(await given(id)).toEqual([]);
	});

	it('a debit note takes back exactly that share, and the other piece never gets it', async () => {
		const { id, line } = await oneLeft({ p_saree: 2 });
		await shop.cancelled(id, [{ lineId: line('p_saree'), quantity: 1 }]);
		const note = await noteOf(id);
		await refunded(note);
		await undone(note);
		await refunded(note);
		await returns().debitNote(note.id, { reason: 'The buyer took the piece after all' }, OWNER_ID);
		expect(await given(id)).toEqual([]);
		await shop.delivered(id);
		await refunded(await shop.credited(await shop.cameBack(id, [{ lineId: line('p_saree'), quantity: 1 }])));
		expect(await given(id)).toEqual([[850, 'credit_note', 'creditNote']]);
	});

	it('a promotion that ends between the two: the first piece’s share is usable, the second’s is kept as ended', async () => {
		const { id, line } = await oneLeft({ p_saree: 2 }, 2);
		await shop.cancelled(id, [{ lineId: line('p_saree'), quantity: 1 }]);
		await shop.delivered(id);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${addDays(istDay(new Date()), 3)}T06:00:00.000Z`));
		await refunded(await shop.credited(await shop.cameBack(id, [{ lineId: line('p_saree'), quantity: 1 }])));
		const backs = (await shop.stored(id)).promoBacks ?? [];
		expect(backs.map(({ amountINR, ended, lotId }) => [amountINR, ended, !!lotId])).toEqual([
			[850, false, true],
			[850, true, false],
		]);
		await given(id);
	});
});
