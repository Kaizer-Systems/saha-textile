import type { BillParcels, KeptParcelRow } from '@saha-textile/contracts';
import type { PlainParcelRow, TransactionContext } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { keptRow, ParcelRows } from '../../../apps/api/test/parcel-rows';
import { chance } from '../../core-domain/test/file-import-made-files';
import { connectMongo, disconnectMongo } from '../src/connection';
import { BillParcelRowModel, BillParcelsModel, DeliveryListColumnsModel } from '../src/models/bill-parcels.model';
import { ShipmentModel } from '../src/models/orders-build.model';
import { MongoBillParcelRowRepository, MongoBillParcelsRepository } from '../src/repositories/bill-parcels.repository';
import { MongoShipmentRepository } from '../src/repositories/orders-build.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Split-charge brief DB1–DB2 and MS1 (30 Nov 2026): partners' bills linked to parcels, their remembered list headings,
 * and the parcel reads matching and month-end shipping use. On the test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- env MONGODB_DB_NAME=saha_textile_test RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/bill-parcels.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('delivery partners’ bills and parcels (integration, rs0)', { timeout: 120_000 }, () => {
	const P = runPrefix('bill_parcels');
	const id = (name: string) => `${P}${name}`;
	const links = new MongoBillParcelsRepository();
	const shipments = new MongoShipmentRepository();
	const rows = new MongoBillParcelRowRepository();
	const inStep = <Done>(work: (context: TransactionContext) => Promise<Done>) =>
		new MongoTransactionManager().withTransaction(work);
	const save = (one: BillParcels, version: number | null) => inStep((context) => links.save(one, version, context));
	const at = '2098-11-30T10:00:00.000Z';
	const link = (name: string, patch: Partial<BillParcels> = {}): BillParcels => ({
		id: id(name),
		expenseBillId: id(`eb_${name}`),
		supplierId: id('sup'),
		month: '2098-11',
		mode: 'itemised',
		listId: null,
		source: null,
		version: 0,
		updatedAt: at,
		updatedBy: null,
		...patch,
	});
	// Each parcel has its own number: an order holds a parcel number once (`ORDER_PARCEL_NUMBER_KEY`).
	const parcel = (name: string, tracking: string, shippedOn: string) => ({
		id: id(name),
		orderId: id('ord'),
		number: `${id('ord')}/P${name.slice(-1)}`,
		lineIds: [],
		mode: 'manual' as const,
		courierName: 'Delhivery',
		trackingNumber: tracking,
		shippedOn,
		createdBy: null,
		createdAt: `${shippedOn}T09:00:00.000Z`,
	});

	beforeAll(async () => {
		await connectMongo();
		await shipments.save(parcel('shp_1', `${P}AWB-1`, '2098-11-02') as never);
		await shipments.save(parcel('shp_2', `${P}awb 2`, '2098-11-29') as never);
		await shipments.save(parcel('shp_3', `${P}AWB-3`, '2098-12-01') as never);
	});

	afterAll(async () => {
		await Promise.all(
			[BillParcelsModel, BillParcelRowModel, DeliveryListColumnsModel, ShipmentModel].map((model) =>
				(model as typeof ShipmentModel).deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			),
		);
		await disconnectMongo();
	});

	it('saves a bill’s link once, then only over the version read', async () => {
		const first = link('a', { listId: 'imp_1', source: { fileName: 'nov.csv', rowCount: 3 } });
		await save(first, null);
		expect(await links.forBill(id('eb_a'))).toEqual(first);
		await expect(save(link('a2', { expenseBillId: id('eb_a') }), null)).rejects.toThrow('bill_parcels_changed');
		await save({ ...first, mode: 'one_sum', listId: null, source: null, version: 1 }, 0);
		await expect(save({ ...first, version: 2 }, 0)).rejects.toThrow('bill_parcels_changed');
		expect(await links.forBill(id('eb_a'))).toMatchObject({ mode: 'one_sum', listId: null, version: 1 });
		expect(await links.forBill(id('eb_none'))).toBeNull();
	});

	it('never saves over a link whose rows the release before left inside it (steps 0152 and 0153)', async () => {
		const { id: _id, listId, ...rest } = link('old');
		const inside = [{ trackingNumber: 'AWB-1', amountINR: 168 }];
		const stored = mongoose.connection.collection<Record<string, unknown> & { _id: string }>(
			BillParcelsModel.collection.collectionName,
		);
		const left = async (over: object) => {
			await stored.deleteOne({ _id });
			await stored.insertOne({ _id, ...rest, rows: inside, version: 4, ...over });
		};
		const next = { ...link('old'), version: 5 };
		// No step has looked at it, and: changed once more after a step had moved its rows at version 3.
		for (const over of [{}, { listId, rowsAt: 3 }]) {
			await left(over);
			await expect(save(next, 4)).rejects.toThrow('bill_parcels_changed');
		}
		await left({ listId, rowsAt: 4 });
		await save(next, 4);
		expect(await stored.findOne({ _id })).toEqual({
			_id,
			...rest,
			listId,
			rows: inside,
			version: 5,
		});
	});

	it('answers as the plainest store there is does, over rows made by chance, before and after every change', async () => {
		for (let start = 1; start <= 20; start += 1) {
			const next = chance(start);
			const one = <T>(of: readonly T[]) => of[next(of.length)] as T;
			const at = `start ${start}`;
			const standing = new Map<string, BillParcels>();
			const plain = new ParcelRows(standing);
			const made: KeptParcelRow[] = [];
			for (const bill of ['x', 'y', 'z']) {
				const name = `${start}${bill}`;
				const [counts, waits] = [id(`${name}:counts`), id(`${name}:waits`)];
				const listId = one([counts, counts, counts, null]);
				const kept = link(name, { mode: one(['itemised', 'itemised', 'one_sum']), listId });
				standing.set(kept.expenseBillId, kept);
				await save(kept, null);
				for (const list of [counts, waits, null])
					for (let place = 1; place <= 1 + next(12); place += 1) {
						const trackingNumber = one(['AWB-1', 'awb 1', 'AWB-2', 'AWB-3', 'RTO', '']);
						const reason = one([null, null, 'weight_difference', 'return_to_us', 'other'] as const);
						made.push(
							keptRow({
								id: `${list ?? id(`${name}:hand`)}:${place}`,
								expenseBillId: kept.expenseBillId,
								listId: list,
								// Two parcels picked at the same moment are told apart by their ids.
								place: list ? place : 1_798_000_000_000 + next(3),
								trackingNumber,
								time: 1 + next(3),
								shipmentId: one([
									id(`shp_${start}_1`),
									id(`shp_${start}_2`),
									id(`shp_${start}_3`),
									null,
								]),
								// The most one row can have, more than the database keeps as a small number.
								amountPaise: one([null, 0, 16_810, -2_500, 10 ** 12, 3_000_000_001]),
								chargedPaise: one([null, 10_000]),
								reason,
								note: reason === 'other' ? `said ${place}` : null,
							}),
						);
					}
			}
			await plain.add(made);
			await inStep((context) => rows.add(made, context));
			const parcels = [1, 2, 3].map((number) => id(`shp_${start}_${number}`));
			const byId = <T extends { id: string }>(some: readonly T[]) =>
				[...some].sort((a, b) => (a.id < b.id ? -1 : 1));
			const inText = (some: readonly object[]) => some.map((each) => JSON.stringify(each)).sort();

			const same = async (when: string) => {
				const place = `${at}, ${when}`;
				const mine = { _id: { $regex: `^${id(String(start))}[xyz]:` } };
				const all = await BillParcelRowModel.find(mine).lean().exec();
				expect(byId(all.map(({ _id, ...row }) => ({ ...row, id: _id }))), place).toEqual(byId(plain.rows));
				expect(inText(await rows.charges(parcels)), place).toEqual(inText(await plain.charges(parcels)));
				for (const of of standing.values()) {
					for (const page of [1, 2, 9]) {
						const query = { page, pageSize: 7 };
						expect(await rows.page(of, query), place).toEqual(await plain.page(of, query));
					}
					const [sums, due] = [await rows.sums(of), await plain.sums(of)];
					expect({ ...sums, reasons: inText(sums.reasons) }, place).toEqual({
						...due,
						reasons: inText(due.reasons),
					});
					const walked: PlainParcelRow[] = [];
					let some: PlainParcelRow[];
					do walked.push(...(some = await rows.plainAfter(of, walked.at(-1), 3)));
					while (some.length === 3);
					expect(walked, place).toEqual(await plain.plainAfter(of, undefined, 1_000));
					const keys = ['AWB1', 'AWB2', 'AWB3', 'RTO', 'NONE'];
					expect(inText(await rows.given(of, keys)), place).toEqual(inText(await plain.given(of, keys)));
					await inStep(async (context) => {
						const first = await rows.firstOf(of, parcels, context);
						expect(byId(first), place).toEqual(byId(await plain.firstOf(of, parcels)));
						for (const { id: row } of made.slice(0, 5))
							expect(await rows.find(of, row, context), place).toEqual(await plain.find(of, row));
					});
				}
			};
			/** The same change on both, which say the same of it. */
			const both = async (
				when: string,
				change: (
					store: ParcelRows | MongoBillParcelRowRepository,
					context: TransactionContext,
				) => Promise<unknown>,
			) => {
				const said = await change(plain, {} as TransactionContext);
				expect(await inStep((context) => change(rows, context)), `${at}, ${when}`).toEqual(said);
				await same(when);
			};
			await same('as written');
			const [x, y, z] = [...standing.values()] as [BillParcels, BillParcels, BillParcels];
			const lists = id(`${start}x:counts`);
			for (const [from, to] of [
				[1, 3],
				[2, 99],
				[50, 60],
			] as const) {
				expect(await rows.between(lists, from, to), at).toEqual(await plain.between(lists, from, to));
				expect(await rows.totalsBetween(lists, from, to), at).toEqual(
					await plain.totalsBetween(lists, from, to),
				);
			}
			expect(await rows.ends(lists), at).toEqual(await plain.ends(lists));
			const given = { reason: 'cash_collection', note: null } as const;
			await both('a reason for a number', (store, context) =>
				store.giveReason(x, { key: 'AWB1' }, given, context),
			);
			const some = one(made);
			await both('a reason for a row', (store, context) => store.giveReason(y, { id: some.id }, given, context));
			const other = { ...some, amountPaise: 7, reason: null, note: null };
			await both('a row replaced', (store, context) => store.replace([other], context));
			await both('no row replaced', (store, context) => store.replace([], context));
			await both('the picked ones a list has', (store, context) =>
				store.dropPicked(y.expenseBillId, y.listId ?? 'none', context),
			);
			await both('all picked ones', (store, context) => store.dropPicked(z.expenseBillId, null, context));
			const taken = await inStep((context) => rows.takeAway(lists, 1, context));
			expect(taken, at).toBe(1);
			const left = (await plain.between(lists, 1, 99)).length - 1;
			await plain.takeAway(lists, 99);
			expect(await inStep((context) => rows.takeAway(lists, 99, context)), at).toBe(left);
			expect(await inStep((context) => rows.takeAway(lists, 99, context)), at).toBe(0);
			expect(await rows.ends(lists), at).toEqual({ first: null, last: null });
			expect(await rows.totalsBetween(lists, 1, 99), at).toEqual({ rows: 0, paise: '0' });
			await same('a list taken away');
		}
		expect(await rows.charges([])).toEqual([]);
		expect(await rows.given(link('none'), ['AWB1'])).toEqual([]);
	});

	it('remembers a partner’s list headings', async () => {
		expect(await links.columnsFor(id('sup'))).toBeNull();
		for (const tracking of ['AWB', 'Waybill'])
			await inStep((context) =>
				links.saveColumns({ supplierId: id('sup'), tracking, amount: 'Freight', updatedAt: at }, context),
			);
		expect(await links.columnsFor(id('sup'))).toEqual({
			supplierId: id('sup'),
			tracking: 'Waybill',
			amount: 'Freight',
			updatedAt: at,
		});
	});

	it('finds parcels by tracking number however typed, by id, and by the day they were sent', async () => {
		const found = await shipments.findByTrackingNumbers([`${P}awb-1`.toUpperCase(), `${P}AWB 2`, '']);
		expect(found.map((row) => row.id).sort()).toEqual([id('shp_1'), id('shp_2')].sort());
		expect(await shipments.findByTrackingNumbers(['', '  '])).toEqual([]);
		expect((await shipments.findByIds([id('shp_3'), id('shp_x')])).map((row) => row.id)).toEqual([id('shp_3')]);
		expect(await shipments.findByIds([])).toEqual([]);
		const november = (await shipments.listShippedBetween('2098-11-01', '2098-11-30')).filter((row) =>
			row.id.startsWith(P),
		);
		expect(november.map((row) => row.id)).toEqual([id('shp_1'), id('shp_2')]);
	});
});
