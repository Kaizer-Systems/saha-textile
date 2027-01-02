import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { giveParcelRowsRecords } from '../src/migrations/parcel-rows-of-their-own';
import { BillParcelRowModel, BillParcelsModel } from '../src/models/bill-parcels.model';
import { MongoBillParcelsRepository } from '../src/repositories/bill-parcels.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, everything, meanwhile, ownDatabase, put, stored } from './own-database';

/** Release steps 0152 and 0153: the rows of a courier's bill leave its link, before and after the releases change over. */
const MATCHED_AT = '2026-12-01T06:00:00.000Z';
const row = (trackingNumber: string, amountINR: number, over: Doc = {}): Doc => ({
	trackingNumber,
	amountINR,
	shipmentId: null,
	orderId: null,
	parcelNumber: null,
	sentOn: null,
	chargedINR: null,
	reason: null,
	note: null,
	matchedBy: null,
	...over,
});
const parcel = (number: number) => ({
	shipmentId: `shp_${number}`,
	orderId: `ord_${number}`,
	parcelNumber: `ST-${number}/P1`,
	sentOn: '2026-11-28',
});
/** A link as the release before saves it: its rows stand inside it, and it names no list. */
const link = (bill: number, rows: Doc[], over: Doc = {}): Doc => ({
	_id: `bpl_${bill}`,
	expenseBillId: `eb_${bill}`,
	supplierId: 'sup_1',
	month: '2026-11',
	mode: 'itemised',
	source: { fileName: 'nov.csv', rowCount: 3 },
	rows,
	version: 3,
	updatedAt: MATCHED_AT,
	updatedBy: 'adm_1',
	...over,
});
/** As the release before saves a change: all it knows of a link, one version on. */
const savedByTheOldOne = (bill: number, set: Doc) =>
	mongoose.connection
		.collection<Doc & { _id: string }>(BillParcelsModel.collection.collectionName)
		.updateOne({ _id: `bpl_${bill}` }, { $set: set });

describe.skipIf(!hasMongoEnv())('the rows of couriers’ bills as records of their own (integration, rs0)', () => {
	ownDatabase('parcel_rows');
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const LISTED = [
		row('AWB-1', 168.1, { ...parcel(1), chargedINR: 100, matchedBy: 'tracking' }),
		row('AWB-9', 90, { ...parcel(9), matchedBy: 'hand' }),
		row('awb 1', 40, { ...parcel(1), reason: 'weight_difference', matchedBy: 'tracking' }),
		row('RTO', 60, { reason: 'other', note: 'a fine' }),
		row('AWB-8', 0.01, { ...parcel(8), matchedBy: 'hand' }),
	];
	const none = { orderId: null, parcelNumber: null, sentOn: null, shipmentId: null };
	const plain = { chargedPaise: null, reason: null, note: null, time: 1, expenseBillId: 'eb_1' };
	const moment = Date.parse(MATCHED_AT);
	/** Worked out by hand: the list's three rows in their order, then the two picked by hand, in paise. */
	const RECORDS = [
		{
			...plain,
			...parcel(1),
			_id: 'bpl_1:list:1',
			listId: 'bpl_1:list',
			place: 1,
			key: 'AWB1',
			trackingNumber: 'AWB-1',
			amountPaise: 16_810,
			chargedPaise: 10_000,
			matchedBy: 'tracking',
		},
		{
			...plain,
			...parcel(1),
			_id: 'bpl_1:list:2',
			listId: 'bpl_1:list',
			place: 2,
			key: 'AWB1',
			time: 2,
			trackingNumber: 'awb 1',
			amountPaise: 4_000,
			reason: 'weight_difference',
			matchedBy: 'tracking',
		},
		{
			...plain,
			...none,
			_id: 'bpl_1:list:3',
			listId: 'bpl_1:list',
			place: 3,
			key: 'RTO',
			trackingNumber: 'RTO',
			amountPaise: 6_000,
			reason: 'other',
			note: 'a fine',
			matchedBy: null,
		},
		{
			...plain,
			...parcel(8),
			_id: 'eb_1:shp_8',
			listId: null,
			place: moment + 4,
			key: 'AWB8',
			trackingNumber: 'AWB-8',
			amountPaise: 1,
			matchedBy: 'hand',
		},
		{
			...plain,
			...parcel(9),
			_id: 'eb_1:shp_9',
			listId: null,
			place: moment + 1,
			key: 'AWB9',
			trackingNumber: 'AWB-9',
			amountPaise: 9_000,
			matchedBy: 'hand',
		},
	];

	it('writes each row as a record, names the list on the link, and leaves the rows inside it for a rollback', async () => {
		const oneSum = link(2, [], { mode: 'one_sum', source: null });
		const byHand = link(3, [row('', 5), row('-', 6), row('AWB-9', 7, { ...parcel(9), matchedBy: 'hand' })]);
		await put(BillParcelsModel, link(1, LISTED), oneSum, byHand);
		expect(await giveParcelRowsRecords()).toBe('8 rows of 2 courier bills are records of their own now');
		expect(await allStored(BillParcelRowModel, { expenseBillId: 'eb_1' })).toEqual(RECORDS);
		expect(await stored(BillParcelsModel, 'bpl_1')).toEqual({
			...link(1, LISTED),
			listId: 'bpl_1:list',
			rowsAt: 3,
		});
		expect(await stored(BillParcelsModel, 'bpl_2')).toEqual({ ...oneSum, listId: null, rowsAt: 3 });
		// Rows with no number are each the first of their own.
		const others = await allStored(BillParcelRowModel, { expenseBillId: 'eb_3' });
		expect(others.map(({ _id, key, time }) => [_id, key, time])).toEqual([
			['bpl_3:list:1', null, 1],
			['bpl_3:list:2', null, 1],
			['eb_3:shp_9', 'AWB9', 1],
		]);
		const before = await everything();
		expect(await giveParcelRowsRecords()).toBe('every row of a courier’s bill is a record of its own already');
		expect(await everything()).toEqual(before);
	});

	it('has nothing to do in a new database', async () => {
		expect(await giveParcelRowsRecords()).toBe('every row of a courier’s bill is a record of its own already');
		expect(await allStored(BillParcelRowModel)).toEqual([]);
	});

	it('run again after the change-over, takes what the release before saved meanwhile, and only that', async () => {
		await put(BillParcelsModel, link(1, LISTED), link(4, [row('AWB-4', 4)]));
		await giveParcelRowsRecords();
		// The old release: a list in the place of the first bill's, and a bill it matches for the first time.
		await savedByTheOldOne(1, { rows: [row('RTO', 61)], version: 4 });
		await put(BillParcelsModel, link(5, [row('AWB-5', 5)]));
		// The new one, on the bill nobody else touched.
		const links = new MongoBillParcelsRepository();
		const fourth = await links.forBill('eb_4');
		if (!fourth) throw new Error('the fourth link is there');
		const change = { ...fourth, mode: 'one_sum' as const, listId: null, version: 4 };
		await new MongoTransactionManager().withTransaction((context) => links.save(change, 3, context));

		expect(await giveParcelRowsRecords()).toBe('2 rows of 2 courier bills are records of their own now');
		const rows = await allStored(BillParcelRowModel);
		expect(rows.map(({ _id, trackingNumber, amountPaise }) => [_id, trackingNumber, amountPaise])).toEqual([
			['bpl_1:list:1', 'RTO', 6_100],
			['bpl_4:list:1', 'AWB-4', 400],
			['bpl_5:list:1', 'AWB-5', 500],
		]);
		expect(await stored(BillParcelsModel, 'bpl_1')).toMatchObject({ listId: 'bpl_1:list', rowsAt: 4, version: 4 });
		const saved = await stored(BillParcelsModel, 'bpl_4');
		expect(saved).toMatchObject({ mode: 'one_sum', listId: null, version: 4 });
		expect(saved).not.toHaveProperty('rowsAt');
		expect(await giveParcelRowsRecords()).toBe('every row of a courier’s bill is a record of its own already');
	});

	it('writes what stands when its step ends: a save in the middle of it, and a second run at the same moment', async () => {
		await put(BillParcelsModel, link(1, LISTED));
		meanwhile(BillParcelsModel, 'updateOne', {
			before: () => savedByTheOldOne(1, { rows: [row('RTO', 62)], version: 4 }),
		});
		expect(await giveParcelRowsRecords()).toBe('1 rows of 1 courier bills are records of their own now');
		expect(await allStored(BillParcelRowModel)).toMatchObject([{ _id: 'bpl_1:list:1', amountPaise: 6_200 }]);
		await savedByTheOldOne(1, { rows: LISTED, version: 5 });
		await Promise.all([giveParcelRowsRecords(), giveParcelRowsRecords()]);
		expect(await allStored(BillParcelRowModel)).toEqual(RECORDS);
	});
});
