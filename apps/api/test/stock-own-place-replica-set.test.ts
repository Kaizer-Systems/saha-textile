import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, LocationStockModel } from '@saha-textile/adapters-db-mongo';
import {
	LocationWrite,
	StockAdjustmentWrite,
	TransferPackWrite,
	TransferReceiveWrite,
	TransferRequestWrite,
	TransferUndoWrite,
} from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { LocationsService } from '../src/locations/locations.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { StockApprovalsService } from '../src/purchasing/stock-approvals.service';
import { StockService } from '../src/purchasing/stock.service';
import { TransfersService } from '../src/transfers/transfers.service';
import {
	addStaff,
	bootOn,
	type Books,
	canRun,
	key,
	OWNER_ID,
	owner,
	principal,
	refusal,
	rs,
	service,
	shutDown,
} from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore } from './accuracy/one-store';
import { sideBySide } from './accuracy/side-by-side';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * A place gives out only the pieces it has: a write-off approved after they left, two approvals at once for a store's
 * last pieces, and two transfers at once for the last piece. The company's other pieces, at another place, never cover
 * it. Every round: the store never goes below nothing, and the cost layers and the books hold what is on the shelves.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s35_places_test pnpm --filter @saha-textile/api exec vitest run test/stock-own-place-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s35_places_test';
const ROUNDS = 30;
const SAREE = CATALOGUE.tant;
const COST = 1_000;

describe.skipIf(!canRun())('a place gives out only the pieces it has', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let warehouse = '';
	let store = '';
	let asker = principal('adm_asks', ['stock.adjust']);
	/** Today in India, where the books are kept: before 05:30 it is still yesterday in UTC. */
	const today = () => istDay(new Date());

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId: warehouse } = await oneStore(app, '2026-04-01'));
		store = (
			await service(app, LocationsService).create(
				LocationWrite.parse({
					name: 'Gariahat store',
					shortCode: 'GRH',
					warehouse: false,
					store: true,
					shipsOnline: false,
					address: '1 Gariahat Road',
					pin: '700019',
					city: 'Kolkata',
					stateCode: '19',
					gstRegistrationId: 'gst_one',
				}),
				OWNER_ID,
			)
		).id;
		asker = await addStaff(app, 'adm_asks', 'Store manager', ['stock.view', 'stock.adjust'], [warehouse, store]);
		await addCatalogue();
		await service(app, OpeningStockService).post(
			[{ row: 1, sku: SAREE.sku, quantity: 200, unitCostINR: COST, receivedOn: '2026-03-31', note: '' }],
			`opening-${key()}`,
			OWNER_ID,
		);
	}, 180_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const at = async (place: string) => {
		const row = await LocationStockModel.findById(`${SAREE.variantId}:${place}`).lean<{
			onHand: number;
			held: number;
			reserved: number;
		}>();
		return { onHand: row?.onHand ?? 0, held: row?.held ?? 0, reserved: row?.reserved ?? 0 };
	};
	/** Pieces the open cost layers still hold, at every place. */
	const layered = async () => {
		const rows = await getMongoose()
			.connection.collection('inventoryCostLayers')
			.find({ variantId: SAREE.variantId })
			.toArray();
		return rows.reduce((sum, row) => sum + Number(row.quantityRemaining), 0);
	};
	const agrees = async () => {
		const onHand = (await at(warehouse)).onHand + (await at(store)).onHand;
		expect(await layered()).toBe(onHand);
		return onHand;
	};
	/** Sends pieces from the warehouse to the store: they are on their way. */
	const dispatched = async (quantity: number) => {
		const transfers = service(app, TransfersService);
		const sent = await transfers.send(
			TransferRequestWrite.parse({
				fromLocationId: warehouse,
				toLocationId: store,
				lines: [{ variantId: SAREE.variantId, quantity }],
			}),
			owner,
		);
		return transfers.pack(
			sent.id,
			TransferPackWrite.parse({
				lines: sent.lines.map((line) => ({ lineId: line.lineId, packed: line.quantity })),
				vehicle: 'WB 26 C 4411',
				boxes: 1,
				sealNumber: 'SEAL-1',
				version: sent.version,
				dispatch: true,
			}),
			owner,
		);
	};
	/** Sends pieces from the warehouse to the store and receives them there. */
	const stockStore = async (quantity: number) => {
		const gone = await dispatched(quantity);
		await service(app, TransfersService).receive(
			gone.id,
			TransferReceiveWrite.parse({
				lines: gone.lines.map((line) => ({ lineId: line.lineId, arrived: line.quantity, damaged: 0 })),
				version: gone.version,
			}),
			owner,
		);
	};
	const change = (action: 'remove' | 'add', quantity: number, place: string, who = owner) =>
		service(app, StockService).adjust(
			StockAdjustmentWrite.parse({
				variantId: SAREE.variantId,
				action,
				quantity,
				reasonCode: action === 'remove' ? 'lost_missing' : 'manual_recount_correction',
				note: 'Counted at the shelf.',
				locationId: place,
				requestKey: key(),
			}),
			who,
		);
	const ask = async (quantity: number) => {
		const asked = await change('remove', quantity, store, asker);
		expect(asked.outcome).toBe('requested');
		return asked.request?.id as string;
	};
	const approve = (id: string) => service(app, StockApprovalsService).approve(id, owner);
	/** Empties the store, so each round starts from nothing there. */
	const emptyStore = async () => {
		const { onHand } = await at(store);
		if (onHand > 0) await change('remove', onHand, store);
	};

	it('takes a transfer on its way back whole, its step reading one thing at a time', async () => {
		const [there, value] = [await at(warehouse), await books.trial(today())];
		const gone = await dispatched(3);
		expect(await at(warehouse)).toMatchObject({ onHand: there.onHand - 3 });
		const together = sideBySide();
		const undone = await service(app, TransfersService).undo(
			gone.id,
			TransferUndoWrite.parse({ how: 'never_left', reason: 'Put on the wrong van', version: gone.version }),
			owner,
		);
		expect(together).toEqual([]);
		expect(undone.status).toBe('cancelled');
		expect([await at(warehouse), await books.trial(today())]).toEqual([there, value]);
		await agrees();
	});

	it('refuses a write-off whose pieces have left the store, saying how many are there now', async () => {
		await stockStore(2);
		expect(await at(store)).toMatchObject({ onHand: 2 });
		const asked = await ask(2);
		await change('remove', 2, store);
		const before = await books.trial(today());
		expect(await at(store)).toMatchObject({ onHand: 0 });

		await expect(approve(asked)).rejects.toMatchObject({
			response: {
				issues: [
					{
						code: 'stock_short_here',
						message:
							'Gariahat store has 0 of ACC-TNT-01 free now: 0 on hand, 0 held and 0 kept for orders. Nothing was changed.',
						params: { place: 'Gariahat store', sku: SAREE.sku, freeQty: 0, onHandQty: 0 },
					},
				],
			},
		});
		// The warehouse's pieces did not cover it: nothing moved, and the books hold what they held.
		expect(await at(store)).toMatchObject({ onHand: 0 });
		expect(await agrees()).toBe(198);
		const after = await books.trial(today());
		expect(after).toEqual(before);
		expect(after['Stock in hand']).toBe(rs(-2 * COST));
		await service(app, StockApprovalsService).reject(asked, 'Already written off', owner);
	}, 60_000);

	it(`applies one of two approvals at once for the store's last pieces, ${ROUNDS} rounds`, async () => {
		await change('add', 100, warehouse);
		for (let round = 0; round < ROUNDS; round += 1) {
			await stockStore(2);
			const before = await agrees();
			const asked = [await ask(2), await ask(2)];
			const runs = await raceAtOnce(2, (index: number) => approve(asked[index] as string));
			expect(runs.filter((run) => run.ok)).toHaveLength(1);
			const lost = runs.find((run) => !run.ok);
			expect(await refusal(Promise.reject(lost && !lost.ok ? lost.error : null))).toBe('stock_short_here');
			expect(await at(store)).toEqual({ onHand: 0, held: 0, reserved: 0 });
			expect(await agrees()).toBe(before - 2);
		}
	}, 300_000);

	it(`keeps the store's last piece for one of two transfers at once, ${ROUNDS} rounds`, async () => {
		const transfers = service(app, TransfersService);
		await emptyStore();
		await stockStore(1);
		for (let round = 0; round < ROUNDS; round += 1) {
			const write = TransferRequestWrite.parse({
				fromLocationId: store,
				toLocationId: warehouse,
				lines: [{ variantId: SAREE.variantId, quantity: 1 }],
			});
			const asked = [await transfers.request(write, owner), await transfers.request(write, owner)];
			const runs = await raceAtOnce(2, (index: number) => {
				const one = asked[index] as (typeof asked)[number];
				return transfers.decide(one.id, { approve: true, reason: '', version: one.version }, owner);
			});
			expect(await at(store)).toEqual({ onHand: 1, held: 0, reserved: 1 });
			expect(runs.filter((run) => run.ok)).toHaveLength(1);
			const lost = runs.find((run) => !run.ok);
			expect(await refusal(Promise.reject(lost && !lost.ok ? lost.error : null))).toBe(
				`transfer_not_enough_stock:${SAREE.sku}`,
			);
			const won = runs.find((run) => run.ok);
			const kept = won && won.ok ? won.value : null;
			await transfers.cancel(
				kept?.id as string,
				{ reason: 'Next round', version: kept?.version as number },
				owner,
			);
			expect(await at(store)).toEqual({ onHand: 1, held: 0, reserved: 0 });
		}
	}, 300_000);
});
