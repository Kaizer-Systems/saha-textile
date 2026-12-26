import {
	MongoAdminOrderRepository,
	MongoShipmentRepository,
	MongoTransactionManager,
	OrderModel,
	ShipmentModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Order, OrderSettings, Shipment } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * A step asked from a tab left open (owner, 23 Dec 2026), on the real replica set. Each "copy" is its own
 * AdminOrdersService over the same test database, started together outside any session; orders and parcels are the
 * real Mongo repositories with their real transactions, so what a losing copy wrote is really undone.
 *
 * Two tabs, a double click or two API copies end in exactly one change, and the other is told by name where the order
 * (or the parcel) has got to:
 * - Processing sent twice at once from Placed: one step, the other `order_status_changed` naming Processing;
 * - the tab left open pressing again afterwards: refused the same way, nothing written;
 * - the menu's Cancel sent twice at once: one cancel, the other `order_status_changed` naming Cancelled;
 * - one parcel marked delivered twice at once: one delivery (and the order Delivered once), the other
 *   `parcel_status_changed` naming Delivered;
 * - a revision that moved while the status stayed is still the plain `stale_revision` refusal.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/admin-orders-stale-step-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_stale_step';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-23T06:00:00.000Z');
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const makeOrder = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_stale',
		orderNumber: 'ST-2612-555001',
		currency: 'INR',
		lines: [
			{
				lineId: 'l1',
				productId: 'p1',
				title: { en: 'Kanjivaram saree' },
				sku: 'SAR-1',
				quantity: 1,
				unitPriceINR: 6_000,
				unitPricePaid: 6_000,
				lineTotalINR: 6_000,
				lineTotalPaid: 6_000,
			},
		],
		subtotalINR: 6_000,
		subtotalPaid: 6_000,
		totalINR: 6_000,
		totalPaid: 6_000,
		status: 'placed',
		paymentStatus: 'paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
		addresses: { billing: address, delivery: address },
		createdAt: '2026-12-22T05:00:00.000Z',
		...over,
	});
const step = (to: string, from: string, revision: number, cancel: object | null = null) =>
	({ to, from, comment: null, shipped: null, delivered: null, cancel, lineIds: [], revision }) as never;
const actor = (index: number) => ({ id: `adm_${index}`, name: `Tab ${index + 1}` });
const refusal = (code: string, status: string) => ({
	response: { issues: [expect.objectContaining({ code, params: { status } })] },
});

describe.skipIf(!hasMongoEnv())('a step from a tab left open, raced by two API copies on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const shipments = new MongoShipmentRepository();

	/** One API copy: the real order and parcel stores and transactions; what these steps do not touch is left empty. */
	function copy(): AdminOrdersService {
		const parts: unknown[] = [
			orders,
			{ listByOrder: async () => [] },
			{ listByOrder: async () => [] },
			shipments,
			{ get: async () => OrderSettings.parse({}) },
			{ findById: async () => null },
			{ balance: async () => 0, append: async () => undefined, list: async () => ({ rows: [] }) },
			NOT_CONNECTED_EINVOICE,
			NOT_CONNECTED_EWAYBILL,
			{ childNumber: async () => 'x', issue: async () => 'y' },
			{ check: async (input: object) => input },
			new MongoTransactionManager(),
			{ release: async () => undefined, sell: async () => new Map() },
		];
		return new (AdminOrdersService as unknown as new (...args: unknown[]) => AdminOrdersService)(...parts);
	}

	const stored = async () => (await orders.findById('ord_stale')) as Order;
	const statusEntries = (order: Order) => order.history.filter((entry) => entry.kind === 'status');

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await OrderModel.syncIndexes();
		await ShipmentModel.syncIndexes();
	}, 180_000);

	beforeEach(async () => {
		await OrderModel.deleteMany({});
		await ShipmentModel.deleteMany({});
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('Processing sent twice at once from Placed: one step, the other told the order moved on', async () => {
		await orders.create(makeOrder(), null);
		const opened = await stored();
		const copies = [copy(), copy()];
		const results = await raceAtOnce(2, (index) =>
			copies[index]!.changeStatus('ord_stale', step('processing', 'placed', opened.revision), actor(index), NOW),
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.find((result) => !result.ok)?.error).toMatchObject(
			refusal('order_status_changed', 'processing'),
		);
		const after = await stored();
		expect(after).toMatchObject({ status: 'processing', revision: opened.revision + 1 });
		expect(statusEntries(after)).toHaveLength(1);

		// The tab left open presses again, with what it still shows: refused by name, nothing written.
		await expect(
			copy().changeStatus('ord_stale', step('processing', 'placed', opened.revision), actor(1), NOW),
		).rejects.toMatchObject(refusal('order_status_changed', 'processing'));
		// …and a later step from the status it never saw is refused the same way.
		await expect(
			copy().changeStatus('ord_stale', step('packed', 'placed', after.revision), actor(1), NOW),
		).rejects.toMatchObject(refusal('order_status_changed', 'processing'));
		expect(await stored()).toMatchObject({ status: 'processing', revision: after.revision });
	});

	it('the menu’s Cancel sent twice at once: one cancel, the other told the order is Cancelled', async () => {
		await orders.create(makeOrder({ paymentStatus: 'unpaid' }), null);
		const opened = await stored();
		const cancel = { reason: 'customerAsked', note: null };
		const copies = [copy(), copy()];
		const results = await raceAtOnce(2, (index) =>
			copies[index]!.changeStatusFromMenu(
				'ord_stale',
				step('cancelled', 'placed', opened.revision, cancel),
				actor(index),
				NOW,
			),
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.find((result) => !result.ok)?.error).toMatchObject(refusal('order_status_changed', 'cancelled'));
		const after = await stored();
		expect(after.status).toBe('cancelled');
		expect(statusEntries(after)).toHaveLength(1);
		expect(after.statusTimeline.filter((entry) => entry.status === 'cancelled')).toHaveLength(1);
	});

	it('one parcel marked delivered twice at once: one delivery, the other told the parcel moved on', async () => {
		await orders.create(makeOrder({ status: 'shipped' }), null);
		await shipments.save(
			Shipment.parse({
				id: 'shp_1',
				orderId: 'ord_stale',
				number: 'ST-2612-555001/P1',
				lineIds: ['l1'],
				pieces: [{ lineId: 'l1', quantity: 1 }],
				mode: 'manual',
				courierName: 'Blue Dart',
				trackingNumber: 'BD1234567',
				shippedOn: '2026-12-22',
				status: 'shipped',
				createdBy: 'adm_0',
				createdAt: '2026-12-22T08:00:00.000Z',
			}),
		);
		const opened = await stored();
		const move = {
			to: 'delivered',
			from: 'shipped',
			courier: null,
			deliveredOn: '2026-12-23',
			receivedBy: null,
			podReference: null,
			comment: null,
			revision: opened.revision,
		} as never;
		const copies = [copy(), copy()];
		const results = await raceAtOnce(2, (index) =>
			copies[index]!.moveParcel('ord_stale', 'shp_1', move, actor(index), NOW),
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.find((result) => !result.ok)?.error).toMatchObject(
			refusal('parcel_status_changed', 'delivered'),
		);
		const [parcel] = await shipments.listByOrder('ord_stale');
		expect(parcel).toMatchObject({ status: 'delivered', deliveredOn: '2026-12-23' });
		expect(parcel!.events.filter((event) => event.status === 'delivered')).toHaveLength(1);
		const after = await stored();
		// The last parcel delivered closes the order, once.
		expect(after).toMatchObject({ status: 'delivered', revision: opened.revision + 1 });
		expect(statusEntries(after)).toHaveLength(1);
		expect(after.history.filter((entry) => entry.kind === 'shipment')).toHaveLength(1);

		// The parcel pop-up left open presses again: refused by name, nothing written.
		await expect(copy().moveParcel('ord_stale', 'shp_1', move, actor(1), NOW)).rejects.toMatchObject(
			refusal('parcel_status_changed', 'delivered'),
		);
		expect((await stored()).revision).toBe(after.revision);
	});

	it('a revision that moved while the status stayed is the plain stale-revision refusal', async () => {
		await orders.create(makeOrder(), null);
		const opened = await stored();
		// Someone saved the order (a comment, an address) without moving it on.
		await orders.update(opened, opened.revision);
		await expect(
			copy().changeStatus('ord_stale', step('processing', 'placed', opened.revision), actor(0), NOW),
		).rejects.toMatchObject({ response: { issues: [expect.objectContaining({ code: 'stale_revision' })] } });
		expect(await stored()).toMatchObject({ status: 'placed', revision: opened.revision + 1 });
	});
});
