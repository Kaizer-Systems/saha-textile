import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	JournalVoucherModel,
	LocationStockModel,
	MongoCreditNoteRepository,
	MongoGeneralLedgerRepository,
	MongoGiftCardRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShipmentRepository,
	MongoTransactionManager,
	OrderModel,
	ProductVariantModel,
	StockHoldModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BusinessReceiptWrite,
	type CreditNote,
	CreditNoteRefundWrite,
	type GiftCardLot,
	GstReturnFilingWrite,
	GstReturnPrepare,
	PriceAdjustmentWrite,
	Product,
	ProductVariant,
	PromotionalGiftCardWrite,
	ReturnCheck,
	ReturnStart,
	Shipment,
	StockAdjustmentWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdminBusinessReceiptsController } from '../src/admin-orders/admin-orders.controller';
import { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { StockService } from '../src/purchasing/stock.service';
import { ReturnsService } from '../src/returns/returns.service';
import { CreditNotesController, ReturnsController } from '../src/returns/returns.controller';
import { bootOn, canRun, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';

/**
 * Date rules, QG, on the whole API and a real database, worked by hand first. A saree sold on 10 March 2026 for ₹5,250
 * (₹5,000 + CGST ₹125 + SGST ₹125) that cost ₹3,000. A credit note can lower its GST until 30 November 2026. The buyer
 * asked to send it back within the week, and it reached the shop on 5 December:
 *
 *   Paid    Dr Bank 5,250 · Cr Sundry debtors 5,250, on the 12th
 *   Note    Dr Sales returns 5,000 · Dr GST borne on late credit notes 250 · Cr Sundry debtors 5,250
 *   Stock   Dr Stock in hand 3,000 · Cr Cost of goods sold 3,000
 *   Refund  Dr Sundry debtors 5,250 · Cr Bank 5,250
 *
 * The output tax of March stays as it was filed; the shop is ₹250 worse off than with a note in time.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/commercial-credit-note-replica-set.test.ts
 */
const DATABASE = 'saha_textile_commercial_note_test';
const [SOLD, DELIVERED, ASKED, LATE, NEXT_MONTH] = [
	'2026-03-10',
	'2026-03-12',
	'2026-03-14',
	'2026-12-05',
	'2027-01-05',
];
const LAST_DAY = '2026-11-30';
/** The bank's ledger as `trial` names it: it plays no role. */
const BANK = 'HDFC current account';

describe.skipIf(!canRun())('a credit note after the last day to lower GST', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	/** Every buyer of this file: what they owe together is what Sundry debtors holds. */
	const buyers: string[] = [];
	const notes = new MongoCreditNoteRepository();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-03-01', SOLD);
		await new MongoProductRepository().save(
			Product.parse({
				id: 'p_1',
				type: 'simple',
				sku: 'ST-1',
				title: { en: 'Tant Saree' },
				slug: 'tant-saree',
				basePriceINR: 5_250,
				status: 'live',
				hsnCode: '520852',
			}),
		);
		await new MongoProductVariantRepository().save(
			ProductVariant.parse({
				id: 'v_1',
				productId: 'p_1',
				sku: 'ST-1',
				status: 'live',
				optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
				optionSelectionHash: 'base',
				isBaseVariant: true,
				priceINR: 5_250,
				stock: { tracked: true, quantity: 100, held: 0 },
			}),
		);
		await LocationStockModel.create({
			_id: `v_1:${shop.storeId}`,
			variantId: 'v_1',
			productId: 'p_1',
			locationId: shop.storeId,
			onHand: 100,
			held: 0,
			reserved: 0,
			updatedAt: `${SOLD}T06:00:00.000Z`,
		} as never);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	const routes = () => service(app, CreditNotesController);
	const returns = () => service(app, ReturnsController);
	const on = (day: string) => shop.today(day);
	/** What moved in each ledger between two readings of the trial balance, in rupees; untouched ledgers left out. */
	const moved = (before: Record<string, number>, after: Record<string, number>) =>
		Object.fromEntries(
			[...new Set([...Object.keys(before), ...Object.keys(after)])]
				.map((name) => [name, ((after[name] ?? 0) - (before[name] ?? 0)) / 100] as const)
				.filter(([, amount]) => amount !== 0),
		);

	/** The saree sold on 10 March on a business's account, invoiced, with its cost, and delivered on the 12th. */
	const sold = async (id: string) => {
		on(SOLD);
		const businessId = await shop.business({}, null);
		buyers.push(businessId);
		await shop.order(id, businessId, 5_250, false);
		await OrderModel.updateOne({ _id: id }, { $set: { 'lines.0.unitCostINR': 3_000 } });
		await shop.invoice(id);
		await new MongoShipmentRepository().save(
			Shipment.parse({
				id: `shp_${id}`,
				orderId: id,
				number: `ST-${id}/P1`,
				lineIds: [`${id}_1`],
				mode: 'manual',
				courierName: 'Hand delivery',
				trackingNumber: 'HD 1',
				status: 'delivered',
				shippedOn: SOLD,
				deliveredOn: DELIVERED,
				createdAt: `${SOLD}T06:00:00.000Z`,
				createdBy: null,
			}),
		);
		return businessId;
	};
	/** …asked back within the week, received and checked on a day: its credit note, a draft. */
	const cameBack = async (id: string, day: string, outcome: 'restock' | 'damaged' = 'restock') => {
		on(ASKED);
		const entry = await returns().start(
			id,
			ReturnStart.parse({
				lines: [{ lineId: `${id}_1`, quantity: 1 }],
				reason: 'damaged_on_arrival',
				how: 'pickup',
				refundTo: 'original_payment',
				note: '',
			}),
			owner,
		);
		on(day);
		const service_ = service(app, ReturnsService);
		await service_.step(entry.id, { to: 'received' }, OWNER_ID);
		await service_.check(
			entry.id,
			ReturnCheck.parse({ lines: [{ lineId: `${id}_1`, outcome, note: '' }] }),
			OWNER_ID,
		);
		return service_.fromReturn(entry.id, OWNER_ID);
	};
	const issue = (note: Pick<CreditNote, 'id' | 'version'>, commercial?: boolean) =>
		routes().issue(note.id, { version: note.version, ...(commercial === undefined ? {} : { commercial }) }, owner);
	/** What is there, what the item and its place say they hold, and what its open holds add up to. */
	const stands = async () => {
		const stock = (await ProductVariantModel.findById('v_1').lean())?.stock;
		const place = await LocationStockModel.findById(`v_1:${shop.storeId}`).lean();
		const open = await StockHoldModel.find({ variantId: 'v_1', status: 'open' }).lean();
		return {
			pieces: [stock?.quantity, place?.onHand],
			held: [stock?.held, place?.held, open.reduce((sum, hold) => sum + Number(hold.quantity), 0)],
		};
	};

	it('takes the sale and the goods back, leaves March’s GST paid, and the refund clears the buyer', async () => {
		const businessId = await sold('cc_goods');
		on(DELIVERED);
		await service(app, AdminBusinessReceiptsController).receipt(
			businessId,
			BusinessReceiptWrite.parse({
				method: 'bankTransfer',
				amountINR: 5_250,
				reference: 'UTR 500',
				receivedOn: DELIVERED,
			}),
			owner,
		);
		const draft = await cameBack('cc_goods', LATE);
		expect(draft).toMatchObject({ status: 'draft', commercial: true, deadline: LAST_DAY });
		const before = await shop.trial(LATE);
		const issued = await issue(draft, true);
		expect(issued).toMatchObject({ number: 'CC/26-27/000001', commercial: true, date: LATE, totalINR: 5_250 });
		const noted = await shop.trial(LATE);
		expect(moved(before, noted)).toEqual({
			sales_returns: 5_000,
			gst_borne_on_credit_notes: 250,
			debtors_control: -5_250,
			stock_in_hand: 3_000,
			cost_of_goods_sold: -3_000,
		});
		// What the buyer owes is the same on their page, on their statement and in the ledger, before and after the refund.
		expect(await shop.agree(buyers, LATE)).toEqual({ [businessId]: { owesUs: -5_250, weOwe: 0 } });
		await routes().refund(
			issued.id,
			CreditNoteRefundWrite.parse({
				how: 'by_hand',
				method: 'bank_transfer',
				ledgerId: shop.bankId,
				reference: 'UTR 501',
			}),
			owner,
		);
		expect(moved(noted, await shop.trial(LATE))).toEqual({ debtors_control: 5_250, [BANK]: -5_250 });
		expect(await shop.agree(buyers, LATE)).toEqual({ [businessId]: { owesUs: 0, weOwe: 0 } });
	});

	it('is undone by a commercial debit note, its exact opposite, and once', async () => {
		await sold('cc_undone');
		const draft = await cameBack('cc_undone', LATE);
		const before = await shop.trial(LATE);
		const issued = await issue(draft);
		const undo = () => routes().debitNote(issued.id, { reason: 'Sent back by mistake' }, owner);
		const [first, second] = await Promise.allSettled([undo(), undo()]);
		expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
		const made = (first.status === 'fulfilled' ? first : (second as typeof first & { value: never })).value;
		expect(made).toMatchObject({ number: 'CD/26-27/000001', commercial: true, totalINR: 5_250 });
		expect(moved(before, await shop.trial(LATE))).toEqual({});
	});

	it('issued twice at once is issued once, with one number and one voucher', async () => {
		await sold('cc_twice');
		const draft = await cameBack('cc_twice', LATE);
		const answers = await Promise.allSettled([issue(draft), issue(draft)]);
		expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		const saved = (await notes.get(draft.id)) as CreditNote;
		expect(await JournalVoucherModel.countDocuments({ 'source.type': 'creditNote', 'source.id': draft.id })).toBe(
			1,
		);
		expect(saved).toMatchObject({ status: 'issued', number: 'CC/26-27/000003', commercial: true });
	});

	it('a draft written in time and issued after says its kind has changed, then issues as the other kind', async () => {
		await sold('cc_crossed');
		const draft = await cameBack('cc_crossed', LAST_DAY);
		expect(draft).toMatchObject({ commercial: false, date: LAST_DAY });
		on(LATE);
		expect(await routes().get(draft.id)).toMatchObject({ commercial: true });
		expect(await refusal(issue(draft, false))).toBe('credit_note_kind_changed');
		expect(await notes.get(draft.id)).toMatchObject({ status: 'draft', number: null });
		expect(await issue(draft, true)).toMatchObject({ number: 'CC/26-27/000004', commercial: true });
	});

	it('issued on the last day is the GST note it always was', async () => {
		await sold('cn_in_time');
		const draft = await cameBack('cn_in_time', LAST_DAY);
		const before = await shop.trial(LAST_DAY);
		expect(await issue(draft, false)).toMatchObject({ number: 'CN/26-27/000001', commercial: false });
		expect(moved(before, await shop.trial(LAST_DAY))).toEqual({
			sales_returns: 5_000,
			output_cgst: 125,
			output_sgst: 125,
			debtors_control: -5_250,
			stock_in_hand: 3_000,
			cost_of_goods_sold: -3_000,
		});
	});

	it('a price agreed ₹525 lower costs the shop its ₹25 of GST as well', async () => {
		const businessId = await sold('cc_price');
		on(LATE);
		const draft = await returns().priceAdjustment(
			'cc_price',
			PriceAdjustmentWrite.parse({
				lines: [{ lineId: 'cc_price_1', lowerByINR: 525 }],
				reason: 'A pulled thread',
				refundTo: 'customer_account',
			}),
			owner,
		);
		const before = await shop.trial(LATE);
		expect(await issue(draft, true)).toMatchObject({ commercial: true, totalINR: 525 });
		expect(moved(before, await shop.trial(LATE))).toEqual({
			sales_returns: 500,
			gst_borne_on_credit_notes: 25,
			debtors_control: -525,
		});
		expect(await shop.agree(buyers, LATE)).toMatchObject({ [businessId]: { owesUs: 4_725 } });
	});

	it('a damaged piece’s note undone: its hold ends with it, and one let go before leaves as a free piece', async () => {
		const change = async (write: Record<string, unknown>) =>
			(
				await service(app, StockService).adjust(
					StockAdjustmentWrite.parse({
						variantId: 'v_1',
						locationId: shop.storeId,
						note: '',
						requestKey: `hold-${key()}`,
						...write,
					}),
					owner,
				)
			).request?.holdId as string;
		const holdOf = (note: CreditNote) => StockHoldModel.findById(note.lines[0]?.holdId).lean();
		const undone = (note: CreditNote) => routes().debitNote(note.id, { reason: 'The buyer kept the piece' }, owner);

		for (const id of ['cc_held', 'cc_let_go']) await sold(id);
		const [first, second] = [
			await cameBack('cc_held', LATE, 'damaged'),
			await cameBack('cc_let_go', LATE, 'damaged'),
		];
		const before = await stands();
		const pieces = before.pieces[0] as number;
		const held = await issue(first);
		const letGo = await issue(second);
		// A third piece is on a hold of its own: the item's figure would cover a mistake in the other two.
		await change({ action: 'hold', quantity: 1, holdReason: 'photoshoot' });
		expect(await stands()).toEqual({ pieces: [pieces + 2, pieces + 2], held: [3, 3, 3] });
		await change({ action: 'release', quantity: 1, holdId: letGo.lines[0]?.holdId });
		const released = await holdOf(letGo);

		await undone(letGo);
		expect(await stands()).toEqual({ pieces: [pieces + 1, pieces + 1], held: [2, 2, 2] });
		// Who let it go, and when, stays as it was.
		expect(await holdOf(letGo)).toEqual(released);
		await undone(held);
		expect(await stands()).toEqual({ pieces: [pieces, pieces], held: [1, 1, 1] });
		expect(await holdOf(held)).toMatchObject({ status: 'released' });
	});

	/**
	 * One damaged saree credited, undone and credited again from the same return, until it is right. ₹5,250 was paid for it
	 * and ₹1,000 of promotional gift card money was spent on it. The first refund gives both back; the money stays with the
	 * buyer, who owes it again while no note stands, and the promotional money goes off the card when a note is undone, but
	 * for what was spent of it meanwhile: ₹400 before the first debit note, ₹250 at the very moment of the last one.
	 */
	it('a damaged piece credited again after a debit note, and again after the last day: each paper leaves all of it right', async () => {
		const gifts = service(app, GiftCardsService);
		const cards = new MongoGiftCardRepository();
		const transactions = new MongoTransactionManager();
		const returned = service(app, ReturnsService);
		const ID = 'cc_again';
		const businessId = await sold(ID);
		const { card, code } = await gifts.issuePromotional(
			PromotionalGiftCardWrite.parse({
				amountINR: 1_000,
				reason: 'For a parcel that came late',
				expiresOn: '2027-12-31',
			}),
			ACTOR,
		);
		await gifts.add('cus_again', { code });
		const left = async () => (await cards.lotsOfCard(card.id)).reduce((sum, lot) => sum + lot.leftINR, 0);
		/** The lines of the card that say a part could not be taken back, oldest first. */
		const partly = async () =>
			(await cards.entriesOfCard(card.id))
				.filter((entry) => entry.notTakenINR)
				.sort((a, b) => a.at.localeCompare(b.at));
		/** Promotional money spent on an order of the card's holder, as the checkout takes it. */
		const spend = (orderId: string, amountINR: number) =>
			transactions.withTransaction(
				async (context) => {
					const lot = (await cards.lotsOfCard(card.id, context)).find(
						(one) => one.leftINR > 0,
					) as GiftCardLot;
					const order = {
						...(await shop.orderNow(ID)),
						id: orderId,
						orderNumber: orderId,
						userId: 'cus_again',
					};
					return gifts.take(order, [{ lot, paise: rs(amountINR) }], { soldTakes: 0 }, context, new Date());
				},
				{ apart: true },
			);
		const { discounts } = await spend(ID, 1_000);
		await OrderModel.updateOne({ _id: ID }, { $set: { giftCardDiscounts: discounts } });
		const paid = (reference: string, receivedOn: string) =>
			service(app, AdminBusinessReceiptsController).receipt(
				businessId,
				BusinessReceiptWrite.parse({ method: 'bankTransfer', amountINR: 5_250, reference, receivedOn }),
				owner,
			);
		const refunded = (note: CreditNote, reference: string) => {
			shop.minute();
			const how = { how: 'by_hand', method: 'bank_transfer', ledgerId: shop.bankId, reference };
			return routes().refund(note.id, CreditNoteRefundWrite.parse(how), owner);
		};
		on(DELIVERED);
		await paid('UTR 600', DELIVERED);

		const empty = await stands();
		const [pieces, held] = [empty.pieces[0] as number, empty.held[0] as number];
		/** Everything a credit note or its undoing touches, and that every place that says it says the same. */
		const all = async (returnId: string) => {
			const order = await shop.orderNow(ID);
			const entry = await returned.getReturn(returnId);
			const standing = (order.promoBacks ?? []).filter((back) => !back.undoneAt);
			const onCard = await left();
			expect((await cards.entriesOfCard(card.id)).reduce((sum, { amountINR }) => sum + amountINR, 0)).toBe(
				onCard,
			);
			expect((await cards.getCard(card.id))?.leftINR).toBe(onCard);
			expect(order.giftCardDiscounts?.[0]?.refundedINR).toBe(
				standing.reduce((sum, back) => sum + back.amountINR, 0),
			);
			return {
				stock: await stands(),
				return: [entry.status, entry.creditNoteId],
				// One piece bought, and one sent back, whichever paper stands.
				asked: (await returned.view(ID)).returnable.map((line) => [line.bought, line.returnedBefore]),
				owes: [order.balance?.dueINR, await shop.businesses.receivableINR(businessId)],
				given: standing.map((back) => back.amountINR),
				left: onCard,
			};
		};
		const there = { pieces: [pieces + 1, pieces + 1], held: [held + 1, held + 1, held + 1] };
		const sold5250 = { owes: [5_250, 5_250], stock: empty, asked: [[1, 1]] };
		const credited = { owes: [0, 0], stock: there, asked: [[1, 1]] };

		const draft = await cameBack(ID, LAST_DAY, 'damaged');
		const returnId = draft.returnId as string;
		const again = () => {
			shop.minute();
			return returned.fromReturn(returnId, OWNER_ID);
		};
		const undo = (note: CreditNote) => routes().debitNote(note.id, { reason: 'Issued for the wrong piece' }, owner);
		const beforeIt = await shop.trial(LAST_DAY);

		// The first note, in time, and its refund: ₹5,250 by bank and ₹1,000 back on the card.
		const first = await issue(draft, false);
		await refunded(first, 'UTR 601');
		expect(await all(returnId)).toMatchObject({ ...credited, given: [1_000], left: 1_000 });
		const withNote = await shop.trial(LAST_DAY);

		// ₹400 of it is spent; the debit note, stopped at its last line and then run twice by the driver, is made once.
		await spend('ord_again_1', 400);
		shop.minute();
		const { line } = await oneWithItsLine('debitNote.issue', () => undo(first));
		expect(line.metadata).toMatchObject({ promoTakenBackINR: 600, promoNotTakenBackINR: 400 });
		const undone = { ...sold5250, return: ['checked', null], given: [400], left: 0 };
		expect(await all(returnId)).toEqual(undone);
		expect(await partly()).toMatchObject([
			{ kind: 'refund_undone', amountINR: -600, notTakenINR: 400, customerId: 'cus_again', promotional: true },
		]);
		// The money refunded stands, and the buyer owes it.
		expect(moved(beforeIt, await shop.trial(LAST_DAY))).toEqual({ debtors_control: 5_250, [BANK]: -5_250 });

		// The same return credited again, still in time: nothing is left to refund in money, and the rest goes back on the card.
		const second = await issue(await again(), false);
		const creditedAgain = { ...credited, given: [400, 600], left: 600 };
		expect(await all(returnId)).toEqual({ ...creditedAgain, return: ['credit_note', second.id] });
		expect(moved(withNote, await shop.trial(LAST_DAY))).toEqual({});
		// Cancelled: as the debit note left it.
		shop.minute();
		await routes().cancel(second.id, { reason: 'Issued too early' }, owner);
		expect(await all(returnId)).toEqual(undone);

		// A third, and its debit note pressed twice at the same moment: undone once.
		const third = await issue(await again(), false);
		expect(await all(returnId)).toEqual({ ...creditedAgain, return: ['credit_note', third.id] });
		shop.minute();
		const pressed = await Promise.allSettled([undo(third), undo(third)]);
		expect(pressed.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(await all(returnId)).toEqual(undone);

		// After the last day the same pieces get a commercial note: this paper's own day decides, not the first one's. The
		// buyer had paid again meanwhile, so this note has money to refund, and the promotional money waits for that.
		on(LATE);
		await paid('UTR 602', LATE);
		const late = await again();
		expect(late).toMatchObject({ commercial: true, deadline: LAST_DAY });
		const beforeLate = await shop.trial(LATE);
		const fourth = await issue(late, true);
		expect(await all(returnId)).toMatchObject({ stock: there, given: [400], left: 0 });
		expect(moved(beforeLate, await shop.trial(LATE))).toEqual({
			sales_returns: 5_000,
			gst_borne_on_credit_notes: 250,
			debtors_control: -5_250,
			stock_in_hand: 3_000,
			cost_of_goods_sold: -3_000,
		});

		await refunded(fourth, 'UTR 603');
		expect(await all(returnId)).toMatchObject(creditedAgain);

		// ₹250 is spent between the debit note's look at the card and its taking: it looks again, and takes what is left.
		shop.minute();
		const lotsOfCard = MongoGiftCardRepository.prototype.lotsOfCard;
		let meanwhile = 0;
		const looks = vi.spyOn(MongoGiftCardRepository.prototype, 'lotsOfCard').mockImplementation(async function (
			this: MongoGiftCardRepository,
			...asked
		) {
			const lots = await lotsOfCard.apply(this, asked);
			meanwhile += 1;
			if (meanwhile === 1) await spend('ord_again_2', 250);
			return lots;
		});
		await undo(fourth).finally(() => looks.mockRestore());
		expect(await all(returnId)).toEqual({ ...sold5250, return: ['checked', null], given: [400, 250], left: 0 });
		expect(await partly()).toMatchObject([
			{ amountINR: -600, notTakenINR: 400 },
			{ amountINR: -350, notTakenINR: 250 },
		]);

		// Credited for good: of the ₹1,000, ₹650 was spent and ₹350 is on the card.
		const fifth = await issue(await again(), true);
		expect(await all(returnId)).toEqual({
			...credited,
			return: ['credit_note', fifth.id],
			given: [400, 250, 350],
			left: 350,
		});
	});

	it('is in no GST return: December’s GSTR-1 and GSTR-3B are without all of them', async () => {
		on(NEXT_MONTH);
		const gst = service(app, GstReturnsService);
		const month = (at: string) => ({ gstRegistrationId: 'gst_one', month: `2026-${at}` });
		/** GSTR-1 of a month prepared, checked, approved and filed: each month waits for the one before it. */
		const filed = async (at: string) => {
			let draft = await gst.prepare(GstReturnPrepare.parse({ ...month(at), returnType: 'GSTR-1' }), owner);
			for (const to of ['checked', 'approved'] as const)
				draft = await gst.step(draft.id, { to, version: draft.version }, owner);
			await service(app, LedgerService).markFiled(
				GstReturnFilingWrite.parse({
					...month(at),
					returnType: 'GSTR-1',
					arn: `AA19${at}261234567`,
					filedOn: NEXT_MONTH,
				}),
				owner,
			);
			return JSON.stringify(draft.portal);
		};
		for (const at of ['03', '04', '05', '06', '07', '08', '09', '10']) await filed(at);
		// The note issued on the last day is in November's, as it always was.
		const november = JSON.parse(await filed('11')) as {
			b2cs: Record<string, unknown>[];
			doc_issue: { doc_det: { doc_num: number; docs: Record<string, unknown>[] }[] };
		};
		const papers = (row: number) => november.doc_issue.doc_det.find(({ doc_num }) => doc_num === row)?.docs;
		// So are the notes of the piece credited again, one of them cancelled, and the debit notes that undid the others.
		expect(papers(5)).toMatchObject([
			{ from: 'CN/26-27/000001', to: 'CN/26-27/000004', totnum: 4, cancel: 1, net_issue: 3 },
		]);
		expect(papers(4)).toMatchObject([
			{ from: 'DN/26-27/000001', to: 'DN/26-27/000002', totnum: 2, cancel: 0, net_issue: 2 },
		]);
		// The buyers have no GSTIN, so table 7 has the money: each undone note and its debit note leave nothing in it. A
		// note's line for its share of the delivery charge has ₹0 and the rate 0, so it adds nothing to any other rate.
		const [goods, others] = [5, 0].map((rate) => november.b2cs.filter(({ rt }) => rt === rate));
		expect(goods).toMatchObject([{ txval: -5_000, iamt: 0, camt: -125, samt: -125 }]);
		expect(others?.every(({ txval, iamt, camt, samt }) => !txval && !iamt && !camt && !samt)).toBe(true);
		expect(november.b2cs).toHaveLength(1 + (others?.length ?? 0));
		const december = await filed('12');
		expect(december).not.toMatch(/C[NCD]\/26-27/);
		expect(december).not.toContain('520852');
		const gstr3b = await gst.prepare(GstReturnPrepare.parse({ ...month('12'), returnType: 'GSTR-3B' }), owner);
		// 3.1(a), what was sold less what came back: nothing sold in December, and nothing taken off for the late notes.
		expect(gstr3b.portal).toMatchObject({ sup_details: { osup_det: { txval: 0, iamt: 0, camt: 0, samt: 0 } } });
	});

	it('keeps the ledger of the GST borne among the indirect expenses, made once', async () => {
		const { ledgers, groups } = await new MongoGeneralLedgerRepository().chart();
		const borne = ledgers.filter((ledger) => ledger.name === 'GST borne on late credit notes');
		expect(borne).toHaveLength(1);
		expect(groups.find((group) => group.id === borne[0]?.groupId)?.systemKey).toBe('indirect_expenses');
	});
});
