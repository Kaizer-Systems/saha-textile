import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	OpeningStockModel,
	ProductModel,
	ProductVariantModel,
} from '@saha-textile/adapters-db-mongo';
import type { OpeningStockRow } from '@saha-textile/contracts';
import { booksEve } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CompanyService } from '../src/company/company.service';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { StockPrints } from '../src/purchasing/stock-prints';
import { bootOn, type Books, canRun, key, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore } from './accuracy/one-store';

/**
 * Opening stock on the real books (owner, 26 Dec 2026): a load stands on the day before the books start, follows the
 * start when it moves, and holds a start back that would put goods it says came later inside the books. A load and a
 * move at the same moment never leave the two apart.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_opening_days_test pnpm --filter @saha-textile/api exec vitest run test/opening-stock-days-replica-set.test.ts
 */
const DATABASE = 'saha_textile_opening_days_test';
const { tant, banarasi, kurta } = CATALOGUE;
const RACES = 6;

const rowOf = (sku: string, over: Partial<OpeningStockRow> = {}): OpeningStockRow => ({
	row: 1,
	sku,
	quantity: 10,
	unitCostINR: 1_000,
	receivedOn: null,
	note: '',
	...over,
});

describe.skipIf(!canRun())('opening stock and the day the books start', () => {
	let app: NestFastifyApplication;
	let books: Books;
	const opening = () => service(app, OpeningStockService);
	const company = () => service(app, CompanyService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books } = await oneStore(app, '2026-04-01'));
		await addCatalogue();
		await ProductVariantModel.collection.insertMany(
			Array.from({ length: RACES }, (_, index) => ({
				_id: `var_race_${index}`,
				productId: tant.productId,
				sku: `RACE-${index}`,
				status: 'live',
				optionSelections: [],
				optionSelectionHash: `race_${index}`,
				priceINR: 1_890,
				stock: { tracked: true, quantity: 0, held: 0 },
			})) as never[],
		);
	}, 180_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const startsOn = async (day: string) => {
		const { updatedAt } = await company().profile();
		await company().confirmBooksStart(day, OWNER_ID, true, updatedAt);
	};
	/** Where an item's opening pieces stand: the load, its movement and its layer, and the day the goods came. */
	const standsOn = async ({ variantId }: { variantId: string }) => {
		const [load, move, layer] = await Promise.all([
			OpeningStockModel.findOne({ 'rows.variantId': variantId }).lean<{ on: string; number: string }>().exec(),
			InventoryLedgerModel.findOne({ variantId, referenceType: 'opening_stock' }).lean().exec(),
			InventoryCostLayerModel.findOne({ variantId, sourceType: 'opening_stock' }).lean().exec(),
		]);
		return {
			load: load?.on,
			movement: move?.docDate,
			layer: layer?.docDate,
			came: layer?.receivedAt.toISOString(),
			number: load?.number,
		};
	};
	const noonOf = (day: string) => new Date(`${day}T12:00:00+05:30`).toISOString();

	it('posts a load on the day before, with the number it showed, and no entry in the books', async () => {
		const rows = [
			rowOf(tant.sku, { receivedOn: '2026-02-10' }),
			rowOf(banarasi.sku, { row: 2, unitCostINR: 9_000 }),
		];
		const checked = await opening().check(rows);
		expect(checked).toMatchObject({ on: '2026-03-31', counts: { ready: 2 } });
		const requestKey = `opening-${key()}`;
		// Two presses at the same moment, and once more when the answer never came.
		await raceAtOnce(2, () => opening().post(rows, requestKey, OWNER_ID));
		const load = await opening().post(rows, requestKey, OWNER_ID);
		expect(load).toMatchObject({ on: '2026-03-31', number: checked.nextNumber, totalValueINR: 100_000 });
		expect(await OpeningStockModel.countDocuments()).toBe(1);
		expect(await InventoryLedgerModel.countDocuments({ referenceType: 'opening_stock' })).toBe(2);
		const day = { load: '2026-03-31', movement: '2026-03-31', layer: '2026-03-31', number: load.number };
		expect(await standsOn(tant)).toEqual({ ...day, came: noonOf('2026-02-10') });
		expect(await standsOn(banarasi)).toEqual({ ...day, came: noonOf('2026-03-31') });
		expect(await books.trial('2026-04-01')).toEqual({});
	});

	it('prints a load as it was posted, whatever its items are called or sold by since', async () => {
		const render = vi
			.spyOn(service(app, DocumentFormatsService), 'renderActive')
			.mockResolvedValue(new Uint8Array());
		const printed = async () => {
			const load = await OpeningStockModel.findOne({ 'rows.variantId': tant.variantId }).lean().exec();
			await service(app, StockPrints).openingStock(String(load?._id), { permissions: ['stock.cost'] } as never);
			return render.mock.lastCall?.[1];
		};
		const asPosted = await printed();
		const cells = (paper: typeof asPosted) => paper?.rows?.map((row) => [row.cells['item'], row.cells['qty']]);
		expect(cells(asPosted)).toEqual([
			['Shantipur Tant Cotton Saree · base', '10'],
			['Banarasi Katan Silk Saree · base', '10'],
		]);

		const product = ProductModel.collection;
		const which = { _id: tant.productId as never };
		const before = await product.findOne(which);
		await product.updateOne(which, { $set: { title: { en: 'Tant saree, new name' }, soldBy: 'metre' } });
		expect(await printed()).toEqual(asPosted);

		// A load from before the items were kept prints what they are called today, as it always did.
		const loads = OpeningStockModel.collection;
		const kept = await loads.findOne({ 'rows.variantId': tant.variantId });
		await loads.updateOne({ _id: kept?._id }, { $unset: { 'rows.$[].item': '' } });
		expect(cells(await printed())).toEqual([
			['Tant saree, new name · base', '1.0 m'],
			['Banarasi Katan Silk Saree · base', '10'],
		]);
		await loads.replaceOne({ _id: kept?._id }, kept ?? {});
		await product.replaceOne(which, before ?? {});
		render.mockRestore();
	});

	it('refuses an item with stock already, and goods that came once the books had started', async () => {
		expect((await opening().check([rowOf(tant.sku)])).rows[0]?.result).toBe('already_has_stock');
		const late = rowOf(kurta.sku, { receivedOn: '2026-04-01' });
		expect((await opening().check([late])).rows[0]?.result).toBe('date_invalid');
		expect(await refusal(opening().post([late], `opening-${key()}`, OWNER_ID))).toBe('rows_not_ready');
	});

	it('takes the load along when the books start later, and gives what has no day of its own the new one', async () => {
		const { number } = await standsOn(tant);
		await startsOn('2026-07-01');
		const day = { load: '2026-06-30', movement: '2026-06-30', layer: '2026-06-30', number };
		expect(await standsOn(tant)).toEqual({ ...day, came: noonOf('2026-02-10') });
		expect(await standsOn(banarasi)).toEqual({ ...day, came: noonOf('2026-06-30') });
	});

	it('refuses a start before goods a load says came later, and changes nothing', async () => {
		const before = await standsOn(tant);
		await expect(startsOn('2026-02-10')).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({
						code: 'books_start_opening_received',
						params: { count: 1, from: '2026-02-10' },
					}),
				],
			},
		});
		expect((await company().profile()).booksStartOn).toBe('2026-07-01');
		expect(await standsOn(tant)).toEqual(before);
		// The day after they came is early enough.
		await startsOn('2026-02-11');
		expect(await standsOn(tant)).toMatchObject({ load: '2026-02-10', came: noonOf('2026-02-10') });
	});

	it('puts the loads back when the company was saved meanwhile, and moves them on what was saved', async () => {
		const { updatedAt } = await company().profile();
		await startsOn('2026-04-01');
		const before = [await standsOn(tant), await standsOn(banarasi)];
		expect(before[0]).toMatchObject({ load: '2026-03-31', movement: '2026-03-31', layer: '2026-03-31' });
		// The other person's page still holds the company as it stood before.
		const stale = company().confirmBooksStart('2026-07-01', OWNER_ID, true, updatedAt);
		expect(await refusal(stale)).toBe('company_profile_changed');
		expect((await company().profile()).booksStartOn).toBe('2026-04-01');
		expect([await standsOn(tant), await standsOn(banarasi)]).toEqual(before);
		await startsOn('2026-07-01');
		expect(await standsOn(tant)).toMatchObject({ load: '2026-06-30', movement: '2026-06-30', layer: '2026-06-30' });
	});

	it('never leaves a load on another day than the start, when one is posted while the other moves', async () => {
		const starts = ['2026-04-01', '2026-05-01'];
		for (let index = 0; index < RACES; index += 1) {
			const rows = [rowOf(`RACE-${index}`)];
			const next = starts[index % 2] as string;
			const [moved, posted] = await raceAtOnce<unknown>(2, (press) =>
				press ? opening().post(rows, `opening-${key()}`, OWNER_ID) : startsOn(next),
			);
			expect(moved).toMatchObject({ ok: true });
			// Judged by the start it replaced, the load is asked again; a second press then posts it.
			if (!posted?.ok) {
				expect(await refusal(Promise.reject(posted?.error))).toBe('opening_start_moved');
				await opening().post(rows, `opening-${key()}`, OWNER_ID);
			}
			const eve = booksEve(next);
			expect(await OpeningStockModel.countDocuments({ on: { $ne: eve } })).toBe(0);
			expect(await InventoryLedgerModel.countDocuments({ docDate: { $ne: eve } })).toBe(0);
			expect(await InventoryCostLayerModel.countDocuments({ docDate: { $ne: eve } })).toBe(0);
		}
	});
});
