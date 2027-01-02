import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	getMongoose,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	LocationModel,
	MongoPurchaseEntryRepository,
	MongoPurchaseReturnRepository,
	MongoSearchOutboxRepository,
	ProductModel,
	ProductVariantModel,
	PurchaseInvoiceModel,
	PurchaseReturnModel,
	SearchOutboxModel,
	SupplierBillKeyModel,
} from '@saha-textile/adapters-db-mongo';
import {
	DraftProductFromLine,
	type PurchaseEntry,
	type PurchaseReturn,
	PurchaseReturnUndoWrite,
	PurchaseReturnWrite,
	purchaseWarningKey,
	StockAdjustmentWrite,
} from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseItemsService } from '../src/purchasing/purchase-items.service';
import { PurchaseReturnUndoService } from '../src/purchasing/purchase-return-undo.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import { StockAdjustmentPages } from '../src/purchasing/stock-adjustment-pages';
import { StockService } from '../src/purchasing/stock.service';
import {
	addStaff,
	type Books,
	bootOn,
	canRun,
	gstin,
	key,
	OWNER_ID,
	owner,
	refusal,
	service,
	shutDown,
} from './accuracy/boot';
import { type Bought, buy, checkedBill } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { nothingOfItStays, oneWithItsLine } from './accuracy/line-with-step';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * What a purchase changes is changed whole, on the whole API and the replica set: the goods, the back-in-stock day, the
 * request to read the products for the search again and the line in the edit log are saved together or not at all. Each
 * was a save of its own once: a server that stopped in between lost a product's back-in-stock day, left a new design out
 * of the search until the nightly check, or deleted a return draft without a word in the edit log.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_whole_purchases_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/whole-purchases-replica-set.test.ts
 */
const DATABASE = 'saha_textile_whole_purchases_test';
const { tant, banarasi, kurta } = CATALOGUE;
/** The server stops when the search is asked to read the products again. */
const AT_THE_SEARCH: [MongoSearchOutboxRepository, 'request'] = [MongoSearchOutboxRepository.prototype, 'request'];

describe.skipIf(!canRun())('what a purchase changes is one step', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let locationId = '';
	let supplierId = '';
	let bills = 0;
	const entries = () => service(app, PurchaseEntriesService);
	const returns = () => service(app, PurchaseReturnsService);
	const bill = (lines: Bought[]) => ({
		supplierId,
		locationId,
		number: `WP-${(bills += 1)}`,
		date: '2026-08-10',
		lines,
	});
	const bought = async (variantId: string, quantity: number): Promise<PurchaseEntry> =>
		(await buy(app, bill([{ variantId, quantity, unitPriceINR: 500 }]))).entry;
	/** The products the search has still to read again. */
	const waiting = async () =>
		(await SearchOutboxModel.find({ doneAt: null }).sort({ _id: 1 }).lean<{ _id: string }[]>()).map(
			({ _id }) => _id,
		);
	const draftFrom = (entry: PurchaseEntry): Promise<PurchaseReturn> =>
		returns().create(
			PurchaseReturnWrite.parse({
				purchaseEntryId: entry.id,
				locationId,
				reason: 'quality_after_accepting',
				lines: [{ entryLineId: entry.lines[0]?.lineId, quantity: 1 }],
			}),
			OWNER_ID,
			owner,
		);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId: locationId } = await oneStore(app, '2026-04-01'));
		// The website sells what the store holds: goods at a place off it bring no product back in stock.
		await LocationModel.updateOne({ _id: locationId }, { $set: { shipsOnline: true } });
		await addCatalogue();
		const pan = 'AAACP1234A';
		supplierId = (await supplierOf(app, 'Phulia Weavers', { kind: 'regular', gstin: gstin('19', pan), pan })).id;
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	it('a bill posted: the goods, the day a sold-out product came back, and the search', async () => {
		const { productId, variantId } = tant;
		await bought(variantId, 2);
		// Both are gone, and two kept pieces are still owed: three that come in leave one to sell.
		await ProductVariantModel.updateOne({ _id: variantId }, { $set: { 'stock.quantity': 0, 'stock.held': 2 } });
		const dayBack = async () =>
			(await ProductModel.findById(productId).lean())?.backInStockAt?.toISOString() ?? null;
		expect(await dayBack()).toBeNull();
		const checked = await checkedBill(
			app,
			bill([
				{ variantId, quantity: 2, unitPriceINR: 500 },
				{ variantId, quantity: 1, unitPriceINR: 500 },
			]),
		);
		const { warnings } = await entries().postPreview(checked.id, owner);
		const press = { acceptWarningCodes: warnings.map(purchaseWarningKey), requestKey: `post-${key()}` };
		const post = () => entries().post(checked.id, press, owner);
		await SearchOutboxModel.deleteMany({});

		await nothingOfItStays(AT_THE_SEARCH, post);
		expect(await PurchaseInvoiceModel.findById(checked.id).lean()).toMatchObject({ status: 'checked' });

		const posted = await post();
		expect(await dayBack()).toBe(posted.postedAt);
		expect(await waiting()).toEqual([productId]);
		// Pressed again: the same entry, and the day stays.
		expect((await post()).number).toBe(posted.number);
		expect(await dayBack()).toBe(posted.postedAt);
	});

	it('a bill voided: the goods taken out again, off what the product has received too, and the search', async () => {
		const received = async () =>
			(await ProductModel.findById(banarasi.productId).lean())?.lifetimeUnitsReceived ?? 0;
		expect(await received()).toBe(0);
		const entry = await bought(banarasi.variantId, 3);
		expect(await received()).toBe(3);
		const undo = () => entries().void(entry.id, { reason: 'Typed twice' }, OWNER_ID);
		await SearchOutboxModel.deleteMany({});
		await nothingOfItStays(AT_THE_SEARCH, undo);
		expect(await undo()).toMatchObject({ status: 'void' });
		expect(await waiting()).toEqual([banarasi.productId]);
		expect(await refusal(undo())).toBe('void_posted_only');
		expect(await received()).toBe(0);
	});

	it('a return sent to the supplier, and taken back: the pieces, the books and the search', async () => {
		const doc = await draftFrom(await bought(kurta.variantId, 5));
		const send = () =>
			returns().send(doc.id, { courier: null, docket: null, requestKey: `send-${doc.id}` }, OWNER_ID, owner);
		await SearchOutboxModel.deleteMany({});
		await nothingOfItStays(AT_THE_SEARCH, send);
		const sent = await send();
		expect(sent.status).toBe('sent');
		expect(await waiting()).toEqual([kurta.productId]);

		const undo = () =>
			service(app, PurchaseReturnUndoService).undo(
				doc.id,
				PurchaseReturnUndoWrite.parse({ how: 'never_left', reason: 'Sent by mistake', version: sent.version }),
				owner,
			);
		await SearchOutboxModel.deleteMany({});
		await nothingOfItStays(AT_THE_SEARCH, undo);
		expect((await undo()).status).toBe('cancelled');
		expect(await waiting()).toEqual([kurta.productId]);
		expect(await refusal(undo())).toBe('purchase_return_undo_not_sent');
	});

	it('a bill draft deleted once for two presses, and not one posted meanwhile, whose bill stays in the register', async () => {
		const typed = () => checkedBill(app, bill([{ variantId: kurta.variantId, quantity: 1, unitPriceINR: 500 }]));
		const lines = () => AuditLogModel.countDocuments({ action: 'purchase.entry.delete' });
		const registered = (id: string) => SupplierBillKeyModel.countDocuments({ holderId: id });
		const first = await typed();
		expect(await registered(first.id)).toBeGreaterThan(0);
		const had = await lines();
		const pressed = await raceAtOnce(2, () => entries().remove(first.id, OWNER_ID));
		expect(pressed.filter((one) => one.ok)).toHaveLength(1);
		expect([await registered(first.id), await lines()]).toEqual([0, had + 1]);

		// Somebody posts it after this person's press was read: it keeps its place in the register, and no line says it
		// was deleted.
		const second = await typed();
		const { findById } = MongoPurchaseEntryRepository.prototype;
		vi.spyOn(MongoPurchaseEntryRepository.prototype, 'findById').mockImplementationOnce(async function (
			this: MongoPurchaseEntryRepository,
			...asked
		) {
			const read = await findById.apply(this, asked);
			await PurchaseInvoiceModel.collection.updateOne(
				{ _id: second.id as never },
				{ $set: { status: 'posted' } },
			);
			return read;
		});
		expect(await refusal(entries().remove(second.id, OWNER_ID))).toBe('entry_delete_draft_only');
		expect(await registered(second.id)).toBeGreaterThan(0);
		expect([await PurchaseInvoiceModel.countDocuments({ _id: second.id }), await lines()]).toEqual([1, had + 1]);
	});

	it('a return draft deleted with its line, once for two presses, and not one that is sent meanwhile', async () => {
		const entry = await bought(kurta.variantId, 5);
		const first = await draftFrom(entry);
		const { line } = await oneWithItsLine('purchase.return.delete', () => returns().remove(first.id, OWNER_ID));
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: first.id });

		const second = await draftFrom(entry);
		const lines = () => AuditLogModel.countDocuments({ action: 'purchase.return.delete' });
		const had = await lines();
		const pressed = await raceAtOnce(2, () => returns().remove(second.id, OWNER_ID));
		expect(pressed.filter((one) => one.ok)).toHaveLength(1);
		expect(await lines()).toBe(had + 1);
		expect(await PurchaseReturnModel.countDocuments({ _id: { $in: [first.id, second.id] } })).toBe(0);

		// Somebody sends it after this person's press was read: it stays, and no line says it was deleted.
		const third = await draftFrom(entry);
		const { findById } = MongoPurchaseReturnRepository.prototype;
		vi.spyOn(MongoPurchaseReturnRepository.prototype, 'findById').mockImplementationOnce(async function (
			this: MongoPurchaseReturnRepository,
			...asked
		) {
			const read = await findById.apply(this, asked);
			await PurchaseReturnModel.collection.updateOne({ _id: third.id as never }, { $set: { status: 'sent' } });
			return read;
		});
		expect(await refusal(returns().remove(third.id, OWNER_ID))).toBe('return_sent_stays');
		expect([await PurchaseReturnModel.countDocuments({ _id: third.id }), await lines()]).toEqual([1, had + 1]);
	});

	it('a write-off somebody has to approve: the request and its line', async () => {
		await bought(banarasi.variantId, 2);
		const clerk = await addStaff(app, 'adm_rina', 'Rina Das', ['stock.adjust'], [locationId]);
		const write = StockAdjustmentWrite.parse({
			variantId: banarasi.variantId,
			locationId,
			action: 'remove',
			quantity: 1,
			reasonCode: 'damage',
			note: 'Stained in the store-room',
			requestKey: `ask-${key()}`,
		});
		const { done, line } = await oneWithItsLine('stock.adjustment.request', () =>
			service(app, StockService).adjust(write, clerk),
		);
		expect([done.outcome, line.entityId]).toEqual(['requested', done.request?.id]);
	});

	it('pieces added by hand and taken out again: the very pieces, at the value the books have them at', async () => {
		const { variantId } = kurta;
		for (const unitPriceINR of [300, 700]) await buy(app, bill([{ variantId, quantity: 2, unitPriceINR }]));
		const today = istDay(new Date());
		const stands = async () => ({
			onHand: (await ProductVariantModel.findById(variantId).lean())?.stock?.quantity,
			layers: (
				await InventoryCostLayerModel.find({ variantId, quantityRemaining: { $gt: 0 } })
					.sort({ _id: 1 })
					.lean()
			).map((layer) => [String(layer._id), layer.quantityRemaining, layer.unitCostINR]),
			books: await books.trial(today),
		});
		const adjust = (action: 'add' | 'remove', quantity: number) =>
			service(app, StockService).adjust(
				StockAdjustmentWrite.parse({
					variantId,
					locationId,
					action,
					quantity,
					reasonCode: 'manual_recount_correction',
					note: 'Found behind the rack',
					requestKey: `adjust-${key()}`,
				}),
				owner,
			);
		const reverse = (id: string | undefined) =>
			service(app, StockAdjustmentPages).reverse(String(id), { reason: 'They were counted twice' }, owner);

		const before = await stands();
		const { request } = await adjust('add', 2);
		const with2 = await stands();
		expect(with2.onHand).toBe((before.onHand as number) + 2);
		expect(with2.books).not.toEqual(before.books);
		const back = await oneWithItsLine('stock.adjustment.reverse', () => reverse(request?.id));
		expect(await stands()).toEqual(before);
		// Both rows of the stock ledger carry the number of their own paper.
		const rows = await InventoryLedgerModel.find({ variantId, referenceType: 'stock_adjustment' })
			.sort({ _id: 1 })
			.lean();
		expect(new Map(rows.map((row) => [row.quantityDelta, row.referenceNumber]))).toEqual(
			new Map([
				[2, request?.number],
				[-2, back.done.number],
			]),
		);

		// One of the two added next is sold or written off since: nothing is reversed, and it says why.
		const again = await adjust('add', 2);
		await adjust('remove', (before.onHand as number) + 1);
		const left = await stands();
		expect(left.onHand).toBe(1);
		expect(await refusal(reverse(again.request?.id))).toBe('stock_moved_meanwhile');
		expect(await stands()).toEqual(left);
	});

	it('a new design from a bill: the draft product, and the search', async () => {
		const add = () =>
			service(app, PurchaseItemsService).createDraftProduct(
				DraftProductFromLine.parse({
					name: 'Peacock Baluchari',
					categoryId: 'cat_acc_sarees',
					sellingPriceINR: 1_200,
					skuPrefix: 'ACC-NEW-',
				}),
				OWNER_ID,
			);
		await SearchOutboxModel.deleteMany({});
		await nothingOfItStays(AT_THE_SEARCH, add);
		const option = await add();
		expect(option?.title).toBe('Peacock Baluchari');
		expect(await waiting()).toEqual([option?.productId]);
	});
});
