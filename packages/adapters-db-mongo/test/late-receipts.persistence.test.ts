import type { StockCountLine } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { InventoryLedgerModel, PurchaseInvoiceModel, StockCountModel } from '../src/models/index';
import {
	MongoPurchaseEntryRepository,
	MongoStockCountRepository,
	MongoStockReadRepository,
} from '../src/repositories/purchasing.repository';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Goods that came before a stock count and were billed after it (developer, 26 Dec 2026): the counts a bill meets, what
 * a count gave up to it, and the items to count again. Rows carry this run's prefix and are removed.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/late-receipts.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('a bill entered after a stock count (integration, rs0)', () => {
	const P = runPrefix('late');
	const id = (name: string) => `${P}${name}`;
	const counts = new MongoStockCountRepository();
	const entries = new MongoPurchaseEntryRepository();
	const stock = new MongoStockReadRepository();

	const line = (variant: string, counted: number | null) => ({
		variantId: id(variant),
		productId: id('prod'),
		counted,
		difference: counted === null ? null : 2,
		valueINR: counted === null ? null : 500,
		countedAt: counted === null ? null : '2026-12-10T06:00:00.000Z',
	});
	const count = (
		name: string,
		postedAt: string | null,
		at: string | null,
		lines: ReturnType<typeof line>[],
		more: Record<string, unknown> = {},
	) =>
		insertRaw(StockCountModel, {
			_id: id(name),
			number: id(name).toUpperCase(),
			status: postedAt ? 'posted' : 'review',
			startedAt: '2026-12-10T04:00:00.000Z',
			...(postedAt ? { postedAt } : {}),
			locationId: at && id(at),
			lines,
			version: 1,
			...more,
		});
	const again = (variant: string, countedIn: string | null) => ({
		variantId: id(variant),
		units: 3,
		countId: id('sc_shop'),
		countNumber: 'SC-1',
		countDay: '2026-12-10',
		countedIn: countedIn && id(countedIn),
	});
	const entry = (
		name: string,
		goodsReceivedOn: string,
		at: string,
		rows: ReturnType<typeof again>[] | null,
		status = 'posted',
	) =>
		insertRaw(PurchaseInvoiceModel, {
			_id: id(name),
			number: id(name).toUpperCase(),
			status,
			paymentStatus: 'unpaid',
			supplierId: id('sup'),
			supplierName: 'Bishnupur Weavers',
			billNumber: id(name),
			billNumberKey: id(name),
			billDate: goodsReceivedOn,
			goodsReceivedOn,
			dueOn: goodsReceivedOn,
			locationId: id(at),
			version: 1,
			...(rows ? { countAgain: rows } : {}),
		});

	beforeAll(async () => {
		await connectMongo();
		// 10 December begins at 18:30 of the 9th, UTC.
		await count('sc_early', '2026-12-09T18:29:59.999Z', 'loc_shop', [line('saree', 5)]);
		await count('sc_shop', '2026-12-09T18:30:00.000Z', 'loc_shop', [line('saree', 5), line('gamcha', null)]);
		await count('sc_every', '2026-12-12T08:00:00.000Z', null, [line('saree', 7), line('dupatta', 1)]);
		await count('sc_depot', '2026-12-11T08:00:00.000Z', 'loc_depot', [line('saree', 9)]);
		await count('sc_turned', '2026-12-11T09:00:00.000Z', 'loc_shop', [line('saree', 4)], {
			reversal: { at: '2026-12-11T10:00:00.000Z', reason: 'Counted the wrong shelf' },
		});
		await count('sc_open', null, 'loc_shop', [line('saree', 6)]);

		await entry('pe_new', '2026-12-08', 'loc_shop', [again('saree', null), again('gamcha', 'sc_every')]);
		await entry('pe_old', '2026-12-05', 'loc_depot', [again('saree', null)]);
		await entry('pe_done', '2026-12-04', 'loc_shop', [again('dupatta', 'sc_every')]);
		await entry('pe_void', '2026-12-03', 'loc_shop', [again('saree', null)], 'voided');
		await entry('pe_plain', '2026-12-02', 'loc_shop', null);
	});

	afterAll(async () => {
		const ours = { _id: { $regex: `^${P}` } };
		await StockCountModel.deleteMany(ours).exec();
		await PurchaseInvoiceModel.deleteMany(ours).exec();
		await InventoryLedgerModel.deleteMany(ours).exec();
		await disconnectMongo();
	});

	const met = async (variants: string[], day: string, at: string | null) =>
		(await counts.countedFrom({ variantIds: variants.map(id), day, locationId: at && id(at) })).map((row) => [
			row.count.id.slice(P.length),
			row.line.variantId.slice(P.length),
		]);

	it('gives the posted counts of the place and of every location, from the day’s first moment, oldest first', async () => {
		expect(await met(['saree', 'gamcha', 'dupatta'], '2026-12-10', 'loc_shop')).toEqual([
			['sc_shop', 'saree'],
			['sc_every', 'saree'],
			['sc_every', 'dupatta'],
		]);
		expect(await met(['saree'], '2026-12-09', 'loc_shop')).toEqual([
			['sc_early', 'saree'],
			['sc_shop', 'saree'],
			['sc_every', 'saree'],
		]);
		// Before locations: only the counts of every location.
		expect(await met(['saree'], '2026-12-10', null)).toEqual([['sc_every', 'saree']]);
		expect(await met(['saree'], '2026-12-13', 'loc_shop')).toEqual([]);

		const [row] = await counts.countedFrom({
			variantIds: [id('saree')],
			day: '2026-12-10',
			locationId: id('loc_shop'),
		});
		expect(row?.count).toMatchObject({
			id: id('sc_shop'),
			number: id('sc_shop').toUpperCase(),
			locationId: id('loc_shop'),
			postedAt: '2026-12-09T18:30:00.000Z',
		});
		expect(row?.line).toMatchObject({ counted: 5, difference: 2, valueINR: 500 });
	});

	it('keeps on the count’s own line what came with a bill, and takes it off again', async () => {
		const bill: NonNullable<StockCountLine['cameWith']>[number] = {
			entryId: id('pe_new'),
			number: 'PE-7',
			units: 2,
			goodsOn: '2026-12-08',
			enteredOn: '2026-12-26',
			gainINR: 500,
		};
		await counts.keepCameWith(id('sc_every'), id('dupatta'), [bill]);
		const kept = await counts.findById(id('sc_every'));
		expect(kept?.lines.map((of) => of.cameWith)).toEqual([undefined, [bill]]);
		expect(kept?.version).toBe(2);
		await counts.keepCameWith(id('sc_every'), id('dupatta'), []);
		expect((await counts.findById(id('sc_every')))?.lines[1]?.cameWith).toEqual([]);
	});

	it('lists the entries with an item to count again, by their goods’ day and the reader’s places', async () => {
		const names = async (reach: string[] | null) =>
			(await entries.toCountAgain(reach)).map((of) => of.id).filter((of) => of.startsWith(P));
		expect(await names(null)).toEqual([id('pe_old'), id('pe_new')]);
		expect(await names([id('loc_shop')])).toEqual([id('pe_new')]);
		expect(await names([id('loc_none')])).toEqual([]);
		const all = await entries.toCountAgain();
		expect(all.find((of) => of.id === id('pe_new'))?.countAgain).toHaveLength(2);
	});

	it('settles the waiting items a count counted at its place, and opens its own again when it is reversed', async () => {
		const rows = async (name: string) =>
			(await entries.findById(id(name)))?.countAgain?.map(
				(row) => row.countedIn && row.countedIn.slice(P.length),
			);
		await entries.settleCountAgain({
			variantIds: [id('saree'), id('dupatta')],
			locationId: id('loc_shop'),
			countedIn: id('sc_new'),
		});
		expect(await rows('pe_new')).toEqual(['sc_new', 'sc_every']);
		expect(await rows('pe_old')).toEqual([null]);
		expect(await rows('pe_done')).toEqual(['sc_every']);
		expect(await rows('pe_void')).toEqual([null]);
		expect((await entries.findById(id('pe_new')))?.version).toBe(2);
		expect((await entries.findById(id('pe_done')))?.version).toBe(1);

		// A count of every location settles the item wherever it waits.
		await entries.settleCountAgain({ variantIds: [id('saree')], locationId: null, countedIn: id('sc_all') });
		expect(await rows('pe_old')).toEqual(['sc_all']);

		await entries.settleCountAgain({ reopen: id('sc_new') });
		expect(await rows('pe_new')).toEqual([null, 'sc_every']);
		expect(await rows('pe_old')).toEqual(['sc_all']);
	});

	it('takes a move of an earlier day, recorded after a line was counted, as in the counter’s hands already', async () => {
		const move = (name: string, quantityDelta: number, at: string, docDate?: string) =>
			insertRaw(InventoryLedgerModel, {
				_id: id(name),
				variantId: id('saree'),
				productId: id('prod'),
				quantityDelta,
				source: 'manual_adjustment',
				referenceId: id('ref'),
				createdAt: new Date(at),
				...(docDate ? { docDate } : {}),
			});
		const counted = '2026-12-20T06:00:00.000Z';
		await move('before', -1, '2026-12-20T05:00:00.000Z', '2026-12-20');
		// Recorded later: a bill of the 18th counts; one of the count's own day, one of no day and a later sale don't.
		await move('late_bill', 10, '2026-12-20T09:00:00.000Z', '2026-12-18');
		await move('same_day', 100, '2026-12-20T09:01:00.000Z', '2026-12-20');
		await move('no_day', 1_000, '2026-12-20T09:02:00.000Z');
		await move('later', -10_000, '2026-12-21T09:00:00.000Z', '2026-12-21');
		const moved = await stock.movedSince(
			[id('saree')],
			'2026-12-20T04:00:00.000Z',
			null,
			null,
			new Map([[id('saree'), counted]]),
		);
		expect(moved.get(id('saree'))).toBe(9);
	});
});
