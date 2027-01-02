import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoCreditNoteRepository, MongoTaxInvoiceRepository } from '@saha-textile/adapters-db-mongo';
import {
	CouponWrite,
	type CreditNote,
	GstReturnPrepare,
	type Order,
	type OrderBalance,
	type ParcelPiece,
	PriceAdjustmentWrite,
} from '@saha-textile/contracts';
import { financialYearOfDay, istDay } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { ReturnsService } from '../src/returns/returns.service';
import { WalletService } from '../src/wallet/wallet.service';
import { canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { bootForDiscounts, discountShop, type DiscountShop } from './accuracy/discount-shop';

/**
 * Whole sales that come back, on the whole API and a real replica set: from the bag to the tax invoice, the parcels, the
 * returns, their credit notes, the refunds and the books. Whatever was paid how, and whichever pieces came back in which
 * order, in the end the notes are the invoice in every column, the buyer has what they paid, the stock is what it was,
 * and no ledger has moved but Sales and its returns, by the same amount. Every sum of the kind is swept in core
 * (`what-a-sale-gives-back.test.ts`); these are the ones whose halves and thirds are a paisa off, through the services
 * that save them.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/whole-sales-come-back-replica-set.test.ts
 */
const DATABASE = 'saha_textile_whole_sales_come_back_test';
const stands = { in: 'store', costINR: 300 } as const;
/**
 * Prices are whole rupees; a coupon makes paise of them. The dress is a garment above the price its lower rate ends at,
 * so its GST is at the higher one.
 */
const GOODS = {
	p_999: { priceINR: 999, stands },
	p_1650: { priceINR: 1_650, stands },
	p_2500: { priceINR: 2_500, stands },
	p_3300: { priceINR: 3_300, stands },
	p_1000: { priceINR: 1_000, stands },
	p_500: { priceINR: 500, stands },
	p_50: { priceINR: 50, stands: { in: 'store', costINR: 20 } },
	p_47: { priceINR: 47, stands: { in: 'store', costINR: 20 } },
	p_dress: { priceINR: 3_333, hsnCode: '620442', stands },
} as const;
type Product = keyof typeof GOODS;
type Pieces = Partial<Record<Product, number>>;
const WALLET = 1_00_000;
const TO_WALLET = { how: 'wallet', buyerAsked: null } as const;
const COLUMNS = ['taxableINR', 'cgstINR', 'sgstINR', 'igstINR', 'totalINR'] as const;
const reason = 'Keyed on the wrong order';
const sum = (amounts: readonly number[]) => amounts.reduce((total, one) => total + Math.round(one * 100), 0) / 100;

interface Sale {
	of: string;
	bought: Pieces;
	/** One return for each of these, in this order. */
	back: Pieces[];
	coupon?: string;
	/** So much promotional gift card money pays for a part of it; such cards are for whole hundreds. */
	promotionalINR?: number;
	/** What a delivery costs for each piece. */
	deliveryINR?: number;
	abroadOfState?: true;
	/** Cancelled once the other pieces have left. */
	cancelled?: Pieces;
	/** All drafts are made first, then issued in this order; one after another when left out. */
	issued?: number[];
	/** A price agreed lower on one line once so many notes are issued. */
	cut?: { of: Product; lowerByINR: number; after: number };
	/** What is undone of one of the returns' notes, before it is made again. */
	undone?: { note: number; how: 'debit note' | 'cancel' | 'refund' | 'debit note after its refund' };
	/** Every Issue and every refund is pressed twice at the same moment. */
	twice?: true;
}

const SALES: Sale[] = [
	{ of: '2 × ₹999, one by one', bought: { p_999: 2 }, back: [{ p_999: 1 }, { p_999: 1 }] },
	{ of: '2 × ₹1,650, one by one', bought: { p_1650: 2 }, back: [{ p_1650: 1 }, { p_1650: 1 }] },
	{ of: '2 × ₹2,500, one by one', bought: { p_2500: 2 }, back: [{ p_2500: 1 }, { p_2500: 1 }] },
	{ of: '2 × ₹3,300, one by one', bought: { p_3300: 2 }, back: [{ p_3300: 1 }, { p_3300: 1 }] },
	{ of: '2 × ₹999, drafted together', bought: { p_999: 2 }, back: [{ p_999: 1 }, { p_999: 1 }], issued: [1, 0] },
	{ of: '2 × ₹1,650, drafted together', bought: { p_1650: 2 }, back: [{ p_1650: 1 }, { p_1650: 1 }], issued: [1, 0] },
	{ of: '2 × ₹2,500, drafted together', bought: { p_2500: 2 }, back: [{ p_2500: 1 }, { p_2500: 1 }], issued: [0, 1] },
	{ of: '2 × ₹3,300, drafted together', bought: { p_3300: 2 }, back: [{ p_3300: 1 }, { p_3300: 1 }], issued: [0, 1] },
	{
		of: '5 × ₹999, two, one and two, the last one first',
		bought: { p_999: 5 },
		back: [{ p_999: 2 }, { p_999: 1 }, { p_999: 2 }],
		issued: [2, 1, 0],
	},
	{
		of: '5 pieces at ₹499.60 after a coupon, whose rupee falls differently on each note',
		bought: { p_500: 5 },
		back: Array.from({ length: 5 }, () => ({ p_500: 1 })),
		coupon: 'TWOOFF',
	},
	{
		of: '6 pieces at ₹49.50 after a coupon, one by one',
		bought: { p_50: 6 },
		back: Array.from({ length: 6 }, () => ({ p_50: 1 })),
		coupon: 'THREEOFF',
	},
	{
		of: '7% off 4 × ₹47, drafted together',
		bought: { p_47: 4 },
		back: Array.from({ length: 4 }, () => ({ p_47: 1 })),
		issued: [3, 0, 2, 1],
		coupon: 'SEVENOFF',
	},
	{
		of: '4 pieces at ₹999.50 after a coupon, two and then one by one, every button pressed twice',
		bought: { p_1000: 4 },
		back: [{ p_1000: 2 }, { p_1000: 1 }, { p_1000: 1 }],
		coupon: 'TWOOFF',
		twice: true,
	},
	{
		of: '3 dresses at the higher rate',
		bought: { p_dress: 3 },
		back: [{ p_dress: 1 }, { p_dress: 1 }, { p_dress: 1 }],
	},
	{
		of: '3 × ₹999 to another State',
		bought: { p_999: 3 },
		back: [{ p_999: 1 }, { p_999: 1 }, { p_999: 1 }],
		issued: [1, 2, 0],
		abroadOfState: true,
	},
	{
		of: '7% off goods of two rates to another State, mixed in each return',
		bought: { p_dress: 2, p_47: 3 },
		back: [
			{ p_dress: 1, p_47: 1 },
			{ p_47: 2, p_dress: 1 },
		],
		coupon: 'SEVENOFF',
		abroadOfState: true,
	},
	{
		of: '₹2 off four lines, each return with some of each',
		bought: { p_999: 2, p_500: 3, p_50: 3, p_dress: 1 },
		back: [
			{ p_999: 1, p_50: 1 },
			{ p_500: 2, p_dress: 1 },
			{ p_50: 2, p_999: 1, p_500: 1 },
		],
		issued: [1, 0, 2],
		coupon: 'TWOOFF',
	},
	{
		of: '7% off three lines',
		bought: { p_999: 2, p_1650: 1, p_47: 3 },
		back: [{ p_999: 1 }, { p_47: 2, p_1650: 1 }, { p_47: 1 }, { p_999: 1 }],
		coupon: 'SEVENOFF',
	},
	{
		of: '₹100 off 3 × ₹1,650, drafted together',
		bought: { p_1650: 3 },
		back: [{ p_1650: 1 }, { p_1650: 1 }, { p_1650: 1 }],
		issued: [2, 0, 1],
		coupon: 'HUNDREDOFF',
	},
	{
		of: '₹100 of promotional money on 3 × ₹999',
		bought: { p_999: 3 },
		back: [{ p_999: 1 }, { p_999: 1 }, { p_999: 1 }],
		promotionalINR: 100,
	},
	{
		of: '₹500 of promotional money and 7% off two lines, a refund undone and made again',
		bought: { p_999: 3, p_500: 2 },
		back: [{ p_999: 1 }, { p_500: 1, p_999: 1 }, { p_999: 1 }, { p_500: 1 }],
		coupon: 'SEVENOFF',
		promotionalINR: 500,
		undone: { note: 1, how: 'refund' },
	},
	{
		of: '2 × ₹1,000 paid in full by promotional money',
		bought: { p_1000: 2 },
		back: [{ p_1000: 1 }, { p_1000: 1 }],
		promotionalINR: 2_000,
		issued: [1, 0],
	},
	{
		of: '2 × ₹999 with a delivery charge, which stays paid',
		bought: { p_999: 2 },
		back: [{ p_999: 1 }, { p_999: 1 }],
		deliveryINR: 99,
	},
	{
		of: '₹50.50 agreed lower on 3 × ₹999 after the first return',
		bought: { p_999: 3 },
		back: [{ p_999: 1 }, { p_999: 1 }, { p_999: 1 }],
		cut: { of: 'p_999', lowerByINR: 50.5, after: 1 },
	},
	{
		of: 'a price cut that leaves one paisa of a piece',
		bought: { p_999: 1, p_1650: 1 },
		back: [{ p_999: 1 }, { p_1650: 1 }],
		cut: { of: 'p_999', lowerByINR: 998.99, after: 0 },
	},
	{
		of: '3 × ₹999, the second note undone by a debit note and made again',
		bought: { p_999: 3 },
		back: [{ p_999: 1 }, { p_999: 1 }, { p_999: 1 }],
		undone: { note: 1, how: 'debit note' },
	},
	{
		of: '₹2 off 3 × ₹500, the first note cancelled and made again',
		bought: { p_500: 3 },
		back: [{ p_500: 1 }, { p_500: 1 }, { p_500: 1 }],
		coupon: 'TWOOFF',
		undone: { note: 0, how: 'cancel' },
	},
	{
		of: '₹2 off 3 × ₹50, the last note undone after its refund: the money stands and is not given twice',
		bought: { p_50: 3 },
		back: [{ p_50: 1 }, { p_50: 1 }, { p_50: 1 }],
		coupon: 'TWOOFF',
		undone: { note: 2, how: 'debit note after its refund' },
	},
	{
		of: '₹3 off 4 × ₹500, one cancelled before it left',
		bought: { p_500: 4 },
		cancelled: { p_500: 1 },
		back: [{ p_500: 1 }, { p_500: 2 }],
		coupon: 'THREEOFF',
	},
	{
		of: 'two lines with promotional money, pieces of each cancelled before they left',
		bought: { p_999: 3, p_47: 4 },
		cancelled: { p_999: 1, p_47: 1 },
		back: [{ p_47: 2 }, { p_999: 1, p_47: 1 }, { p_999: 1 }],
		promotionalINR: 300,
		issued: [2, 1, 0],
	},
];

describe.skipIf(!canRun())('whole sales that come back', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: DiscountShop;
	/** What the sales of this file were charged for their delivery, which no return gives back. */
	let deliveriesINR = 0;
	const returns = () => service(app, ReturnsService);
	const notes = new MongoCreditNoteRepository();

	beforeAll(async () => {
		app = await bootForDiscounts(DATABASE);
		shop = await discountShop(app, financialYearOfDay(istDay(new Date()), 4).from, GOODS);
		for (const [code, kind, value] of [
			['SEVENOFF', 'percentOff', 7],
			['HUNDREDOFF', 'amountOff', 100],
			['THREEOFF', 'amountOff', 3],
			['TWOOFF', 'amountOff', 2],
		] as const)
			await service(app, CouponsService).create(
				CouponWrite.parse({ code, title: code, kind, value, usesPerCustomer: null }),
				OWNER_ID,
			);
	}, 240_000);
	afterAll(async () => {
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const delhi = {
		fullName: 'Amelia Shaw',
		line1: '4 Sample Road',
		city: 'New Delhi',
		state: 'Delhi',
		subdivisionCode: 'DL',
		postalCode: '110001',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '9830012345' },
	};
	const piecesOf = (order: Order, pieces: Pieces): ParcelPiece[] =>
		Object.entries(pieces).map(([product, quantity]) => ({
			lineId: order.lines.find((line) => line.productId === product)?.lineId as string,
			quantity,
		}));
	const inWallet = () => service(app, WalletService).available(shop.buyer());
	const onShelf = async () =>
		Object.fromEntries(
			await Promise.all(Object.keys(GOODS).map(async (id) => [id, await shop.onHand(id, shop.store)] as const)),
		);
	const now = async (id: string) => (await notes.get(id)) as CreditNote;
	const standing = async (orderId: string) =>
		(await notes.listForOrder(orderId)).filter((note) => note.status === 'issued' && !note.debitNoteId);

	/** A button pressed once, or twice at the same moment: then one press does it and the other is refused. */
	const press = async (sale: Sale, step: () => Promise<unknown>): Promise<void> => {
		if (!sale.twice) return void (await step());
		const pressed = await raceAtOnce(2, step);
		expect(pressed.map(({ ok }) => ok).sort()).toEqual([false, true]);
	};
	const issue = async (sale: Sale, id: string) => {
		const { version } = await now(id);
		await press(sale, () => returns().issue(id, version, OWNER_ID));
		return now(id);
	};
	const refund = (sale: Sale, { id }: CreditNote) => press(sale, () => returns().refund(id, TO_WALLET, OWNER_ID));

	/** Bought, invoiced, sent and delivered, but for the pieces cancelled once the others had left. */
	const sold = async (sale: Sale): Promise<Order> => {
		if (sale.promotionalINR) await shop.promotional(sale.promotionalINR);
		if (sale.deliveryINR) await shop.delivery(sale.deliveryINR);
		const order = await shop.bought(sale.bought, {
			useWallet: true,
			useGiftCards: !!sale.promotionalINR,
			couponCodes: sale.coupon ? [sale.coupon] : [],
			...(sale.abroadOfState ? { delivery: { kind: 'new', address: delhi, saveAs: null } } : {}),
		} as never);
		if (sale.deliveryINR) await shop.delivery(0);
		await shop.invoiced(order.id);
		const cancelled = new Map(piecesOf(order, sale.cancelled ?? {}).map((piece) => [piece.lineId, piece.quantity]));
		const pieces = piecesOf(order, sale.bought).map(({ lineId, quantity }) => ({
			lineId,
			quantity: quantity - (cancelled.get(lineId) ?? 0),
		}));
		await shop.sent(order.id, { pieces });
		if (sale.cancelled) await shop.cancelled(order.id, piecesOf(order, sale.cancelled));
		await shop.delivered(order.id);
		return order;
	};

	const lowered = async (sale: Sale, order: Order, issuedBefore: number) => {
		if (sale.cut?.after !== issuedBefore) return;
		const [line] = piecesOf(order, { [sale.cut.of]: 1 });
		const draft = await returns().priceAdjustment(
			order.id,
			PriceAdjustmentWrite.parse({
				lines: [{ lineId: line?.lineId, lowerByINR: sale.cut.lowerByINR }],
				reason: 'Price agreed lower',
				refundTo: 'original_payment',
			}),
			OWNER_ID,
		);
		await issue(sale, draft.id);
	};
	/** One note undone, and made again from its return. */
	const undone = async (sale: Sale, note: CreditNote, returnId: string) => {
		const { how } = sale.undone as NonNullable<Sale['undone']>;
		if (how === 'cancel') await returns().cancel(note.id, { reason }, owner);
		else {
			if (how !== 'debit note') await refund(sale, note);
			if (how === 'refund') {
				const back = { how: 'never_left', on: null, ledgerId: null, reference: '', reason } as const;
				await returns().undoRefund(note.id, back, OWNER_ID);
				return;
			}
			await returns().debitNote(note.id, { reason }, OWNER_ID);
		}
		await issue(sale, (await returns().fromReturn(returnId, OWNER_ID)).id);
	};

	it.each(SALES)('$of', async (sale) => {
		await shop.anotherShopper();
		await shop.inWallet(WALLET);
		const before = { books: await shop.trial(), shelf: await onShelf() };
		const order = await sold(sale);
		const back = (pieces: Pieces) => shop.cameBack(order.id, piecesOf(order, pieces));
		const returnIds: string[] = [];
		const drafts: string[] = [];
		const draft = async (at: number) => {
			returnIds[at] = await back(sale.back[at] as Pieces);
			drafts[at] = (await returns().fromReturn(returnIds[at] as string, OWNER_ID)).id;
		};
		if (sale.issued) for (const at of sale.back.keys()) await draft(at);
		await lowered(sale, order, 0);
		let count = 0;
		for (const at of sale.issued ?? sale.back.keys()) {
			if (!sale.issued) await draft(at);
			const note = await issue(sale, drafts[at] as string);
			if (sale.undone?.note === at) await undone(sale, note, returnIds[at] as string);
			count += 1;
			await lowered(sale, order, count);
		}
		for (const note of await standing(order.id))
			if (note.refund?.status === 'due' && (await returns().refundableINR(note)) > 0) await refund(sale, note);

		// The notes are the invoice, but for its delivery charge: in every column, and each of them adds up.
		const [invoice, ...others] = await new MongoTaxInvoiceRepository().listForOrder(order.id);
		expect(others).toEqual([]);
		const made = await standing(order.id);
		for (const note of made) {
			expect(sum([...COLUMNS.slice(0, 4).map((column) => note[column]), note.roundOffINR])).toBe(note.totalINR);
			expect(Number.isInteger(note.totalINR)).toBe(true);
		}
		const deliveryINR = order.shipping?.chargeINR ?? 0;
		expect(deliveryINR > 0).toBe(!!sale.deliveryINR);
		deliveriesINR += deliveryINR;
		// An invoice's lines are its goods; the delivery charge stands beside them.
		const goods = invoice?.lines ?? [];
		for (const column of COLUMNS) {
			const said = made.flatMap(({ lines }) => lines.map((line) => line[column]));
			expect([column, sum(said)]).toEqual([column, sum(goods.map((line) => line[column]))]);
		}
		expect(sum(made.map(({ totalINR }) => totalINR))).toBe((invoice?.totalINR ?? 0) - deliveryINR);

		// The buyer has what they paid, the way they paid it, and nothing more can come back.
		expect(await inWallet()).toBe(WALLET - deliveryINR);
		const kept = await shop.stored(order.id);
		for (const draw of kept.giftCardDiscounts ?? []) expect(draw.refundedINR).toBe(draw.amountINR);
		const { totalINR, creditedINR = 0, dueINR, paidAheadINR } = kept.balance as OrderBalance;
		expect([totalINR - creditedINR, dueINR, paidAheadINR]).toEqual([deliveryINR, 0, 0]);
		await expect(back(sale.back[0] as Pieces)).rejects.toThrow('return_too_many');

		// The pieces are on the shelf, and no other ledger has moved, but for the delivery.
		expect(await onShelf()).toEqual(before.shelf);
		const ledgers = await shop.trial();
		// What was sold stays in Sales and what came back in Sales returns: the two are one figure of the year's result.
		const change = (name: string) => (ledgers[name] ?? 0) - (before.books[name] ?? 0);
		const moved = Object.keys({ ...before.books, ...ledgers })
			.filter((name) => name !== 'Sales returns')
			.map((name) => [name, change(name) + (name === 'Sales' ? change('Sales returns') : 0)] as const)
			.filter(([, paise]) => paise !== 0);
		if (!deliveryINR) {
			expect(moved).toEqual([]);
			return;
		}
		// The wallet paid it; its value and its GST are the shop's to keep, as the invoice has them beside its lines.
		const ofDelivery = (['taxableINR', 'cgstINR', 'sgstINR'] as const).map(
			(column) =>
				Math.round(sum(goods.map((line) => line[column])) * 100) - Math.round((invoice?.[column] ?? 0) * 100),
		);
		expect(moved.map(([, paise]) => paise).sort((a, b) => a - b)).toEqual(
			[deliveryINR * 100, ...ofDelivery].sort((a, b) => a - b),
		);
	});

	it('the month’s GSTR-1 is its invoices less their notes: the delivery charge alone', async () => {
		const draft = await service(app, GstReturnsService).prepare(
			GstReturnPrepare.parse({
				gstRegistrationId: 'gst_one',
				returnType: 'GSTR-1',
				month: istDay(new Date()).slice(0, 7),
			}),
			owner,
		);
		expect(draft.problems).toEqual([]);
		const rows = (draft.portal as { b2cs?: Record<string, number | string>[] }).b2cs ?? [];
		const money = (row: Record<string, number | string>) =>
			sum(['txval', 'iamt', 'camt', 'samt'].map((column) => Number(row[column] ?? 0)));
		expect(rows.map(money).filter((amount) => amount !== 0)).toEqual([deliveriesINR]);
	});
});
