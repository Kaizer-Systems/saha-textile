import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoStockReadRepository,
	ProductVariantModel,
	StockHoldModel,
} from '@saha-textile/adapters-db-mongo';
import {
	type PurchaseEntry,
	type PurchaseReturn,
	PurchaseReturnUndoWrite,
	PurchaseReturnWrite,
	StockAdjustmentWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { PurchaseReturnUndoService } from '../src/purchasing/purchase-return-undo.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import { PurchasingSupport } from '../src/purchasing/purchasing-support';
import { StockService } from '../src/purchasing/stock.service';
import { bootOn, canRun, gstin, key, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore, supplierOf } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * Pieces set aside on a hold, whatever happens to that hold while somebody else is taking from it: what an item says it
 * holds is what its open holds add up to, and a piece leaves a hold once. On the whole API and the replica set.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_held_pieces_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/held-pieces-kept-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_held_pieces_test';
const { variantId } = CATALOGUE.kurta;

describe.skipIf(!canRun())('pieces of a hold', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let locationId = '';
	let entry: PurchaseEntry;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId: locationId } = await oneStore(app, '2026-04-01'));
		await addCatalogue();
		const supplier = await supplierOf(app, 'Phulia Weavers', {
			kind: 'regular',
			gstin: gstin('19', 'AAACP1234A'),
			pan: 'AAACP1234A',
		});
		({ entry } = await buy(app, {
			supplierId: supplier.id,
			locationId,
			number: 'PW-1',
			date: '2026-08-10',
			lines: [{ variantId, quantity: 60, unitPriceINR: 500 }],
		}));
	}, 240_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});
	afterEach(() => vi.restoreAllMocks());

	const change = (write: Record<string, unknown>) =>
		service(app, StockService).adjust(
			StockAdjustmentWrite.parse({ variantId, locationId, note: '', requestKey: key(), ...write }),
			owner,
		);
	/** Sets three pieces aside, and three more on a hold of their own: the item's own total covers a mistake in one. */
	const setAside = async (): Promise<string> => {
		const { request } = await change({ action: 'hold', quantity: 3, holdReason: 'damaged' });
		await change({ action: 'hold', quantity: 3, holdReason: 'photoshoot' });
		return request?.holdId as string;
	};
	const release = (holdId: string, quantity: number) => change({ action: 'release', holdId, quantity });
	const draftFrom = (holdId: string, quantity: number): Promise<PurchaseReturn> =>
		service(app, PurchaseReturnsService).create(
			PurchaseReturnWrite.parse({
				purchaseEntryId: entry.id,
				locationId,
				holdId,
				reason: 'quality_after_accepting',
				lines: [{ entryLineId: entry.lines[0]?.lineId, quantity }],
			}),
			OWNER_ID,
			owner,
		);
	const send = (doc: PurchaseReturn): Promise<PurchaseReturn> =>
		service(app, PurchaseReturnsService).send(
			doc.id,
			{ courier: null, docket: null, requestKey: `send-${key()}` },
			OWNER_ID,
			owner,
		);
	const neverLeft = (doc: PurchaseReturn) =>
		service(app, PurchaseReturnUndoService).undo(
			doc.id,
			PurchaseReturnUndoWrite.parse({ how: 'never_left', reason: 'Sent by mistake', version: doc.version }),
			owner,
		);
	const hold = async (id: string) =>
		(await StockHoldModel.findById(id).lean<{ quantity: number; status: string }>()) as {
			quantity: number;
			status: string;
		};
	/** What the item says it holds is what its open holds add up to. */
	const agree = async () => {
		const held = (await ProductVariantModel.findById(variantId).lean<{ stock: { held: number } }>())?.stock.held;
		const open = await StockHoldModel.find({ variantId, status: 'open' }).lean<{ quantity: number }[]>();
		expect(open.reduce((sum, row) => sum + row.quantity, 0)).toBe(held);
	};
	/** A return's send reads the bill's layers twice, the second time right before its step opens. */
	const rightBeforeTheSendingStep = (meanwhile: () => Promise<unknown>) => {
		const real = MongoStockReadRepository.prototype.layersForEntry;
		let reads = 0;
		vi.spyOn(MongoStockReadRepository.prototype, 'layersForEntry').mockImplementation(async function (
			this: MongoStockReadRepository,
			id,
		) {
			reads += 1;
			const last = reads === 2;
			const rows = await real.call(this, id);
			if (last) await meanwhile();
			return rows;
		});
	};

	it('go back to the supplier on one of two returns sent at the same moment, not on both', async () => {
		const damaged = await setAside();
		const [first, second] = [await draftFrom(damaged, 2), await draftFrom(damaged, 2)];
		rightBeforeTheSendingStep(() => send(second));
		expect(await refusal(send(first))).toBe('return_pieces_moved');
		expect(await hold(damaged)).toMatchObject({ quantity: 1, status: 'open' });
		await agree();
	});

	it('do not go back on a return once the hold is released', async () => {
		const damaged = await setAside();
		const draft = await draftFrom(damaged, 2);
		rightBeforeTheSendingStep(() => release(damaged, 3));
		expect(await refusal(send(draft))).toBe('hold_closed');
		expect((await hold(damaged)).status).toBe('released');
		await agree();
	});

	it('are released once, when two people release them at the same moment', async () => {
		const damaged = await setAside();
		const real = PurchasingSupport.prototype.nameOf;
		let asked = 0;
		// Asked for once the release is checked, before its step opens.
		vi.spyOn(PurchasingSupport.prototype, 'nameOf').mockImplementation(async function (
			this: PurchasingSupport,
			id,
		) {
			asked += 1;
			if (asked === 1) await release(damaged, 3);
			return real.call(this, id);
		});
		expect(await refusal(release(damaged, 3))).toBe('adjust_hold_closed');
		expect((await hold(damaged)).status).toBe('released');
		await agree();
	});

	it('come back held, each return its own pieces, when another return emptied the hold after it', async () => {
		const damaged = await setAside();
		const first = await send(await draftFrom(damaged, 2));
		const second = await send(await draftFrom(damaged, 1));
		expect((await hold(damaged)).status).toBe('returned');
		await neverLeft(first);
		expect(await hold(damaged)).toMatchObject({ quantity: 2, status: 'open' });
		await agree();
		await neverLeft(second);
		expect(await hold(damaged)).toMatchObject({ quantity: 3, status: 'open' });
		await agree();
	});

	it('come back held, on a hold that can be released, when the rest of it was released since', async () => {
		const damaged = await setAside();
		const sent = await send(await draftFrom(damaged, 2));
		await release(damaged, 1);
		await neverLeft(sent);
		expect(await hold(damaged)).toMatchObject({ quantity: 2, status: 'open' });
		await agree();
		await release(damaged, 2);
		await agree();
	});
});
