import {
	InventoryCostLayerModel,
	MongoStockReadRepository,
	ProductModel,
	ProductVariantModel,
	PurchaseInvoiceModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BOOK_PARTS,
	CounterSaleWrite,
	EmployeeWrite,
	PeriodLockWrite,
	type PurchaseEntry,
	purchaseWarningKey,
	type StockCount,
} from '@saha-textile/contracts';
import { lastMomentOf } from '@saha-textile/core-domain';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CompanyService } from '../src/company/company.service';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { LateReceipts } from '../src/purchasing/late-receipts';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { StockCountUndoService } from '../src/purchasing/stock-count-undo.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import {
	bootOn,
	type Books,
	canRun,
	gstin,
	key,
	owner,
	OWNER_ID,
	refusal,
	rs,
	service,
	shutDown,
} from './accuracy/boot';
import { type Bought, buy, checkedBill } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore, supplierOf } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_', 'count_problem_');

/**
 * A bill entered after a stock count, for goods that came before it (the developer's answer of 26 Dec 2026), on the
 * real books: only what the count found over is set against the bill, the rest comes into stock and is counted again.
 * Every figure is worked by hand beside it, and after each step the stock's value, layer by layer, is what "Stock in
 * hand" says in the books, on the day itself and on the days before it.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s68_late_receipts_test pnpm --filter @saha-textile/api exec vitest run test/late-receipts-replica-set.test.ts
 */
const PAN = 'AAACP1234A';
const TANT = CATALOGUE.tant.variantId;
const SILK = CATALOGUE.banarasi.variantId;
const KURTA = CATALOGUE.kurta.variantId;
/** Mulmul by the metre, kept in tenths: 125 is 12.5 m. */
const CLOTH = 'var_acc_mulmul';
const LOSS = 'Stock lost, damaged and written off';

describe.skipIf(!canRun())('a bill entered after a stock count', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let locationId = '';
	let supplierId = '';
	let salesmanEmployeeId = '';
	const kept: { may?: StockCount; late?: PurchaseEntry; silk?: PurchaseEntry; again?: StockCount } = {};
	const at = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));
	const entries = () => service(app, PurchaseEntriesService);
	const counts = () => service(app, StockCountsService);

	beforeAll(async () => {
		app = await bootOn('saha_textile_s68_late_receipts_test');
		vi.useFakeTimers({ toFake: ['Date'] });
		at('2026-04-10');
		({ books, storeId: locationId } = await oneStore(app, '2026-04-01'));
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await addCatalogue();
		await ProductModel.collection.insertOne({
			_id: 'prd_acc_mulmul' as never,
			type: 'simple',
			sku: 'ACC-MUL-01',
			title: { en: 'Mulmul Cotton Fabric' },
			slug: 'acc-mulmul',
			status: 'live',
			basePriceINR: 260,
			soldBy: 'metre',
			categoryIds: ['cat_acc_sarees'],
			hsnCode: '520852',
		});
		await ProductVariantModel.collection.insertOne({
			_id: CLOTH,
			productId: 'prd_acc_mulmul',
			sku: 'ACC-MUL-01',
			status: 'live',
			optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
			optionSelectionHash: 'h_mulmul',
			isBaseVariant: true,
			priceINR: 260,
			compareAtPriceINR: null,
			salePriceINR: null,
			stock: { tracked: true, quantity: 0, held: 0, lowStockThreshold: null, allowBackorder: false },
		} as never);
		supplierId = (await supplierOf(app, 'Phulia Weavers', { kind: 'regular', gstin: gstin('19', PAN), pan: PAN }))
			.id;
		salesmanEmployeeId = (
			await service(app, PayrollService).createEmployee(
				EmployeeWrite.parse({
					name: 'Sohini Pal',
					locationId,
					joinedOn: '2026-04-01',
					dateOfBirth: '1990-05-01',
					ptState: '19',
					structure: { basic: 9_000, special: 9_000 },
				}),
			)
		).id;
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const bill = (number: string, date: string, lines: Bought[]) => ({ supplierId, locationId, number, date, lines });
	const bought = async (number: string, date: string, lines: Bought[]) =>
		(await buy(app, bill(number, date, lines))).entry;
	const post = async (
		entry: PurchaseEntry,
		how: { counted?: boolean | null; bookOn?: string; request?: string } = {},
	) =>
		entries().post(
			entry.id,
			{
				acceptWarningCodes: (await entries().postPreview(entry.id, owner)).warnings.map(purchaseWarningKey),
				requestKey: how.request ?? `post-${key()}`,
				counted: how.counted,
				bookOn: how.bookOn,
			},
			owner,
		);
	const reviewed = async (counted: Record<string, number>) => {
		const { id } = await counts().start(
			{
				scope: { kind: 'skus', categoryIds: [], variantIds: Object.keys(counted) },
				locationId,
				blind: false,
				counterIds: [],
				label: '',
			},
			OWNER_ID,
		);
		const lines = Object.entries(counted).map(([variantId, units]) => ({ variantId, counted: units, note: null }));
		await counts().enter(id, { lines }, owner);
		return counts().finish(id, OWNER_ID, owner);
	};
	const count = async (counted: Record<string, number>) => counts().post((await reviewed(counted)).id, owner);

	/** Units in stock at the store, and the cost layers with something left on them. */
	const shelf = async (variantId: string) => {
		const stock = new MongoStockReadRepository();
		const layers = await stock.openLayers([variantId]);
		return {
			units: (await stock.items([variantId])).get(variantId)?.onHand,
			layers: layers.map((layer) => `${layer.quantityRemaining} at ${layer.unitCostINR}`).sort(),
		};
	};
	/** The books on a day, in rupees; they balance, and "Stock in hand" is what the layers add up to that day. */
	const standing = async (day: string) => {
		const trial = await books.trial(day);
		expect(Object.values(trial).reduce((sum, paise) => sum + paise, 0)).toBe(0);
		const valued = await new MongoStockReadRepository().valuationAsOf(lastMomentOf(day));
		expect(rs(valued.reduce((sum, row) => sum + row.valueINR, 0))).toBe(trial['Stock in hand'] ?? 0);
		const inr = (name: string) => (trial[name] ?? 0) / 100;
		return { stock: inr('Stock in hand'), loss: inr(LOSS), sold: inr('Cost of goods sold') };
	};
	const toCountAgain = async () =>
		(await service(app, LateReceipts).toCountAgain(owner, null)).map(
			(row) => `${row.units} ${row.item.sku} of ${row.goodsOn}, not in ${row.countNumber} of ${row.countDay}`,
		);

	it('has nothing to do with goods no count has met', async () => {
		// 5 tant at 1,000, 3 Banarasi at 9,000 and 50 m of mulmul at 180: stock 41,000.
		const first = await bought('PW/1', '2026-04-10', [
			{ variantId: TANT, quantity: 5, unitPriceINR: 1_000 },
			{ variantId: SILK, quantity: 3, unitPriceINR: 9_000 },
			{ variantId: CLOTH, quantity: 500, unitPriceINR: 180 },
		]);
		expect(first.againstCounts).toBeUndefined();
		expect(first.countAgain).toBeUndefined();
		expect(await standing('2026-04-10')).toEqual({ stock: 41_000, loss: 0, sold: 0 });

		// 1 May: 10 tant on the shelf (5 over: 5,000), 3 Banarasi as the books say, 62.5 m of mulmul (12.5 m over: 2,250).
		at('2026-05-01');
		kept.may = await count({ [TANT]: 10, [SILK]: 3, [CLOTH]: 625 });
		expect(await standing('2026-05-01')).toEqual({ stock: 48_250, loss: -7_250, sold: 0 });

		// 3 May: 7 tant sold, the 5 of April and 2 of those the count found, all at 1,000.
		at('2026-05-03');
		await service(app, CounterSalesService).sell(
			CounterSaleWrite.parse({
				locationId,
				lines: [{ productId: CATALOGUE.tant.productId, quantity: 7 }],
				buyer: { name: 'Shreya Ghosh', phone: '+91 98311 22334' },
				payments: [{ method: 'upi', amountINR: 13_230, reference: 'UPI 1' }],
				expectedTotalINR: 13_230,
				salesmanEmployeeId,
				requestKey: key(),
			}),
			owner,
		);
		expect(await standing('2026-05-03')).toEqual({ stock: 41_250, loss: -7_250, sold: 7_000 });
		expect(await shelf(TANT)).toEqual({ units: 3, layers: ['3 at 1000'] });
	});

	it('counts the goods once: the bill takes the place of what the count found over', async () => {
		at('2026-05-08');
		const typed = await checkedBill(
			app,
			bill('PW/2', '2026-04-30', [{ variantId: TANT, quantity: 5, unitPriceINR: 1_100 }]),
		);
		expect((await entries().postPreview(typed.id, owner)).counts).toEqual([
			{
				variantId: TANT,
				sku: CATALOGUE.tant.sku,
				soldBy: 'piece',
				units: 5,
				number: kept.may?.number,
				day: '2026-05-01',
				found: 5,
				takes: 5,
				unseen: 0,
				gainINR: 5_000,
				asks: false,
			},
		]);
		// Pressed twice at the same moment, and once more: posted once, taken off the count once.
		const request = `post-${key()}`;
		const runs = await raceAtOnce(2, () => post(typed, { request }));
		expect(runs.some((run) => run.ok)).toBe(true);
		kept.late = await entries().get(typed.id, owner);
		expect(kept.late.againstCounts).toEqual([
			expect.objectContaining({ number: kept.may?.number, variantId: TANT, units: 5, gainINR: 5_000 }),
		]);
		expect(kept.late.countAgain).toBeUndefined();
		const line = (await counts().get(kept.may?.id ?? '', owner)).lines.find((row) => row.variantId === TANT);
		expect(line?.cameWith).toEqual([
			{
				entryId: typed.id,
				number: kept.late.number,
				units: 5,
				goodsOn: '2026-04-30',
				enteredOn: '2026-05-08',
				gainINR: 5_000,
			},
		]);

		// 3 on the shelf still, now at the bill's 1,100; the 2 sold cost 200 more than they went out at.
		expect(await shelf(TANT)).toEqual({ units: 3, layers: ['3 at 1100'] });
		expect(await standing('2026-04-30')).toEqual({ stock: 46_500, loss: 0, sold: 0 });
		expect(await standing('2026-05-01')).toEqual({ stock: 48_750, loss: -2_250, sold: 0 });
		expect(await standing('2026-05-03')).toEqual({ stock: 41_750, loss: -2_250, sold: 7_000 });
		expect(await standing('2026-05-08')).toEqual({ stock: 41_550, loss: -2_250, sold: 7_200 });
	});

	it('brings in what the count did not see and asks to count it again, and writes nothing off', async () => {
		at('2026-05-09');
		kept.silk = await bought('PW/3', '2026-04-29', [{ variantId: SILK, quantity: 2, unitPriceINR: 9_500 }]);
		expect(kept.silk.againstCounts).toBeUndefined();
		expect(await shelf(SILK)).toEqual({ units: 5, layers: ['2 at 9500', '3 at 9000'] });
		const waiting = `2 ${CATALOGUE.banarasi.sku} of 2026-04-29, not in ${kept.may?.number} of 2026-05-01`;
		expect(await toCountAgain()).toEqual([waiting]);
		expect(await standing('2026-05-09')).toEqual({ stock: 60_550, loss: -2_250, sold: 7_200 });

		// Counted again: the 2 aren't there. A person approves the loss of the oldest two, 18,000, and the list is done.
		at('2026-05-10');
		kept.again = await count({ [SILK]: 3 });
		expect(await toCountAgain()).toEqual([]);
		expect((await standing('2026-05-10')).stock).toBe(42_550);

		// That count reversed: the item waits to be counted again.
		await service(app, StockCountUndoService).reverse(kept.again.id, { reason: 'Counted the wrong rack' }, owner);
		expect(await toCountAgain()).toEqual([waiting]);
		expect((await standing('2026-05-10')).stock).toBe(60_550);
	});

	it('takes metres in part, and the rest of what was found over stays found', async () => {
		at('2026-05-11');
		// 10 m at 200 of the 12.5 m found over at 180: 1,800 of the gain goes back, 450 stays.
		const cloth = await bought('PW/4', '2026-04-28', [{ variantId: CLOTH, quantity: 100, unitPriceINR: 200 }]);
		expect(cloth.againstCounts).toEqual([expect.objectContaining({ units: 100, gainINR: 1_800, swapped: [] })]);
		expect(await shelf(CLOTH)).toEqual({ units: 625, layers: ['100 at 20', '25 at 18', '500 at 18'] });
		expect(await standing('2026-05-11')).toEqual({ stock: 60_750, loss: -450, sold: 7_200 });
	});

	it('asks about goods of the very day of the count, and goes by the answer', async () => {
		at('2026-05-12');
		const typed = await checkedBill(
			app,
			bill('PW/5', '2026-05-01', [{ variantId: CLOTH, quantity: 30, unitPriceINR: 200 }]),
		);
		expect((await entries().postPreview(typed.id, owner)).counts).toEqual([
			expect.objectContaining({ units: 30, found: 25, takes: 0, unseen: 0, asks: true }),
		]);
		expect((await entries().postPreview(typed.id, owner, false)).counts).toEqual([]);
		expect((await entries().postPreview(typed.id, owner, true)).counts).toEqual([
			expect.objectContaining({ found: 25, takes: 25, unseen: 5, gainINR: 450, asks: false }),
		]);
		expect(await refusal(post(typed))).toBe('say_if_counted');
		// 3 m at 200 = 600 in; 2.5 m of them were counted, so 450 of gain goes back and half a metre is new.
		await post(typed, { counted: true });
		expect(await shelf(CLOTH)).toEqual({ units: 630, layers: ['100 at 20', '30 at 20', '500 at 18'] });
		expect(await standing('2026-05-12')).toEqual({ stock: 60_900, loss: 0, sold: 7_200 });
		expect(await toCountAgain()).toHaveLength(2);
	});

	it('gives the count back what it took when the bill is voided, the sold pieces too', async () => {
		await entries().void(kept.late?.id ?? '', { reason: 'Entered twice by mistake' }, OWNER_ID);
		const voided = await entries().get(kept.late?.id ?? '', owner);
		expect(voided.againstCounts).toEqual([]);
		expect(
			(await counts().get(kept.may?.id ?? '', owner)).lines.find((row) => row.variantId === TANT)?.cameWith,
		).toEqual([]);
		expect(await shelf(TANT)).toEqual({ units: 3, layers: ['3 at 1000'] });
		// 3 at 1,000 instead of 1,100, the 200 off what the sold ones cost, and the count's 5,000 of gain again.
		expect(await standing('2026-05-12')).toEqual({ stock: 60_600, loss: -5_000, sold: 7_000 });
	});

	it('never lets two bills entered at the same moment take the same pieces', async () => {
		// Never bought before, so the count books no gain on the 4 it finds.
		at('2026-05-13');
		const four = await count({ [KURTA]: 4 });
		at('2026-05-14');
		const typed: PurchaseEntry[] = [];
		for (const number of ['PW/6', 'PW/7'])
			typed.push(
				await checkedBill(
					app,
					bill(number, '2026-05-12', [{ variantId: KURTA, quantity: 3, unitPriceINR: 1_200 }]),
				),
			);
		const runs = await raceAtOnce(2, (index: number) => post(typed[index] as PurchaseEntry));
		expect(runs.map((run) => run.ok)).toEqual([true, true]);
		const line = (await counts().get(four.id, owner)).lines[0];
		expect(line?.cameWith?.map((row) => row.units).sort()).toEqual([1, 3]);
		// 4 counted and 2 nobody saw, all six at their bills' 1,200.
		expect(await shelf(KURTA)).toEqual({ units: 6, layers: ['3 at 1200', '3 at 1200'] });
		expect((await standing('2026-05-14')).stock).toBe(67_800);
		// Both bills hold every piece the count had found: there is nothing left of it to turn round.
		expect(
			await refusal(service(app, StockCountUndoService).reverse(four.id, { reason: 'Counted twice' }, owner)),
		).toBe('count_taken_by_bills');
	});

	it('counts them once too when the bill and the count are posted at the same moment', async () => {
		at('2026-05-15');
		const review = await reviewed({ [KURTA]: 9 });
		expect(review.lines[0]?.difference).toBe(3);
		const typed = await checkedBill(
			app,
			bill('PW/8', '2026-05-14', [{ variantId: KURTA, quantity: 3, unitPriceINR: 1_300 }]),
		);
		const runs = await raceAtOnce(2, async (index: number) => {
			await (index ? counts().post(review.id, owner) : post(typed));
		});
		expect(runs.map((run) => run.ok)).toEqual([true, true]);
		// Whichever came first: the bill before the count leaves it no difference, the count before the bill gives its 3 up.
		expect(await shelf(KURTA)).toEqual({ units: 9, layers: ['3 at 1200', '3 at 1200', '3 at 1300'] });
		expect((await standing('2026-05-15')).stock).toBe(71_700);
	});

	it('leaves a reversed count only what no bill took', async () => {
		at('2026-05-16');
		// 7 silk counted against 5: 2 over at the latest 9,500. One of them comes with a bill at 9,700.
		const two = await count({ [SILK]: 7 });
		at('2026-05-18');
		await bought('PW/9', '2026-05-15', [{ variantId: SILK, quantity: 1, unitPriceINR: 9_700 }]);
		expect(await shelf(SILK)).toEqual({ units: 7, layers: ['1 at 9500', '1 at 9700', '2 at 9500', '3 at 9000'] });
		const before = await standing('2026-05-18');
		await service(app, StockCountUndoService).reverse(two.id, { reason: 'One was on hold' }, owner);
		expect(await shelf(SILK)).toEqual({ units: 6, layers: ['1 at 9700', '2 at 9500', '3 at 9000'] });
		const after = await standing('2026-05-18');
		expect(after.stock).toBe(before.stock - 9_500);
		expect(after.loss).toBe(before.loss + 9_500);
	});

	it('turns the gain back on the first open day when the count lies in a shut month', async () => {
		at('2026-05-25');
		// 6 silk on the shelf, 2 more counted. The latest cost known for it is 9,500, whichever way the race above went.
		await count({ [SILK]: 8 });
		at('2026-06-05');
		const may = await standing('2026-05-31');
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-04', '2026-05'],
				parts: [...BOOK_PARTS],
				state: 'locked',
				reason: 'April and May closed',
			}),
			owner,
		);
		const typed = await checkedBill(
			app,
			bill('PW/10', '2026-05-20', [{ variantId: SILK, quantity: 2, unitPriceINR: 9_600 }]),
		);
		await post(typed, { bookOn: '2026-06-01' });
		expect(await books.trial('2026-05-31')).toMatchObject({ 'Stock in hand': rs(may.stock) });
		// 2 found over at 9,500 (19,000) turned back in June, where the bill's 19,200 stands too.
		expect((await books.trial('2026-06-01'))['Stock in hand']).toBe(rs(may.stock + 200));
		expect((await standing('2026-06-05')).stock).toBe(may.stock + 200);
	});

	it('goes back into the closing year when that is where the count was booked', async () => {
		at('2027-04-03');
		const year = await count({ [TANT]: 4 });
		expect(year.yearEnd).toMatchObject({ yearEnd: '2027-03-31', differencesTo: 'closing_year' });
		const counted = await standing('2027-03-31');
		at('2027-04-08');
		const late = await bought('PW/11', '2027-03-25', [{ variantId: TANT, quantity: 1, unitPriceINR: 1_150 }]);
		expect(late.againstCounts).toEqual([expect.objectContaining({ units: 1, gainINR: 1_000 })]);
		const turned = await standing('2027-03-31');
		expect(turned.stock).toBe(counted.stock + 150);
		expect(turned.loss).toBe(counted.loss + 1_000);
		expect(await shelf(TANT)).toEqual({ units: 4, layers: ['1 at 1150', '3 at 1000'] });
	});

	it('leaves nothing on a layer below nought at the end', async () => {
		expect(await InventoryCostLayerModel.countDocuments({ quantityRemaining: { $lt: 0 } })).toBe(0);
		expect(await PurchaseInvoiceModel.countDocuments({ status: 'posted' })).toBe(10);
	});
});
