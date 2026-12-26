import {
	CreditNoteModel,
	MongoAdminOrderRepository,
	MongoCreditNoteRepository,
	MongoOrderReturnRepository,
	MongoShipmentRepository,
	MongoTaxInvoiceRepository,
	MongoTransactionManager,
	OrderModel,
	ShipmentModel,
	TaxInvoiceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Order, OrderSettings, Shipment, TaxInvoice } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL, splitTax } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { ParcelEndStatesService } from '../src/admin-orders/parcel-end-states.service';
import { ReturnsService } from '../src/returns/returns.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * How a parcel ends, raced on the real replica set (audit A-37, C4-3.12). Each "copy" is its own set of the services the
 * API runs, over the same test database, started together. Orders, parcels, tax invoices and credit notes are the real
 * Mongo repositories with their real transactions, so what a losing copy wrote is really undone.
 *
 * A double press, a retry and two API copies each end in exactly one outcome:
 * - "came back" pressed twice: the parcel ends once, one draft credit note, both presses answered with it;
 * - "came back" and "lost", or "came back" and "Delivered", at once: one of them holds, the other is refused;
 * - a step whose draft fails leaves the parcel and the order as they were;
 * - "Set back to Shipped" waits for the parcel's credit note to be undone (cancelled, or by a debit note once its month is
 *   filed), then holds once however often it is pressed.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/parcel-end-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_parcel_end';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-24T07:00:00.000Z');
const STAFF = { id: 'adm_1', name: 'Owner' };
const PRICE = 2_100;

const orderOf = (lineIds: string[]) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000091',
		currency: 'INR',
		lines: lineIds.map((lineId) => ({
			lineId,
			productId: `p_${lineId}`,
			variationId: `v_${lineId}`,
			title: { en: 'Cream Kalamkari Print Saree' },
			sku: `ST-${lineId}`,
			quantity: 1,
			unitPriceINR: PRICE,
			unitPricePaid: PRICE,
			lineTotalINR: PRICE,
			lineTotalPaid: PRICE,
			unitCostINR: 900,
		})),
		subtotalINR: PRICE * lineIds.length,
		subtotalPaid: PRICE * lineIds.length,
		totalINR: PRICE * lineIds.length,
		totalPaid: PRICE * lineIds.length,
		status: 'shipped',
		paymentStatus: 'paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
		createdAt: '2026-12-20T05:00:00.000Z',
	});

const invoiceOf = (lineIds: string[]) => {
	const lines = lineIds.map((lineId) => ({
		lineId,
		sku: `ST-${lineId}`,
		title: 'Cream Kalamkari Print Saree',
		hsn: '5407',
		quantity: 1,
		unit: 'PCS',
		unitPriceINR: PRICE,
		ratePercent: 5,
		...splitTax(PRICE, 5, false),
	}));
	const sum = (field: 'taxableINR' | 'cgstINR' | 'sgstINR') =>
		Math.round(lines.reduce((total, row) => total + row[field] * 100, 0)) / 100;
	return TaxInvoice.parse({
		id: 'ti_1',
		number: 'TI/26-27/000091',
		date: '2026-12-22',
		gstRegistrationId: 'gst_wb',
		gstin: '19AAAAA0000A1Z5',
		locationId: 'loc_bar',
		orderId: 'ord_1',
		orderNumber: 'ST-2612-000091',
		shipmentId: null,
		seller: { name: 'Saha Textile', gstin: '19AAAAA0000A1Z5', address: 'Barasat', stateCode: '19' },
		buyer: { name: 'Priya Sharma', gstin: null, address: 'Kolkata', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		lines,
		shippingINR: 0,
		taxableINR: sum('taxableINR'),
		cgstINR: sum('cgstINR'),
		sgstINR: sum('sgstINR'),
		igstINR: 0,
		roundOffINR: 0,
		totalINR: PRICE * lineIds.length,
		voucherId: 'jv_ti',
		createdBy: 'adm_1',
		createdAt: '2026-12-22T06:00:00.000Z',
	});
};

const parcelOf = (id: string, lineIds: string[], over: Partial<Shipment> = {}) =>
	Shipment.parse({
		id,
		orderId: 'ord_1',
		number: `ST-2612-000091/${id}`,
		lineIds,
		mode: 'manual',
		courierName: 'Delhivery',
		trackingNumber: `DL-${id}`,
		shippedOn: '2026-12-22',
		status: 'shipped',
		createdBy: 'adm_1',
		createdAt: '2026-12-22T07:00:00.000Z',
		...over,
	});

describe.skipIf(!hasMongoEnv())('how a parcel ends, raced by two API copies on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const shipments = new MongoShipmentRepository();
	const invoices = new MongoTaxInvoiceRepository();
	const creditNotes = new MongoCreditNoteRepository();
	const returnRows = new MongoOrderReturnRepository();
	const models = [OrderModel, ShipmentModel, TaxInvoiceModel, CreditNoteModel];

	/** One API copy: its own services on the shared database. `auditFails`: the last write of the step is refused. */
	function copy(options: { auditFails?: boolean } = {}) {
		const tx = new MongoTransactionManager();
		const adminArgs: unknown[] = [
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
			tx,
			{ release: async () => undefined, sell: async () => new Map<string, number>() },
		];
		const admin = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(
			...adminArgs,
		);
		// The page a step answers with is not what is raced here.
		vi.spyOn(admin, 'detail').mockResolvedValue({} as Awaited<ReturnType<AdminOrdersService['detail']>>);
		const parcels = new ParcelEndStatesService(orders, shipments, creditNotes, returnRows, tx, admin);
		const returnsArgs: unknown[] = [
			orders,
			shipments,
			invoices,
			returnRows,
			creditNotes,
			{ listForOrder: async () => [] },
			null,
			null,
			null,
			{ listForProduct: async () => [] },
			{ get: async () => ({}) },
			{ list: async () => [] },
			{ list: async () => [] },
			{
				append: async () => {
					if (options.auditFails) throw new Error('audit_down');
				},
			},
			tx,
			...Array<null>(14).fill(null),
			parcels,
		];
		const returns = new (ReturnsService as unknown as new (...parts: unknown[]) => ReturnsService)(...returnsArgs);
		// The s.34 deadline comes from installed rule data; here it is simply a day well ahead.
		vi.spyOn(returns as unknown as { noteDeadline: () => Promise<string> }, 'noteDeadline').mockResolvedValue(
			'2027-11-30',
		);
		return { admin, parcels, returns };
	}

	const stored = async () => (await orders.findById('ord_1')) as Order;
	const parcel = async (id: string) =>
		(await shipments.listByOrder('ord_1')).find((row) => row.id === id) as Shipment;
	const allNotes = () => creditNotes.listForOrder('ord_1');
	const steps = (order: Order) => order.history.map((entry) => [entry.kind, entry.to ?? entry.detail['to']]);

	async function seed(lineIds: string[], parcels: Shipment[]) {
		await orders.create(orderOf(lineIds), null);
		await invoices.insert(invoiceOf(lineIds));
		for (const row of parcels) await shipments.save(row);
	}

	beforeAll(async () => {
		// Only the indexes of the collections raced here: a fresh test database would else build every model's.
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		for (const model of models) await model.createIndexes();
	}, 120_000);

	beforeEach(async () => {
		vi.restoreAllMocks();
		await OrderModel.deleteMany({});
		await ShipmentModel.deleteMany({});
		await TaxInvoiceModel.deleteMany({});
		await CreditNoteModel.deleteMany({});
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('"came back" pressed twice at once: the parcel ends once, one draft, both answered with it', async () => {
		await seed(['a'], [parcelOf('shp_1', ['a'])]);
		const results = await raceAtOnce(2, () => copy().returns.undelivered('ord_1', 'shp_1', 'adm_1', NOW));
		expect(results.map((result) => result.ok)).toEqual([true, true]);
		const notes = await allNotes();
		expect(notes.map((note) => [note.kind, note.status, note.totalINR])).toEqual([['undelivered', 'draft', PRICE]]);
		expect(results.map((result) => (result.ok ? result.value.id : null))).toEqual([notes[0]?.id, notes[0]?.id]);
		expect(await parcel('shp_1')).toMatchObject({ status: 'returned', endedOn: '2026-12-24' });
		const order = await stored();
		expect([order.status, order.closedAt, order.revision]).toEqual(['not_delivered', NOW.toISOString(), 1]);
		expect(steps(order)).toEqual([
			['shipment', 'returned'],
			['status', 'not_delivered'],
		]);
		// Pressed again later: the same note, nothing written.
		expect((await copy().returns.undelivered('ord_1', 'shp_1', 'adm_1', NOW)).id).toBe(notes[0]?.id);
		expect((await stored()).revision).toBe(1);
	});

	it('"came back" and "lost" at once: one holds with its own note, the other is refused and leaves nothing', async () => {
		await seed(['a'], [parcelOf('shp_1', ['a'])]);
		const results = await raceAtOnce(2, (index: number) =>
			index === 0
				? copy().returns.undelivered('ord_1', 'shp_1', 'adm_1', NOW)
				: copy().returns.lostInTransit(
						'ord_1',
						'shp_1',
						{ cause: 'lost', outcome: 'write_off', note: '' },
						'adm_1',
						NOW,
					),
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const notes = await allNotes();
		const ended = await parcel('shp_1');
		expect([notes.length, notes[0]?.kind]).toEqual([
			1,
			ended.status === 'returned' ? 'undelivered' : 'lost_in_transit',
		]);
		expect((await stored()).revision).toBe(1);
	});

	it('"came back" and Delivered at once: never both; a parcel that came back is not delivered afterwards', async () => {
		await seed(['a'], [parcelOf('shp_1', ['a'])]);
		const deliver = () =>
			copy().admin.moveParcel(
				'ord_1',
				'shp_1',
				{
					to: 'delivered',
					courier: null,
					deliveredOn: '2026-12-24',
					receivedBy: null,
					podReference: null,
					comment: null,
					revision: 0,
				},
				STAFF,
				NOW,
			);
		const results = await raceAtOnce<unknown>(2, (index: number) =>
			index === 0 ? copy().returns.undelivered('ord_1', 'shp_1', 'adm_1', NOW) : deliver(),
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const ended = await parcel('shp_1');
		const order = await stored();
		const returned = ended.status === 'returned';
		expect([ended.status, order.status, (await allNotes()).length, order.revision]).toEqual(
			returned ? ['returned', 'not_delivered', 1, 1] : ['delivered', 'delivered', 0, 1],
		);
		await expect(deliver()).rejects.toMatchObject({
			response: { issues: [{ code: returned ? 'parcel_ended' : 'parcel_cannot_move' }] },
		});
	});

	it('a step whose draft does not land leaves the parcel and the order as they were', async () => {
		await seed(['a'], [parcelOf('shp_1', ['a'])]);
		await expect(copy({ auditFails: true }).returns.undelivered('ord_1', 'shp_1', 'adm_1', NOW)).rejects.toThrow(
			'audit_down',
		);
		expect([(await parcel('shp_1')).status, (await stored()).status, (await stored()).revision]).toEqual([
			'shipped',
			'shipped',
			0,
		]);
		expect(await allNotes()).toEqual([]);
	});

	it('a lost parcel beside a delivered one leaves the order Delivered; set back once its note is cancelled, once', async () => {
		await seed(
			['a', 'b'],
			[parcelOf('shp_1', ['a'], { status: 'delivered', deliveredOn: '2026-12-23' }), parcelOf('shp_2', ['b'])],
		);
		const note = await copy().returns.lostInTransit(
			'ord_1',
			'shp_2',
			{ cause: 'lost', outcome: 'write_off', note: '' },
			'adm_1',
			NOW,
		);
		expect(note.totalINR).toBe(PRICE);
		expect([(await stored()).status, (await parcel('shp_2')).status]).toEqual(['delivered', 'lost']);
		const back = () =>
			copy().parcels.backOnWay(
				'ord_1',
				'shp_2',
				{ reason: 'Courier found the parcel', from: 'lost', revision: 1 },
				STAFF,
				NOW,
			);
		await expect(back()).rejects.toMatchObject({ response: { issues: [{ code: 'parcel_has_credit_note' }] } });
		await CreditNoteModel.updateOne({ _id: note.id }, { $set: { status: 'cancelled' } }, { strict: false });
		const results = await raceAtOnce(2, back);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const again = await parcel('shp_2');
		expect([again.status, again.endedOn, again.corrections.map((row) => [row.from, row.reason])]).toEqual([
			'shipped',
			null,
			[['lost', 'Courier found the parcel']],
		]);
		const order = await stored();
		expect([order.status, order.closedAt, order.revision]).toEqual(['shipped', null, 2]);
	});

	it('a note undone by a debit note stands no more: the parcel is set back, and a second loss makes its own note', async () => {
		await seed(['a'], [parcelOf('shp_1', ['a'])]);
		const lose = () =>
			copy().returns.lostInTransit(
				'ord_1',
				'shp_1',
				{ cause: 'lost', outcome: 'write_off', note: '' },
				'adm_1',
				NOW,
			);
		const first = await lose();
		// Its GST month was filed, so it was undone by a debit note: the note itself stays issued.
		await CreditNoteModel.updateOne(
			{ _id: first.id },
			{ $set: { status: 'issued', debitNoteId: 'dn_1' } },
			{ strict: false },
		);
		await copy().parcels.backOnWay('ord_1', 'shp_1', { reason: 'Found at the depot', revision: 1 }, STAFF, NOW);
		expect([(await parcel('shp_1')).status, (await stored()).status]).toEqual(['shipped', 'shipped']);
		const second = await lose();
		expect(second.id).not.toBe(first.id);
		expect([second.status, second.totalINR, (await allNotes()).length]).toEqual(['draft', PRICE, 2]);
		expect([(await parcel('shp_1')).status, (await stored()).status]).toEqual(['lost', 'not_delivered']);
	});
});
