import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	GiftCardLotModel,
	GiftCardModel,
	MongoAdminOrderRepository,
	MongoGiftCardRepository,
	MongoGeneralLedgerRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { type GiftCardLot, type Order, PeriodLockWrite } from '@saha-textile/contracts';
import { addDays, istDay } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import type { GiftCardCodes } from '../src/gift-cards/gift-card-codes';
import { GIFT_CARD_CODES } from '../src/gift-cards/gift-card-tokens';
import { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { BooksPostingService } from '../src/ledger/books-posting';
import { LedgerService } from '../src/ledger/ledger.service';
import { type Books, bootOn, canRun, owner, rs, service, shutDown } from './accuracy/boot';
import { nothingOfItStays } from './accuracy/line-with-step';
import { oneStore } from './accuracy/one-store';
import { giftOrder, orderCard } from './gift-card-store';

/**
 * Gift card money whose last day has passed leaves the cards and the books together, on the whole API and the replica
 * set. After every round the ledger "Gift cards outstanding" is what the cards hold, to the paisa. Each day had one
 * journal and no more, so what lapsed for a day later (an unpaid order's money given back after it, more lots than one
 * round takes) left the cards and stayed in the books.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_gift_card_lapse_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/gift-card-lapse-replica-set.test.ts
 */
const DATABASE = 'saha_textile_gift_card_lapse_test';
const BUYER = 'cus_lapse_buyer';

describe.skipIf(!canRun())('gift card money past its last day', { timeout: 240_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let orderCount = 0;
	const cards = new MongoGiftCardRepository();
	const orders = new MongoAdminOrderRepository();
	const transactions = new MongoTransactionManager();
	const gifts = () => service(app, GiftCardsService);

	/** An order on the shop, placed at no moment that matters here. */
	const addOrder = async (over: Partial<Order>): Promise<Order> => {
		orderCount += 1;
		const order = giftOrder({ id: `ord_lapse_${orderCount}`, orderNumber: `ST-LAPSE-${orderCount}`, ...over });
		await orders.create(order, null);
		return order;
	};
	/** Cards sold in one order on a day, for the buyer to give; the lots they hold, in the order of `amounts`. */
	const sell = async (on: string, amounts: readonly number[]): Promise<GiftCardLot[]> => {
		const giftCards = amounts.map((amountINR, at) =>
			orderCard({ lineId: `line_${at}`, amountINR, amount: amountINR, delivery: 'self' }),
		);
		const order = await addOrder({ giftCards });
		const made = await gifts().issueForOrder(order.id, new Date(`${on}T05:00:00.000Z`));
		const lots: GiftCardLot[] = [];
		for (const { id } of made) lots.push(...(await cards.lotsOfCard(id)));
		expect(lots.map((lot) => lot.amountINR)).toEqual(amounts);
		return lots;
	};
	/** The round that runs just after midnight, India time, when `day` is over. */
	const after = (day: string) => new Date(`${day}T18:50:00.000Z`);
	const round = (day: string) => gifts().sweep(after(day));
	const left = async (lot: GiftCardLot) => (await cards.getLot(lot.id))?.leftINR;
	/** What the books owe on gift cards, which is always what the cards hold; the promotions' own money is in neither. */
	const owed = async (): Promise<number> => {
		const inTheBooks = 0 - ((await books.trial(istDay(new Date())))['Gift cards outstanding'] ?? 0);
		const lots = await GiftCardLotModel.find({ kind: { $ne: 'promotional' } }).lean();
		expect(inTheBooks).toBe(lots.reduce((sum, lot) => sum + Number(lot['leftPaise']), 0));
		return inTheBooks;
	};
	const journals = async (day: string) =>
		(await service(app, LedgerService).vouchersOfSource('giftCardLapse', day)).map((voucher) => ({
			key: voucher.idempotencyKey,
			paise: voucher.lines.reduce((sum, line) => sum + line.debitPaise, 0),
			date: voucher.date,
			ownDate: voucher.ownDate ?? null,
		}));
	const expired = async (lot: GiftCardLot) =>
		(await cards.entriesOfCard(lot.cardId))
			.filter((entry) => entry.kind === 'expired' && entry.lotId === lot.id)
			.map((entry) => [entry.key, entry.amountINR] as const)
			// Both rounds here have the same moment, and the card's lines of one moment stand in any order.
			.sort(([a], [b]) => (a < b ? -1 : 1));

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books } = await oneStore(app, '2026-04-01'));
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	it('given back by an unpaid order after the day’s journal, lapses with a journal and a line of its own', async () => {
		const [all, some] = (await sell('2025-12-11', [2_000, 1_000])) as [GiftCardLot, GiftCardLot];
		const day = all.expiresOn;
		const codes = app.get<GiftCardCodes>(GIFT_CARD_CODES, { strict: false });
		const evening = new Date(`${day}T18:00:00.000Z`);
		for (const lot of [all, some]) await gifts().add(BUYER, { link: codes.link(lot.cardId) }, evening);
		// A promotion's money of the same day, which the books never held.
		await cards.insertLot({ ...some, id: 'gcl_promo', customerId: BUYER, kind: 'promotional', expiresOn: day });
		await cards.takeFromLot('gcl_promo', rs(1_000) - rs(70));
		expect(await owed()).toBe(rs(3_000));

		// Half past eleven on the last day: an order takes the whole of one card and half of the other, and isn't paid.
		const order = await addOrder({
			giftCards: [],
			userId: BUYER,
			buyer: { ...giftOrder().buyer, customerId: BUYER } as Order['buyer'],
		});
		const draws = [
			{ lot: all, paise: rs(2_000) },
			{ lot: some, paise: rs(500) },
		];
		await transactions.withTransaction((context) =>
			gifts().take(order, draws, { soldTakes: 2_500 }, context, evening),
		);
		expect([await left(all), await left(some), await owed()]).toEqual([0, 500, rs(500)]);

		// The round after midnight: what is left lapses, and the day has its journal.
		expect((await round(day)).lapsed).toBe(2);
		const first = { key: `giftCardLapse:${day}`, paise: rs(500), date: day, ownDate: null };
		expect([await journals(day), await owed()]).toEqual([[first], 0]);

		// Now the order is dropped, and the money is back on cards whose day is over.
		await transactions.withTransaction((context) => gifts().returnSpend(order, context, after(day)));
		expect([await left(all), await left(some), await owed()]).toEqual([2_000, 500, rs(2_500)]);

		// Stopped at the journal, the cards keep their money.
		await nothingOfItStays([MongoGeneralLedgerRepository.prototype, 'insertVoucher'], () => round(day));
		expect((await round(day)).lapsed).toBe(2);
		const second = { ...first, key: `giftCardLapse:${day}:2`, paise: rs(2_500) };
		expect([await journals(day), await owed()]).toEqual([[first, second], 0]);
		expect(await expired(all)).toEqual([[`lot:${all.id}:expired`, -2_000]]);
		expect(await expired(some)).toEqual([
			[`lot:${some.id}:expired`, -500],
			[`lot:${some.id}:expired:2`, -500],
		]);

		// The next round finds nothing more.
		expect((await round(day)).lapsed).toBe(0);
		expect([await journals(day), await owed()]).toEqual([[first, second], 0]);
	});

	it('reaches the books in full when more cards end on one day than a round takes', async () => {
		const [lot] = (await sell('2025-10-15', [100])) as [GiftCardLot];
		const day = lot.expiresOn;
		const [card, held] = [
			await GiftCardModel.findById(lot.cardId).lean(),
			await GiftCardLotModel.findById(lot.id).lean(),
		];
		const more = Array.from({ length: 500 }, (_, at) => `many_${String(at).padStart(3, '0')}`);
		await GiftCardModel.collection.insertMany(
			more.map((id) => ({ ...card, _id: id as never, lineId: id, codeHash: id })),
		);
		await GiftCardLotModel.collection.insertMany(
			more.map((id) => ({ ...held, _id: `lot_${id}` as never, cardId: id })),
		);
		const ledgerId = await service(app, LedgerService).ensureRoleLedger(
			'gift_cards_outstanding',
			'Gift cards outstanding',
			'current_liabilities',
			null,
		);
		await transactions.withTransaction((context) =>
			service(app, BooksPostingService).giftCardSold(
				{ id: 'gc_many', last4: 'MANY', amountINR: 50_000, orderNumber: 'ST-MANY' },
				null,
				{ id: ledgerId },
				context,
			),
		);
		expect(await owed()).toBe(rs(50_100));

		expect((await round(day)).lapsed).toBe(500);
		expect(await owed()).toBe(rs(100));
		expect((await round(day)).lapsed).toBe(1);
		expect(await owed()).toBe(0);
		expect((await journals(day)).map(({ key, paise }) => [key, paise])).toEqual([
			[`giftCardLapse:${day}`, rs(50_000)],
			[`giftCardLapse:${day}:2`, rs(100)],
		]);
	});

	it('is booked once by two rounds at the same moment, and by each for its own cards', async () => {
		for (const sold of ['2025-08-04', '2025-08-05', '2025-08-06', '2025-08-07', '2025-08-08']) {
			const [one, other, third] = (await sell(sold, [300, 200, 50])) as [GiftCardLot, GiftCardLot, GiftCardLot];
			const day = one.expiresOn;
			// Each round has read other cards of the day, as two servers can when one reads a little later.
			vi.spyOn(MongoGiftCardRepository.prototype, 'lapseDue')
				.mockResolvedValueOnce([one])
				.mockResolvedValueOnce([other]);
			const apart = await raceAtOnce(2, () => round(day));
			expect(apart.map((run) => run.ok && run.value.lapsed)).toEqual([1, 1]);
			vi.restoreAllMocks();
			expect(await owed()).toBe(rs(50));
			const booked = await journals(day);
			expect(booked.map(({ key }) => key).sort()).toEqual([`giftCardLapse:${day}`, `giftCardLapse:${day}:2`]);
			expect(booked.map(({ paise }) => paise).sort()).toEqual([rs(200), rs(300)]);

			// Both find the same card: it lapses once.
			const same = await raceAtOnce(2, () => round(day));
			expect(same.map((run) => run.ok && run.value.lapsed).sort()).toEqual([0, 1]);
			expect([await owed(), (await journals(day)).length]).toEqual([0, 3]);
			expect(await expired(third)).toEqual([[`lot:${third.id}:expired`, -50]]);
		}
	});

	it('goes to the first open day when its month is shut, each time more of it lapses', async () => {
		const [lot] = (await sell('2025-06-12', [400])) as [GiftCardLot];
		const day = lot.expiresOn;
		const month = day.slice(0, 7);
		const shut = (state: 'locked' | 'open') =>
			service(app, LedgerService).lockPeriods(
				PeriodLockWrite.parse({ months: [month], parts: ['money', 'journal'], state, reason: 'June is done' }),
				owner,
			);
		await shut('locked');
		const firstOpen = `${addDays(`${month}-28`, 5).slice(0, 7)}-01`;
		const booked = { date: firstOpen, ownDate: day };
		expect((await round(day)).lapsed).toBe(1);
		expect(await journals(day)).toEqual([{ key: `giftCardLapse:${day}`, paise: rs(400), ...booked }]);
		expect(await owed()).toBe(0);

		// More comes onto the card, in the books as on the card.
		await transactions.withTransaction(async (context) => {
			await cards.giveToLot(lot.id, rs(150), context);
			await service(app, BooksPostingService).giftCardSold(
				{ id: 'gc_back', last4: 'BACK', amountINR: 150, orderNumber: 'ST-BACK' },
				null,
				{ id: books.ledgerId('Gift cards outstanding') },
				context,
			);
		});
		expect(await owed()).toBe(rs(150));
		expect((await round(day)).lapsed).toBe(1);
		expect((await journals(day)).at(-1)).toEqual({
			key: `giftCardLapse:${day}:2`,
			paise: rs(150),
			...booked,
		});
		expect(await owed()).toBe(0);
		await shut('open');
	});
});
