import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DATA_MIGRATIONS, getMongoose, LocationStockModel } from '@saha-textile/adapters-db-mongo';
import {
	GstRegistrationWrite,
	type PurchaseEntry,
	type PurchaseReturn,
	PurchaseReturnUndoWrite,
	PurchaseReturnWrite,
} from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseReturnUndoService } from '../src/purchasing/purchase-return-undo.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import {
	bootOn,
	type Books,
	canRun,
	gstin,
	key,
	OWNER_ID,
	owner,
	refusal,
	rs,
	service,
	shutDown,
} from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { addPlace, receiveStock, sendStock } from './accuracy/moving';
import { ONE_STORE_PAN, oneStore, supplierOf } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('tr_problem_');

/**
 * Pieces moved between locations still go back to their supplier: from the location they are at, out of the cost layers
 * that hold them there, and back onto the same layers when the return is undone. A purchase of ₹1,000 a saree at 5% GST
 * under one GSTIN, sent to a shop in two transfers, and to the shop and back.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s35_moved_test pnpm --filter @saha-textile/api exec vitest run test/transferred-pieces-go-back-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s35_moved_test';
const { tant, banarasi, kurta } = CATALOGUE;
const step0112 = () => DATA_MIGRATIONS.find((step) => step.id === '0112-transferred-pieces-entry')?.up();

describe.skipIf(!canRun())('pieces moved between locations go back to their supplier', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let warehouse = '';
	let shop = '';
	let otherGstin = '';
	let supplierId = '';
	/** Today in India, where the books are kept: before 05:30 it is still yesterday in UTC. */
	const today = () => istDay(new Date());

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId: warehouse } = await oneStore(app, '2026-04-01'));
		await service(app, CompanyService).saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: gstin('19', ONE_STORE_PAN, '2'),
				legalName: 'Second business',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_two',
		);
		shop = await addPlace(app, 'Gariahat shop', 'GRH');
		otherGstin = await addPlace(app, 'Salt Lake studio', 'SLK', 'gst_two');
		await addCatalogue();
		supplierId = (
			await supplierOf(app, 'Phulia Weavers', {
				kind: 'regular',
				gstin: gstin('19', 'AAACP1234A'),
				pan: 'AAACP1234A',
			})
		).id;
	}, 180_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const buyAt = async (number: string, variantId: string, quantity: number) =>
		(
			await buy(app, {
				supplierId,
				locationId: warehouse,
				number,
				date: '2026-08-10',
				lines: [{ variantId, quantity, unitPriceINR: 1_000 }],
			})
		).entry;
	const onHand = async (variantId: string, place: string) =>
		(await LocationStockModel.findById(`${variantId}:${place}`).lean<{ onHand: number }>())?.onHand ?? 0;
	const layers = async (variantId: string) =>
		(
			await getMongoose()
				.connection.collection('inventoryCostLayers')
				.find({ variantId })
				.sort({ receivedAt: 1, createdAt: 1 })
				.toArray()
		).map((row) => ({
			at: row.locationId === warehouse ? 'warehouse' : row.locationId === shop ? 'shop' : 'studio',
			left: row.quantityRemaining as number,
			entry: (row.purchaseInvoiceId ?? null) as string | null,
		}));
	const returnOf = async (entry: PurchaseEntry, from: string, quantity: number): Promise<PurchaseReturn> => {
		const returns = service(app, PurchaseReturnsService);
		const draft = await returns.create(
			PurchaseReturnWrite.parse({
				purchaseEntryId: entry.id,
				locationId: from,
				reason: 'quality_after_accepting',
				lines: [{ entryLineId: entry.lines[0]?.lineId, quantity }],
			}),
			OWNER_ID,
			owner,
		);
		return returns.send(draft.id, { courier: null, docket: null, requestKey: `send-${key()}` }, OWNER_ID, owner);
	};
	const cancel = (doc: PurchaseReturn, over: Partial<PurchaseReturnUndoWrite>) =>
		service(app, PurchaseReturnUndoService).undo(
			doc.id,
			PurchaseReturnUndoWrite.parse({
				how: 'never_left',
				reason: 'Sent by mistake',
				version: doc.version,
				...over,
			}),
			owner,
		);
	/** What the supplier is owed and the stock is worth, in paise. */
	const money = async () => {
		const trial = await books.trial(today());
		return { stock: trial['Stock in hand'] ?? 0, owed: trial['Trade payables'] ?? trial['Phulia Weavers'] ?? 0 };
	};

	it('go back from the shop, out of both layers two transfers made there, and onto them again when undone', async () => {
		const entry = await buyAt('PW-1', tant.variantId, 10);
		for (const quantity of [4, 3])
			await receiveStock(
				app,
				await sendStock(app, { from: warehouse, to: shop, lines: [{ variantId: tant.variantId, quantity }] }),
			);
		expect(await layers(tant.variantId)).toEqual([
			{ at: 'warehouse', left: 3, entry: entry.id },
			{ at: 'shop', left: 4, entry: entry.id },
			{ at: 'shop', left: 3, entry: entry.id },
		]);
		const [line] = await service(app, PurchaseReturnsService).returnable(
			entry.id,
			'return_goods',
			null,
			null,
			shop,
		);
		expect(line).toMatchObject({ received: 10, onHand: 7, freeToReturn: 7 });

		const before = await money();
		const sent = await returnOf(entry, shop, 6);
		expect(sent).toMatchObject({ status: 'sent', locationId: shop, taxableINR: 6_000, totalINR: 6_300 });
		// Two layers of one age at the shop, 4 and 3: both are drawn, the one at the warehouse is not.
		expect(sent.lines[0]?.drawn).toHaveLength(2);
		expect(sent.lines[0]?.drawn?.reduce((sum, part) => sum + part.quantity, 0)).toBe(6);
		const [atWarehouse, ...atShop] = await layers(tant.variantId);
		expect([atWarehouse?.left, atShop.reduce((sum, row) => sum + row.left, 0)]).toEqual([3, 1]);
		expect(await onHand(tant.variantId, shop)).toBe(1);
		const after = await money();
		expect(after.stock - before.stock).toBe(-rs(6_000));

		await cancel(sent, {});
		expect((await layers(tant.variantId)).map((row) => row.left)).toEqual([3, 4, 3]);
		expect(await onHand(tant.variantId, shop)).toBe(7);
		expect(await money()).toEqual(before);

		// The bill can't be voided while seven of its pieces are at the shop; it can once they are back.
		const void_ = () =>
			service(app, PurchaseEntriesService).void(entry.id, { reason: 'Typed twice by mistake' }, OWNER_ID);
		expect(await refusal(void_())).toContain('void_stock_moved');
	}, 90_000);

	it('go back from the warehouse after a journey to the shop and back, and once more after the supplier sent them back', async () => {
		const entry = await buyAt('PW-2', banarasi.variantId, 5);
		const lines = [{ variantId: banarasi.variantId, quantity: 5 }];
		await receiveStock(app, await sendStock(app, { from: warehouse, to: shop, lines }));
		await receiveStock(app, await sendStock(app, { from: shop, to: warehouse, lines }));
		expect(await layers(banarasi.variantId)).toEqual([
			{ at: 'warehouse', left: 0, entry: entry.id },
			{ at: 'shop', left: 0, entry: entry.id },
			{ at: 'warehouse', left: 5, entry: entry.id },
		]);
		const first = await returnOf(entry, warehouse, 2);
		await cancel(first, { how: 'came_back', on: today(), locationId: warehouse });
		const again = await returnOf(entry, warehouse, 5);
		// Both layers are as old as each other: the three that never left and the two the supplier sent back.
		expect(again.lines[0]?.drawn?.map((part) => part.quantity).sort()).toEqual([2, 3]);
		expect(await onHand(banarasi.variantId, warehouse)).toBe(0);
		await cancel(again, {});

		// Every piece is on the shelf the bill put it on, so the bill can be voided.
		const voided = await service(app, PurchaseEntriesService).void(
			entry.id,
			{ reason: 'Typed twice by mistake' },
			OWNER_ID,
		);
		expect(voided.status).toBe('void');
		expect(await onHand(banarasi.variantId, warehouse)).toBe(0);
		expect((await layers(banarasi.variantId)).every((row) => row.left === 0)).toBe(true);
	}, 90_000);

	it('go back from where they are held when they arrive there damaged', async () => {
		const entry = await buyAt('PW-4', kurta.variantId, 4);
		const arrived = await receiveStock(
			app,
			await sendStock(app, { from: warehouse, to: shop, lines: [{ variantId: kurta.variantId, quantity: 3 }] }),
			{ damaged: 1 },
		);
		const holdId = arrived.lines[0]?.holdId as string;
		const returns = service(app, PurchaseReturnsService);
		const free = async (place: string | null) =>
			(await returns.returnable(entry.id, 'return_goods', holdId, null, place))[0];
		expect(await free(null)).toMatchObject({ freeToReturn: 1, capReason: null });
		expect(await free(warehouse)).toMatchObject({
			freeToReturn: 0,
			capReason: expect.stringContaining('held at another location'),
		});
	}, 60_000);

	it('stay at a location of another GSTIN until they are transferred back', async () => {
		const entry = await buyAt('PW-3', tant.variantId, 2);
		const lines = [{ variantId: tant.variantId, quantity: 2 }];
		// Ten pieces of the first bill are older, so the studio is sent those first: move them away.
		await receiveStock(
			app,
			await sendStock(app, { from: warehouse, to: shop, lines: [{ ...lines[0]!, quantity: 3 }] }),
		);
		await receiveStock(app, await sendStock(app, { from: warehouse, to: otherGstin, lines }));
		const returnable = async (place: string) =>
			(await service(app, PurchaseReturnsService).returnable(entry.id, 'return_goods', null, null, place))[0];
		expect(await returnable(otherGstin)).toMatchObject({
			freeToReturn: 0,
			capReason: expect.stringContaining('another GSTIN'),
		});
		await receiveStock(app, await sendStock(app, { from: otherGstin, to: warehouse, lines }));
		expect(await returnable(warehouse)).toMatchObject({ freeToReturn: 2, capReason: null });
	}, 90_000);

	it('gives pieces transferred before the link their purchase entry back, once (release step 0112)', async () => {
		const collection = getMongoose().connection.collection('inventoryCostLayers');
		const linked = await layers(tant.variantId);
		// As receiving a transfer left them.
		await collection.updateMany(
			{ sourceType: 'transfer' },
			{ $set: { purchaseInvoiceId: null }, $unset: { entryLineId: 1 } },
		);
		expect(await layers(tant.variantId)).not.toEqual(linked);
		expect(await step0112()).toMatch(/given back the purchase entry they were bought on: \d+$/);
		expect(await layers(tant.variantId)).toEqual(linked);
		expect(await step0112()).toBe('every transferred piece whose purchase entry is known already says it');
	}, 60_000);
});
