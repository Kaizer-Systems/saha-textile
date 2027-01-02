import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CouponUseModel,
	getMongoose,
	MongoAdminOrderRepository,
	MongoCreditNoteRepository,
	MongoShipmentRepository,
	StockHoldModel,
} from '@saha-textile/adapters-db-mongo';
import {
	CancelAndRefundWrite,
	type CheckoutRequest,
	CouponWrite,
	CreditNote,
	GstReturnPrepare,
	LostParcelWrite,
	type Order,
	type ReturnOutcome,
	ShipsFromWrite,
} from '@saha-textile/contracts';
import { addDays, financialYearOfDay, istDay } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GstReturnsService } from '../src/gst/gst-returns.service';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { ReturnsService } from '../src/returns/returns.service';
import { OrderShipsFromService } from '../src/routing/order-ships-from.service';
import { canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { ACTOR, bootForDiscounts, discountShop, type DiscountShop } from './accuracy/discount-shop';
import { nothingOfItStays } from './accuracy/line-with-step';

/**
 * Goods a coupon or promotional gift card money paid in full, given back, on the whole API and a real replica set. They
 * stand on their tax invoice at ₹0, so their credit note is for ₹0: the pieces and their cost come back, the return is
 * closed, the promotional money goes back with the note itself, and nothing is posted to the customer or the tax
 * ledgers. They were refused before, as nothing to credit, and stayed out of stock with their return open.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/zero-credit-note-replica-set.test.ts
 */
const DATABASE = 'saha_textile_zero_credit_note_test';
/** The blouse is made to order, so nothing says what it cost. */
const GOODS = {
	p_saree: { priceINR: 2_000, stands: { in: 'store', costINR: 600 } },
	p_stole: { priceINR: 1_000, stands: { in: 'store', costINR: 300 } },
	p_shawl: { priceINR: 1_500, stands: { in: 'barasat', costINR: 400 } },
	p_blouse: { priceINR: 1_200, stands: null },
} as const;
const PROMOTIONAL = { useGiftCards: true } as const;
const COUPON = { couponCodes: ['ALLOFIT'] };

describe.skipIf(!canRun())('the credit note of goods a discount paid in full', { timeout: 120_000 }, () => {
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

	const lineOf = (order: Order, product: string) =>
		order.lines.find((line) => line.productId === product)?.lineId as string;
	/** Bought, invoiced by each place and sent in a parcel from each, or from one place for a piece nothing places. */
	const sent = async (pieces: Record<string, number>, pay: Partial<CheckoutRequest>, from?: string) => {
		const order = await shop.bought(pieces, pay);
		if (from)
			await service(app, OrderShipsFromService).assign(
				order.id,
				ShipsFromWrite.parse({ locationId: from, revision: order.revision }),
				owner,
			);
		for (const lineIds of await shop.invoiced(order.id)) await shop.sent(order.id, { lineIds });
		return order;
	};
	const delivered = async (...input: Parameters<typeof sent>) => {
		const order = await sent(...input);
		await shop.delivered(order.id);
		return order;
	};
	/** One piece of each of these, back and checked: their return. */
	const back = (order: Order, products: string[], outcome?: ReturnOutcome) =>
		shop.cameBack(
			order.id,
			products.map((product) => ({ lineId: lineOf(order, product), quantity: 1 })),
			outcome,
		);
	const statusOf = async (returnId: string) => (await returns().getReturn(returnId)).status;
	/** The order's promotional give-backs that stand, and what its draws say came back. */
	const given = async (id: string) => {
		const { promoBacks = [], giftCardDiscounts = [] } = await shop.stored(id);
		const standing = promoBacks.filter((row) => !row.undoneAt);
		const sum = standing.reduce((total, row) => total + row.amountINR, 0);
		expect(giftCardDiscounts.reduce((total, draw) => total + draw.refundedINR, 0)).toBe(sum);
		return standing.map(({ amountINR, reason, ended }) => [amountINR, reason, ended ? 'ended' : 'usable']);
	};
	/** What a step moves in the books, by ledger, in rupees. */
	const moves = async (step: () => Promise<unknown>) => {
		const before = await shop.trial();
		await step();
		const after = await shop.trial();
		return Object.fromEntries(
			[...new Set([...Object.keys(before), ...Object.keys(after)])]
				.map((name) => [name, ((after[name] ?? 0) - (before[name] ?? 0)) / 100] as const)
				.filter(([, rupees]) => rupees !== 0),
		);
	};
	const sarees = () => shop.onHand('p_saree', shop.store);

	it('promotional money paid it: the piece, its cost and the promotional money come back, once', async () => {
		await shop.promotional(2_000);
		const order = await delivered({ p_saree: 1 }, PROMOTIONAL);
		const before = (await sarees()) as number;
		const returnId = await back(order, ['p_saree']);
		const draft = await returns().fromReturn(returnId, OWNER_ID);
		const issue = () => returns().issue(draft.id, draft.version, OWNER_ID);
		// The server stops as the promotional money is written on the order: none of the note is there.
		await nothingOfItStays([MongoAdminOrderRepository.prototype, 'update'], issue);
		const moved = await moves(async () => {
			const pressed = await Promise.allSettled([issue(), issue()]);
			expect(pressed.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		});
		expect(moved).toEqual({ 'Stock in hand': 600, 'Cost of goods sold': -600 });
		const note = await returns().creditNote(draft.id);
		expect(note).toMatchObject({ status: 'issued', commercial: false, totalINR: 0, taxableINR: 0 });
		expect(note.number).toMatch(/\d+$/);
		expect(await sarees()).toBe(before + 1);
		expect(await statusOf(returnId)).toBe('refunded');
		expect(await given(order.id)).toEqual([[2_000, 'credit_note', 'usable']]);
		// The returned piece counts: it can't be asked back again.
		await expect(back(order, ['p_saree'])).rejects.toThrow('return_too_many');
		// There is no money to give back, and trying gives nothing twice.
		await expect(returns().refund(note.id, { how: 'gateway' }, OWNER_ID)).rejects.toThrow(
			'credit_note_refund_nothing_received',
		);
		expect(await given(order.id)).toHaveLength(1);
	});

	it('a coupon paid it: the same, and the coupon stays used', async () => {
		const order = await delivered({ p_saree: 1 }, COUPON);
		const uses = () => CouponUseModel.countDocuments({ orderId: order.id });
		expect(await uses()).toBe(1);
		const returnId = await back(order, ['p_saree']);
		const moved = await moves(async () =>
			expect(await shop.credited(returnId)).toMatchObject({ status: 'issued', totalINR: 0 }),
		);
		expect(moved).toEqual({ 'Stock in hand': 600, 'Cost of goods sold': -600 });
		expect(await statusOf(returnId)).toBe('refunded');
		expect(await uses()).toBe(1);
	});

	it('the delivery was paid in money: it stays paid', async () => {
		await shop.promotional(2_000);
		await shop.inWallet(100);
		await shop.delivery(100);
		const order = await delivered({ p_saree: 1 }, { ...PROMOTIONAL, useWallet: true });
		await shop.delivery(0);
		const returnId = await back(order, ['p_saree']);
		const moved = await moves(async () => expect((await shop.credited(returnId)).totalINR).toBe(0));
		expect(moved).toEqual({ 'Stock in hand': 600, 'Cost of goods sold': -600 });
		expect(await given(order.id)).toEqual([[2_000, 'credit_note', 'usable']]);
	});

	it('one of two lines gives its own part of the promotional money, the other one the rest', async () => {
		await shop.promotional(3_500);
		const order = await delivered({ p_saree: 1, p_shawl: 1 }, PROMOTIONAL);
		await shop.credited(await back(order, ['p_saree']));
		expect(await given(order.id)).toEqual([[2_000, 'credit_note', 'usable']]);
		await shop.credited(await back(order, ['p_shawl']));
		expect((await given(order.id)).map(([amount]) => amount)).toEqual([2_000, 1_500]);
	});

	it('a coupon paid one piece in full, promotional money the other: each gives back what it used, whichever comes first', async () => {
		await service(app, CouponsService).create(
			CouponWrite.parse({
				code: 'SAREEFREE',
				title: 'A saree with a shawl',
				kind: 'percentOff',
				value: 100,
				scope: { kind: 'products', productIds: ['p_saree'] },
				usesPerCustomer: null,
			}),
			OWNER_ID,
		);
		const both = async () => {
			await shop.promotional(1_500);
			const order = await delivered({ p_saree: 1, p_shawl: 1 }, { ...PROMOTIONAL, couponCodes: ['SAREEFREE'] });
			// The coupon figure holds both discounts, as the papers print them; the promotional part stands beside it.
			const figures = ['p_saree', 'p_shawl'].map((product) => {
				const line = order.lines.find((row) => row.productId === product);
				return [line?.couponINR, line?.promoINR];
			});
			expect(figures).toEqual([
				[2_000, 0],
				[1_500, 1_500],
			]);
			return order;
		};
		const order = await both();
		await shop.credited(await back(order, ['p_saree']));
		expect(await given(order.id)).toEqual([]);
		await shop.credited(await back(order, ['p_shawl']));
		expect(await given(order.id)).toEqual([[1_500, 'credit_note', 'usable']]);

		await shop.anotherShopper();
		const other = await both();
		await shop.credited(await back(other, ['p_shawl']));
		await shop.credited(await back(other, ['p_saree']));
		expect(await given(other.id)).toEqual([[1_500, 'credit_note', 'usable']]);
	});

	it('a piece of ₹0 and a paid one on one note: the paid one’s money, and both back in stock', async () => {
		await service(app, CouponsService).create(
			CouponWrite.parse({
				code: 'STOLEFREE',
				title: 'A stole with a saree',
				kind: 'percentOff',
				value: 100,
				scope: { kind: 'products', productIds: ['p_stole'] },
				usesPerCustomer: null,
			}),
			OWNER_ID,
		);
		await shop.inWallet(2_000);
		const order = await delivered({ p_saree: 1, p_stole: 1 }, { couponCodes: ['STOLEFREE'], useWallet: true });
		const stands = async () => [await sarees(), await shop.onHand('p_stole', shop.store)] as number[];
		const before = await stands();
		const returnId = await back(order, ['p_saree', 'p_stole']);
		const note = await shop.credited(returnId);
		expect(note.totalINR).toBe(2_000);
		expect(note.lines.filter((line) => !line.delivery).map((line) => line.totalINR)).toEqual([2_000, 0]);
		expect(await stands()).toEqual(before.map((pieces) => pieces + 1));
		// Money is due on it, so its return waits for the refund.
		expect(await statusOf(returnId)).toBe('credit_note');
		await returns().refund(note.id, { how: 'wallet', buyerAsked: null }, OWNER_ID);
		expect(await statusOf(returnId)).toBe('refunded');
	});

	it('the same piece on two notes, issued at the same moment: the second is refused by its pieces', async () => {
		await shop.promotional(2_000);
		const order = await delivered({ p_saree: 1 }, PROMOTIONAL);
		const before = (await sarees()) as number;
		const draft = await returns().fromReturn(await back(order, ['p_saree']), OWNER_ID);
		const notes = new MongoCreditNoteRepository();
		const again = async (id: string) => {
			await notes.insert(CreditNote.parse({ ...draft, id, returnId: null }));
			return returns().issue(id, draft.version, OWNER_ID);
		};
		const pressed = await Promise.allSettled([
			returns().issue(draft.id, draft.version, OWNER_ID),
			again('cn_second'),
		]);
		expect(pressed.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		const refused = pressed.find((press) => press.status === 'rejected');
		expect(String(refused?.reason)).toContain('too_many_pieces');
		await expect(again('cn_third')).rejects.toThrow('too_many_pieces');
		expect(await sarees()).toBe(before + 1);
		expect(await given(order.id)).toEqual([[2_000, 'credit_note', 'usable']]);
	});

	it('a parcel that came back, and one the courier lost', async () => {
		const parcelOf = async (order: Order) =>
			(await new MongoShipmentRepository().listByOrder(order.id))[0]?.id as string;
		await shop.promotional(2_000);
		const returned = await sent({ p_saree: 1 }, PROMOTIONAL);
		const before = (await sarees()) as number;
		const brought = await returns().undelivered(returned.id, await parcelOf(returned), OWNER_ID);
		expect(await returns().issue(brought.id, brought.version, OWNER_ID)).toMatchObject({
			kind: 'undelivered',
			totalINR: 0,
		});
		expect(await sarees()).toBe(before + 1);
		expect(await given(returned.id)).toEqual([[2_000, 'credit_note', 'usable']]);

		await shop.anotherShopper();
		await shop.promotional(2_000);
		const lost = await sent({ p_saree: 1 }, PROMOTIONAL);
		const draft = await returns().lostInTransit(
			lost.id,
			await parcelOf(lost),
			LostParcelWrite.parse({ cause: 'lost' }),
			OWNER_ID,
		);
		const moved = await moves(async () =>
			expect(await returns().issue(draft.id, draft.version, OWNER_ID)).toMatchObject({
				kind: 'lost_in_transit',
				totalINR: 0,
			}),
		);
		// The piece is gone for good: it stays out of stock, its cost stays spent, and the buyer owes and is owed nothing.
		expect(Object.keys(moved)).not.toContain('Stock in hand');
		expect(
			Object.keys(moved).filter((name) => /^(Sales|Output|Sundry debtors|Customer advances)/.test(name)),
		).toEqual([]);
		expect(await sarees()).toBe(before);
		expect(await given(lost.id)).toEqual([[2_000, 'credit_note', 'usable']]);
	});

	it('invoiced pieces cancelled before they left: the whole order, or those still waiting', async () => {
		await shop.promotional(2_000);
		const whole = await shop.bought({ p_saree: 1 }, PROMOTIONAL);
		const before = (await sarees()) as number;
		await shop.invoiced(whole.id);
		expect(await sarees()).toBe(before - 1);
		await service(app, RefundVouchersService).cancelAndRefund(
			whole.id,
			CancelAndRefundWrite.parse({
				cancel: { reason: 'customerAsked', note: null },
				comment: null,
				revision: (await shop.stored(whole.id)).revision,
				refund: { how: 'gateway' },
			}),
			ACTOR,
		);
		const notes = new MongoCreditNoteRepository();
		expect(await notes.listForOrder(whole.id)).toMatchObject([{ kind: 'not_sent', status: 'issued', totalINR: 0 }]);
		expect(await sarees()).toBe(before);
		expect(await given(whole.id)).toEqual([[2_000, 'order_cancelled', 'usable']]);

		await shop.anotherShopper();
		await shop.promotional(4_000);
		const part = await shop.bought({ p_saree: 2 }, PROMOTIONAL);
		await shop.invoiced(part.id);
		const one = { lineId: lineOf(part, 'p_saree'), quantity: 1 };
		await shop.sent(part.id, { pieces: [one] });
		await shop.cancelled(part.id, [one]);
		expect(await notes.listForOrder(part.id)).toMatchObject([{ kind: 'not_sent', status: 'issued', totalINR: 0 }]);
		expect(await sarees()).toBe(before - 1);
		expect(await given(part.id)).toEqual([[2_000, 'pieces_cancelled', 'usable']]);
		await shop.delivered(part.id);
		await shop.credited(await back(part, ['p_saree']));
		expect((await given(part.id)).map(([amount]) => amount)).toEqual([2_000, 2_000]);
	});

	it('a damaged piece goes on hold; the debit note and the cancel each undo all of it', async () => {
		await shop.promotional(2_000);
		const order = await delivered({ p_saree: 1 }, PROMOTIONAL);
		const before = (await sarees()) as number;
		const returnId = await back(order, ['p_saree'], 'damaged');
		const note = await shop.credited(returnId);
		const hold = (of: CreditNote) => StockHoldModel.findById(of.lines[0]?.holdId).lean();
		expect(await hold(note)).toMatchObject({ status: 'open', quantity: 1, reason: 'damaged' });
		expect(await sarees()).toBe(before + 1);

		const undone = { 'Stock in hand': -600, 'Cost of goods sold': 600 };
		const reason = 'The piece was never ours';
		expect(await moves(() => returns().debitNote(note.id, { reason }, OWNER_ID))).toEqual(undone);
		expect(await hold(note)).toMatchObject({ status: 'released' });
		expect([await sarees(), await statusOf(returnId), await given(order.id)]).toEqual([before, 'checked', []]);

		const second = await shop.credited(returnId);
		expect(await given(order.id)).toEqual([[2_000, 'credit_note', 'usable']]);
		expect(await moves(() => returns().cancel(second.id, { reason }, owner))).toEqual(undone);
		expect([await sarees(), await statusOf(returnId), await given(order.id)]).toEqual([before, 'checked', []]);
	});

	it('a cost not known: the note and its debit note stand without an entry', async () => {
		const order = await delivered({ p_blouse: 1 }, COUPON, shop.store);
		const returnId = await back(order, ['p_blouse']);
		let note!: CreditNote;
		expect(await moves(async () => (note = await shop.credited(returnId)))).toEqual({});
		expect(note).toMatchObject({ status: 'issued', totalINR: 0, voucherId: null });
		const debit = await returns().debitNote(note.id, { reason: 'The buyer kept it after all' }, OWNER_ID);
		expect(debit).toMatchObject({ totalINR: 0, voucherId: null });
		expect(await statusOf(returnId)).toBe('checked');
	});

	it('the month’s GST return takes the notes without a question', async () => {
		const draft = await service(app, GstReturnsService).prepare(
			GstReturnPrepare.parse({
				gstRegistrationId: 'gst_one',
				returnType: 'GSTR-1',
				month: istDay(new Date()).slice(0, 7),
			}),
			owner,
		);
		expect(draft.problems).toEqual([]);
	});

	// The cases below are on later days, so they come last.
	it('the promotion ended meanwhile: its money is kept as ended, and nothing usable comes back', async () => {
		await shop.promotional(2_000, 2);
		const order = await delivered({ p_saree: 1 }, PROMOTIONAL);
		const returnId = await back(order, ['p_saree']);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${addDays(istDay(new Date()), 3)}T06:00:00.000Z`));
		await shop.credited(returnId);
		expect(await given(order.id)).toEqual([[2_000, 'credit_note', 'ended']]);
		expect((await shop.stored(order.id)).promoBacks).toMatchObject([{ lotId: null }]);
	});

	it('after the last day to lower GST it is a commercial note, as for any return', async () => {
		const order = await delivered({ p_saree: 1 }, COUPON);
		const returnId = await back(order, ['p_saree']);
		const { deadline } = await returns().fromReturn(returnId, OWNER_ID);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${addDays(deadline, 1)}T06:00:00.000Z`));
		const moved = await moves(async () =>
			expect(await shop.credited(returnId)).toMatchObject({ commercial: true, totalINR: 0 }),
		);
		expect(moved).toEqual({ 'Stock in hand': 600, 'Cost of goods sold': -600 });
	});
});
