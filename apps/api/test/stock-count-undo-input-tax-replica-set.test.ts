import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import {
	GstOpeningWrite,
	GstReturnFiledOutside,
	GstReturnFilingWrite,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { GstOpeningService } from '../src/gst/gst-opening.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { Gstr3bInputs } from '../src/gst/gstr3b-inputs';
import { LedgerService } from '../src/ledger/ledger.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { warningKey } from '../src/purchasing/purchase-entry-builder';
import { StockCountUndoService } from '../src/purchasing/stock-count-undo.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { bootOn, type Books, canRun, gstin, key, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * A stock count taken after the year's end and booked to the closing year posts two entries for each item short: the
 * stock, on the year's last day, and the input tax taken back, in the first GST month still open. Its undo turns both
 * round, on the real books: the stock where the count put it, the input tax in a GST month still open, never in one
 * whose return is filed; once, however often it is pressed.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s23_undo_test -- pnpm --filter @saha-textile/api exec vitest run test/stock-count-undo-input-tax-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s23_undo_test';
const YEAR_END = '2027-03-31';
const MONTHS = ['2027-03', '2027-04', '2027-05', '2027-06'] as const;
const REASON = { reason: 'The rack was counted twice' };

describe.skipIf(!canRun())('the undo of a year-end count gives its input tax back', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let registrationId = '';
	let storeId = '';
	const NIL = { igst: 0, cgst: 0, sgst: 0 };
	const clock = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));
	const undo = (id: string) => service(app, StockCountUndoService).reverse(id, REASON, owner);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		clock('2027-03-10');
		({ books, storeId, registrationId } = await oneStore(app, '2027-03-01'));
		await addCatalogue();
		const pan = 'AABCW1234K';
		const weavers = await supplierOf(app, 'Weavers', { kind: 'regular', gstin: gstin('19', pan), pan });
		// Hand-worked: 10 kurtas at 1,000, a garment under 2,500 so 5%: 10,000 + CGST 250 + SGST 250.
		const entries = service(app, PurchaseEntriesService);
		const entry = await entries.create(
			PurchaseEntryWrite.parse({
				supplierId: weavers.id,
				billNumber: 'W/1',
				billDate: '2027-03-10',
				goodsReceivedOn: '2027-03-10',
				locationId: storeId,
				printedTotalINR: 10_500,
				lines: [{ variantId: CATALOGUE.kurta.variantId, quantity: 10, unitPriceINR: 1_000, gstRatePct: 5 }],
			}),
			owner,
		);
		await entries.checkGoods(
			entry.id,
			PurchaseGoodsCheck.parse({
				lines: entry.lines.map(({ lineId, quantity }) => ({
					lineId,
					accepted: quantity,
					damaged: 0,
					missing: 0,
				})),
			}),
			owner,
		);
		const { warnings } = await entries.postPreview(entry.id, owner);
		await entries.post(
			entry.id,
			{ acceptWarningCodes: warnings.map(warningKey), requestKey: `post-${key()}` },
			owner,
		);
		// No GSTR-3B was filed before the books: the first one here starts from nil.
		await service(app, GstOpeningService).record(
			GstOpeningWrite.parse({
				gstRegistrationId: registrationId,
				month: '2027-03',
				basis: 'none',
				lastPeriod: null,
				credit: NIL,
				toReclaim: NIL,
				expectedUpdatedAt: null,
			}),
			owner,
		);
	}, 180_000);
	/** Each case files its own months, and starts in April again: what the cases before it moved was recorded by then. */
	beforeEach(async () => {
		const { connection } = getMongoose();
		for (const name of ['gstReturns', 'gstReturnDrafts']) await connection.collection(name).deleteMany({});
		await connection
			.collection('inventoryLedger')
			.updateMany({}, { $set: { createdAt: new Date('2027-03-31T06:00:00.000Z') } });
	});
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	/** A month's nil GSTR-3B, filed on the portal's own form on a day: its figures recorded, then its ARN. */
	const file = async (month: string, on: string) => {
		clock(on);
		await service(app, GstReturnsService).filedOutside(
			GstReturnFiledOutside.parse({
				gstRegistrationId: registrationId,
				month,
				filed: {
					returnType: 'GSTR-3B',
					taxable: 0,
					outputTax: NIL,
					reverseCharge: NIL,
					credit: NIL,
					reversedForGood: NIL,
					reversedMayReturn: NIL,
					reclaimed: NIL,
					cash: NIL,
					interest: NIL,
					carried: NIL,
				},
			}),
			owner,
		);
		await service(app, LedgerService).markFiled(
			GstReturnFilingWrite.parse({
				gstRegistrationId: registrationId,
				returnType: 'GSTR-3B',
				month,
				arn: `AA${month.replace('-', '')}1234567`,
				filedOn: on,
				acknowledgement: null,
			}),
			owner,
		);
	};
	/** The kurtas counted on a day and posted: to the closing year, as such a count does unless told otherwise. */
	const counted = async (on: string, pieces: number) => {
		clock(on);
		const counts = service(app, StockCountsService);
		const { id } = await counts.start(
			{
				scope: { kind: 'skus', categoryIds: [], variantIds: [CATALOGUE.kurta.variantId] },
				locationId: storeId,
				blind: false,
				counterIds: [],
				label: 'Kurtas',
			},
			OWNER_ID,
		);
		await counts.enter(
			id,
			{ lines: [{ variantId: CATALOGUE.kurta.variantId, counted: pieces, note: null }] },
			owner,
		);
		await counts.finish(id, OWNER_ID);
		return counts.post(id, owner);
	};
	/** GSTR-3B 4(B)(1) of each month, both heads together: what the return takes back (rupees). */
	const takenBack = async () => {
		const rows: Record<string, number> = {};
		for (const month of MONTHS) {
			const { igst, cgst, sgst } = (await service(app, Gstr3bInputs).collect(registrationId, month))
				.reversedInBooks;
			expect(cgst).toBe(sgst);
			rows[month] = (igst + cgst + sgst) / 100;
		}
		return rows;
	};
	const since = (before: Record<string, number>, after: Record<string, number>) =>
		Object.fromEntries(
			MONTHS.map((month) => [month, (after[month] ?? 0) - (before[month] ?? 0)]).filter(([, change]) => change),
		);

	/*
	 * Three kurtas of ten short: stock 3,000, input tax 150 (75 + 75). `filed`: the months filed before the count is
	 * posted, and those filed between the posting and the undo.
	 */
	const TABLE = [
		{
			why: 'undone in the month it was posted, nothing filed: both on the year’s last day',
			posted: '2027-04-05',
			undone: '2027-04-20',
			filed: { before: [], after: [] },
			count: { '2027-03': 150 },
			net: {},
		},
		{
			why: 'the closing month was filed before the count: its tax is in April, and so is the undo',
			posted: '2027-04-22',
			undone: '2027-04-25',
			filed: { before: ['2027-03'], after: [] },
			count: { '2027-04': 150 },
			net: {},
		},
		{
			why: 'undone after the month the tax sits in is filed: that month keeps it, the next open one gives it back',
			posted: '2027-04-05',
			undone: '2027-04-25',
			filed: { before: [], after: ['2027-03'] },
			count: { '2027-03': 150 },
			net: { '2027-03': 150, '2027-04': -150 },
		},
		{
			why: 'undone two months later: the first month still open, not the month it is undone in',
			posted: '2027-04-05',
			undone: '2027-06-10',
			filed: { before: [], after: ['2027-03', '2027-04'] },
			count: { '2027-03': 150 },
			net: { '2027-03': 150, '2027-05': -150 },
		},
	] as const;

	it.each(TABLE)('$why', async ({ posted, undone, filed, count, net }) => {
		const before = { rows: await takenBack(), year: await books.trial(YEAR_END), all: await books.trial(undone) };
		for (const month of filed.before) await file(month, posted);
		const done = await counted(posted, 7);
		expect(done).toMatchObject({ yearEnd: { differencesTo: 'closing_year' }, posting: { itcReversedINR: 150 } });
		expect(since(before.rows, await takenBack())).toEqual(count);
		clock(undone);
		for (const month of filed.after) await file(month, undone);
		const kept = await takenBack();
		const back = await undo(done.id);
		// The stock and its input tax: two entries posted, two turned round.
		expect(back.reversal?.journalNumbers).toHaveLength(2);
		expect(since(before.rows, await takenBack())).toEqual(net);
		// A filed month never changes.
		const after = await takenBack();
		for (const month of [...filed.before, ...filed.after]) expect(after[month]).toBe(kept[month]);
		// The books stand as before the count on the day of the undo, and the closing year's stock with them.
		expect(await books.trial(undone)).toEqual(before.all);
		expect((await books.trial(YEAR_END))['Stock in hand']).toBe(before.year['Stock in hand']);
	});

	it('turns each entry round once when it is pressed three times at the same moment', async () => {
		const before = { rows: await takenBack(), all: await books.trial('2027-04-20') };
		const done = await counted('2027-04-05', 7);
		clock('2027-04-20');
		const runs = await raceAtOnce(3, () => undo(done.id));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(since(before.rows, await takenBack())).toEqual({});
		expect(await books.trial('2027-04-20')).toEqual(before.all);
		const at = `stockAdjustment:${done.id}:${CATALOGUE.kurta.variantId}`;
		const keys = await getMongoose()
			.connection.collection('journalVouchers')
			.find({ idempotencyKey: { $in: [`${at}:undo`, `${at}:itc:undo`] } })
			.toArray();
		expect(keys).toHaveLength(2);
	});

	it('turns one entry round when no input tax was taken back: pieces found, not lost', async () => {
		const before = { rows: await takenBack(), all: await books.trial('2027-04-20') };
		const done = await counted('2027-04-05', 12);
		clock('2027-04-20');
		expect((await undo(done.id)).reversal?.journalNumbers).toHaveLength(1);
		expect(since(before.rows, await takenBack())).toEqual({});
		expect(await books.trial('2027-04-20')).toEqual(before.all);
	});

	it('gives back in the month of the undo what a count booked to the new year took back in a month since filed', async () => {
		// Weeks after the year's end: one entry holds the stock and its input tax, as a hand adjustment's does.
		const before = { rows: await takenBack(), all: await books.trial('2027-06-20') };
		clock('2027-05-20');
		const done = await counted('2027-05-20', 7);
		expect(done.yearEnd).toMatchObject({ differencesTo: 'new_year' });
		expect(since(before.rows, await takenBack())).toEqual({ '2027-05': 150 });
		clock('2027-06-20');
		for (const month of ['2027-03', '2027-04', '2027-05']) await file(month, '2027-06-20');
		expect((await undo(done.id)).reversal?.journalNumbers).toHaveLength(1);
		expect(since(before.rows, await takenBack())).toEqual({ '2027-05': 150, '2027-06': -150 });
		expect(await books.trial('2027-06-20')).toEqual(before.all);
	});
});
