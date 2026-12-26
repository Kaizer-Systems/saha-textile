import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { BillParcelsModel, DeliveryListColumnsModel } from '../src/models/bill-parcels.model';
import { ShipmentModel } from '../src/models/orders-build.model';
import { MongoBillParcelsRepository } from '../src/repositories/bill-parcels.repository';
import { MongoShipmentRepository } from '../src/repositories/orders-build.repository';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Split-charge brief DB1–DB2 and MS1 (30 Nov 2026): partners' bills linked to parcels, their remembered list headings,
 * and the parcel reads matching and month-end shipping use. On the test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- env MONGODB_DB_NAME=saha_textile_test RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/bill-parcels.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('delivery partners’ bills and parcels (integration, rs0)', () => {
	const P = runPrefix('bill_parcels');
	const id = (name: string) => `${P}${name}`;
	const links = new MongoBillParcelsRepository();
	const shipments = new MongoShipmentRepository();
	const at = '2098-11-30T10:00:00.000Z';
	const link = (name: string, patch: Record<string, unknown> = {}) => ({
		id: id(name),
		expenseBillId: id(`eb_${name}`),
		supplierId: id('sup'),
		month: '2098-11',
		mode: 'itemised' as const,
		source: null,
		rows: [],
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
			[BillParcelsModel, DeliveryListColumnsModel, ShipmentModel].map((model) =>
				(model as typeof ShipmentModel).deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			),
		);
		await disconnectMongo();
	});

	it('saves a bill’s link once, then only over the version read', async () => {
		const first = link('a', { rows: [{ trackingNumber: 'AWB-1', amountINR: 168, shipmentId: id('shp_1') }] });
		await links.save(first as never, null);
		expect(await links.forBill(id('eb_a'))).toMatchObject({
			id: id('a'),
			version: 0,
			rows: [{ shipmentId: id('shp_1') }],
		});
		await expect(links.save(link('a2', { expenseBillId: id('eb_a') }) as never, null)).rejects.toThrow(
			'bill_parcels_changed',
		);
		await links.save({ ...first, mode: 'one_sum', rows: [], version: 1 } as never, 0);
		await expect(links.save({ ...first, version: 2 } as never, 0)).rejects.toThrow('bill_parcels_changed');
		expect(await links.forBill(id('eb_a'))).toMatchObject({ mode: 'one_sum', version: 1 });
		expect(await links.forBill(id('eb_none'))).toBeNull();
	});

	it('lists a month’s links and the links that list given parcels', async () => {
		await links.save(
			link('b', { rows: [{ trackingNumber: 'AWB-2', amountINR: 90, shipmentId: id('shp_2') }] }) as never,
			null,
		);
		await links.save(link('c', { month: '2098-12' }) as never, null);
		expect((await links.listForMonths(['2098-11'])).map((row) => row.id).sort()).toEqual([id('a'), id('b')].sort());
		expect(await links.listForMonths([])).toEqual([]);
		expect((await links.listCovering([id('shp_2'), id('shp_9')])).map((row) => row.id)).toEqual([id('b')]);
		expect(await links.listCovering([])).toEqual([]);
	});

	it('remembers a partner’s list headings', async () => {
		expect(await links.columnsFor(id('sup'))).toBeNull();
		await links.saveColumns({ supplierId: id('sup'), tracking: 'AWB', amount: 'Freight', updatedAt: at });
		await links.saveColumns({ supplierId: id('sup'), tracking: 'Waybill', amount: 'Freight', updatedAt: at });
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
