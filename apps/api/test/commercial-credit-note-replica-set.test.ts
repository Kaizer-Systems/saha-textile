import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	JournalVoucherModel,
	LocationStockModel,
	MongoCreditNoteRepository,
	MongoGeneralLedgerRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShipmentRepository,
	OrderModel,
	ProductVariantModel,
	StockHoldModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BusinessReceiptWrite,
	type CreditNote,
	CreditNoteRefundWrite,
	GstReturnFilingWrite,
	GstReturnPrepare,
	PriceAdjustmentWrite,
	Product,
	ProductVariant,
	ReturnCheck,
	ReturnStart,
	Shipment,
	StockAdjustmentWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdminBusinessReceiptsController } from '../src/admin-orders/admin-orders.controller';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { StockService } from '../src/purchasing/stock.service';
import { ReturnsService } from '../src/returns/returns.service';
import { CreditNotesController, ReturnsController } from '../src/returns/returns.controller';
import { bootOn, canRun, key, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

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
		/** What is there, what the item and its place say they hold, and what its open holds add up to. */
		const stands = async () => {
			const stock = (await ProductVariantModel.findById('v_1').lean())?.stock;
			const place = await LocationStockModel.findById(`v_1:${shop.storeId}`).lean();
			const open = await StockHoldModel.find({ variantId: 'v_1', status: 'open' }).lean();
			return {
				pieces: [stock?.quantity, place?.onHand],
				held: [stock?.held, place?.held, open.reduce((sum, hold) => sum + hold.quantity, 0)],
			};
		};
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
		expect(await filed('11')).toContain('CN/26-27/000001');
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
