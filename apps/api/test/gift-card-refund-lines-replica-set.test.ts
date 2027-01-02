import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoAdminOrderRepository,
	MongoBalanceComparison,
	MongoGiftCardRepository,
	MongoGeneralLedgerRepository,
	MongoOrderPaymentRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { AdminGiftCardListQuery, type GiftCardLot, type Order, type OrderPayment } from '@saha-textile/contracts';
import { addDays, istDay } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import type { GiftCardCodes } from '../src/gift-cards/gift-card-codes';
import { GIFT_CARD_CODES } from '../src/gift-cards/gift-card-tokens';
import { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { BooksPostingService } from '../src/ledger/books-posting';
import { StatementsService } from '../src/reports/statements.service';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { type Books, bootOn, canRun, owner, rs, service, shutDown } from './accuracy/boot';
import { nothingOfItStays } from './accuracy/line-with-step';
import { oneStore } from './accuracy/one-store';
import { giftOrder, orderCard } from './gift-card-store';

/**
 * An order paid from two balances of one gift card that end on the same day, given back: each balance has its own line in
 * the card's history, on the whole API and the replica set. Such an order is nothing unusual: what a first refund puts
 * back on a card keeps the card's own date. The two lines had one key, so the second was left out without a word: the
 * money was right, while "Outstanding" on the Gift cards page and the balance sheet's check, which add up the lines, came
 * out too low.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_gift_card_refund_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/gift-card-refund-lines-replica-set.test.ts
 */
const DATABASE = 'saha_textile_gift_card_refund_test';
const BUYER = 'cus_refund_buyer';

describe.skipIf(!canRun())('a refund to two balances of one gift card', { timeout: 240_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let orderCount = 0;
	let card: string;
	let day: string;
	const cards = new MongoGiftCardRepository();
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const transactions = new MongoTransactionManager();
	const gifts = () => service(app, GiftCardsService);

	const addOrder = async (over: Partial<Order>): Promise<Order> => {
		orderCount += 1;
		const order = giftOrder({ id: `ord_back_${orderCount}`, orderNumber: `ST-BACK-${orderCount}`, ...over });
		await orders.create(order, null);
		return order;
	};
	/** The card's balances that hold money, the largest first. */
	const holds = async (): Promise<GiftCardLot[]> =>
		(await cards.lotsOfCard(card)).filter((lot) => lot.leftINR > 0).sort((a, b) => b.leftINR - a.leftINR);
	/** An order paid from these balances, each with the rupees it takes. */
	const pay = async (draws: readonly [GiftCardLot, number][]): Promise<[Order, OrderPayment]> => {
		const sum = draws.reduce((total, [, amount]) => total + amount, 0);
		const order = await addOrder({
			giftCards: [],
			userId: BUYER,
			buyer: { ...giftOrder().buyer, customerId: BUYER } as Order['buyer'],
			totalINR: sum,
			totalPaid: sum,
		});
		const { payment } = await transactions.withTransaction((context) =>
			gifts().take(
				order,
				draws.map(([lot, amount]) => ({ lot, paise: rs(amount) })),
				{ soldTakes: sum },
				context,
				new Date(),
			),
		);
		return [order, payment as OrderPayment];
	};
	/** The whole payment back to the card, by the refund voucher a cancelled order gets. */
	const giveBack = ([order, payment]: readonly [Order, OrderPayment]) =>
		service(app, RefundVouchersService).automatic(order, payment, {
			reference: `back_${order.id}`,
			outcome: 'accepted',
			reason: 'order_cancelled',
		});
	/** The card's lines of one document, oldest first and the larger first of one moment: what each says and moved. */
	const lines = async (documentId: string) =>
		(await cards.entriesOfCard(card))
			.filter((entry) => entry.document?.id === documentId)
			.sort((a, b) => a.at.localeCompare(b.at) || Math.abs(b.amountINR) - Math.abs(a.amountINR))
			.map((entry) => [entry.kind, entry.amountINR, entry.until]);
	/** The card, the Gift cards page, the balance sheet and the nightly comparison all say `amount` rupees. */
	const allSay = async (amount: number) => {
		expect((await holds()).reduce((sum, lot) => sum + lot.leftINR, 0)).toBe(amount);
		const soon = new Date(Date.now() + 1_000);
		const { tiles } = await gifts().list(AdminGiftCardListQuery.parse({}), soon);
		const { checks } = await service(app, StatementsService).statement('balanceSheet', {}, owner);
		const check = checks.find(({ kind }) => kind === 'giftCardsAgree' || kind === 'giftCardsApart');
		const { checked, differences } = await new MongoBalanceComparison().page('gift_card', null, 100);
		expect({ tiles, check, checked, differences }).toMatchObject({
			tiles: { outstandingINR: amount, ledgerINR: amount },
			check: { kind: 'giftCardsAgree', paise: rs(amount), lotsPaise: rs(amount) },
			checked: 1,
			differences: [],
		});
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books } = await oneStore(app, '2026-04-01'));
		// One card of ₹2,000, sold a month ago and held by the buyer: it ends long after any refund's 90 days.
		const order = await addOrder({
			giftCards: [orderCard({ amountINR: 2_000, amount: 2_000, delivery: 'self' })],
		});
		const monthAgo = new Date(`${addDays(istDay(new Date()), -30)}T05:00:00.000Z`);
		const [made] = await gifts().issueForOrder(order.id, monthAgo);
		card = made?.id as string;
		const codes = app.get<GiftCardCodes>(GIFT_CARD_CODES, { strict: false });
		await gifts().add(BUYER, { link: codes.link(card) });
		day = (await holds())[0]?.expiresOn as string;
	}, 240_000);
	afterAll(async () => {
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	it('has a line for each, and every figure that adds them up agrees with the card', async () => {
		await allSay(2_000);
		const first = await pay([[(await holds())[0] as GiftCardLot, 500]]);
		await allSay(1_500);
		await giveBack(first);
		await allSay(2_000);
		const both = await holds();
		expect(both.map((lot) => [lot.kind, lot.leftINR, lot.expiresOn])).toEqual([
			['loaded', 1_500, day],
			['refund', 500, day],
		]);

		const second = await pay(both.map((lot) => [lot, lot.leftINR]));
		await allSay(0);
		// Stopped at its voucher, the refund puts nothing back; asked twice at one moment, it is made once.
		await nothingOfItStays([MongoGeneralLedgerRepository.prototype, 'insertVoucher'], () => giveBack(second));
		await raceAtOnce(2, () => giveBack(second));
		const voucher = await giveBack(second);
		expect(await lines(voucher?.id as string)).toEqual([
			['refund', 1_500, day],
			['refund', 500, day],
		]);
		expect((await holds()).map((lot) => [lot.kind, lot.leftINR, lot.expiresOn])).toEqual([
			['refund', 1_500, day],
			['refund', 500, day],
		]);
		await allSay(2_000);
	});

	it('has a line for each again when the refund is undone and made once more', async () => {
		const [order, paid] = await pay((await holds()).map((lot) => [lot, lot.leftINR]));
		const input = {
			orderId: order.id,
			orderNumber: order.orderNumber,
			document: { type: 'creditNote', id: 'cn_lines', number: 'CN/1' },
			by: null,
		};
		const refund = (payment: OrderPayment, round: number) =>
			transactions.withTransaction(async (context) => {
				const back = await gifts().refundToCards(payment, 2_000, { ...input, round }, context, new Date());
				await payments.save(back.payment, context);
				return back;
			});
		const made = await refund(paid, 0);
		const undone = await transactions.withTransaction((context) =>
			gifts().takeBackRefund([made.payment], made.lots, { ...input, round: 1 }, context, new Date()),
		);
		expect(undone[0]?.giftCardDraws?.map((draw) => draw.refundedINR)).toEqual([0, 0]);
		await allSay(0);
		await refund(undone[0] as OrderPayment, 1);
		expect(await lines('cn_lines')).toEqual([
			['refund', 1_500, day],
			['refund', 500, day],
			['refund_undone', -1_500, null],
			['refund_undone', -500, null],
			['refund', 1_500, day],
			['refund', 500, day],
		]);
		// The note's own voucher is the caller's: the same money owed again in the books.
		await transactions.withTransaction((context) =>
			service(app, BooksPostingService).giftCardSold(
				{ id: 'gc_note', last4: 'NOTE', amountINR: 2_000, orderNumber: order.orderNumber },
				null,
				{ id: books.ledgerId('Gift cards outstanding') },
				context,
			),
		);
		await allSay(2_000);
	});
});
