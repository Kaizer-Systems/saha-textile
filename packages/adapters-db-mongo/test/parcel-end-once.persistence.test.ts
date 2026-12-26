import { CreditNote, Shipment, type ShipmentStatus } from '@saha-textile/contracts';
import { parcelEndedAs } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner, raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { markParcelsThatCameBackOrWereLost } from '../src/migrations/parcel-end-states';
import { OrderModel } from '../src/models/order.model';
import { ShipmentModel } from '../src/models/orders-build.model';
import { CreditNoteModel } from '../src/models/returns.model';
import { MongoAdminOrderRepository, MongoShipmentRepository } from '../src/repositories/orders-build.repository';
import { MongoCreditNoteRepository } from '../src/repositories/returns.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * A parcel that came back or was lost is marked so exactly once, and its draft credit note is made once, with two
 * people or two copies of the API at the same moment (audit A-37, C4-3.12):
 *  - the parcel's guarded save lands only while the parcel is still where it was read (old rows with no status too);
 *  - the step's one transaction (the parcel's end, then the draft under the parcel's own id) ends one parcel and makes
 *    one draft, whoever loses;
 *  - release step 0082 marks the parcels already written from their credit notes and works their orders' status out,
 *    and a second run changes nothing.
 * On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_s25_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/parcel-end-once.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('a parcel’s end, exactly once (integration, rs0)', () => {
	const scope = runPrefix('s25_parcel');
	const transactions = new MongoTransactionManager();
	const shipments = new MongoShipmentRepository();
	const orders = new MongoAdminOrderRepository();
	const notes = new MongoCreditNoteRepository();
	const at = '2026-12-24T06:00:00.000Z';

	const parcel = (id: string, orderId: string, lineIds: string[], status: ShipmentStatus | null): Shipment =>
		Shipment.parse({
			id: `${scope}${id}`,
			orderId: `${scope}${orderId}`,
			number: `${scope}${orderId}/${id}`,
			lineIds,
			mode: 'manual',
			courierName: 'Delhivery',
			trackingNumber: `${scope}${id}`,
			shippedOn: '2026-12-18',
			deliveredOn: status === 'delivered' ? '2026-12-20' : null,
			status,
			createdBy: null,
			createdAt: at,
		});

	const note = (id: string, orderId: string, shipmentId: string, kind: CreditNote['kind']): CreditNote =>
		CreditNote.parse({
			id,
			number: null,
			status: 'draft',
			kind,
			date: '2026-12-22',
			invoiceId: `${scope}inv`,
			invoiceNumber: 'TI/26-27/000001',
			invoiceDate: '2026-12-18',
			gstRegistrationId: `${scope}reg`,
			gstin: `${scope}19AAAAA0000A1Z5`,
			locationId: `${scope}loc`,
			orderId: `${scope}${orderId}`,
			orderNumber: `${scope}${orderId}`,
			buyer: { name: 'A buyer', stateCode: '19' },
			placeOfSupply: '19',
			interState: false,
			reason: 'Parcel came back undelivered',
			refundTo: 'original_payment',
			shipmentId: `${scope}${shipmentId}`,
			lines: [
				{
					lineId: 'a',
					sku: 'V1',
					title: 'Red Katan',
					hsn: '5007',
					quantity: 1,
					unitPriceINR: 5250,
					ratePercent: 5,
					taxableINR: 5000,
					cgstINR: 125,
					sgstINR: 125,
					totalINR: 5250,
					outcome: 'restock',
					unitCostINR: 2600,
				},
			],
			taxableINR: 5000,
			cgstINR: 125,
			sgstINR: 125,
			igstINR: 0,
			roundOffINR: 0,
			totalINR: 5250,
			deadline: '2027-11-30',
			createdAt: at,
		});

	/** A shipped order of line a (1 piece) and line b (1 piece). */
	const seedOrder = (id: string) =>
		insertRaw(OrderModel, {
			_id: `${scope}${id}`,
			orderNumber: `${scope}${id}`,
			status: 'shipped',
			currency: 'INR',
			subtotalINR: 10500,
			subtotalPaid: 10500,
			totalINR: 10500,
			totalPaid: 10500,
			channel: 'admin',
			coupons: [],
			statusTimeline: [{ status: 'shipped', at }],
			history: [],
			userId: null,
			revision: 3,
			attention: ['paymentReview'],
			lines: ['a', 'b'].map((lineId) => ({
				lineId,
				productId: `${scope}p_${lineId}`,
				variationId: null,
				title: { en: 'Red Katan' },
				sku: `V-${lineId}`,
				quantity: 1,
				unitPriceINR: 5250,
				unitPricePaid: 5250,
				lineTotalINR: 5250,
				lineTotalPaid: 5250,
				couponINR: 0,
				categoryIds: [],
				role: 'product',
			})),
			createdAt: new Date(at),
			updatedAt: new Date(at),
		});

	const stored = async (id: string) => (await shipments.findByIds([`${scope}${id}`]))[0] as Shipment;
	const ended = (row: Shipment, to: 'returned' | 'lost', index = 0) =>
		parcelEndedAs(row, to, { day: '2026-12-24', at: `2026-12-24T06:00:0${index}.000Z`, note: `press ${index}` });

	beforeAll(async () => {
		// Only the indexes of the collections written here: a fresh test database would else build every model's.
		await connectMongo({ autoIndex: false });
		for (const model of [ShipmentModel, OrderModel, CreditNoteModel]) await model.createIndexes();
	});
	afterAll(async () => {
		const mine = { _id: { $regex: `^${scope}` } };
		await ShipmentModel.deleteMany(mine);
		await OrderModel.deleteMany(mine);
		await CreditNoteModel.deleteMany({ _id: { $regex: scope } });
		await disconnectMongo();
	});

	it('the guarded save lands only while the parcel is where it was read', async () => {
		await shipments.save(parcel('p1', 'o1', ['a'], 'shipped'));
		const read = await stored('p1');
		// Two at once: one ends the parcel, the other is told it moved and writes nothing.
		const { winner } = await expectOneWinner(2, (index: number) =>
			shipments.saveIfStatus(ended(read, index === 0 ? 'returned' : 'lost', index), 'shipped'),
		);
		const after = await stored('p1');
		expect(after.status).toBe(winner.index === 0 ? 'returned' : 'lost');
		expect(after.events.filter((event) => event.status === after.status)).toHaveLength(1);
		expect(after.endedOn).toBe('2026-12-24');
		// A delivered parcel is never ended as if it were on its way, and an ended one not twice.
		await shipments.save(parcel('p2', 'o1', ['b'], 'delivered'));
		expect(await shipments.saveIfStatus(ended(await stored('p2'), 'returned'), 'shipped')).toBe(false);
		expect(await shipments.saveIfStatus(ended(await stored('p2'), 'returned'), 'out_for_delivery')).toBe(false);
		expect((await stored('p2')).status).toBe('delivered');
		expect(await shipments.saveIfStatus(ended(after, 'lost', 5), 'shipped')).toBe(false);
		// Rows saved before parcels had a status: Shipped without a delivery day, Delivered with one.
		await insertRaw(ShipmentModel, {
			...parcel('old1', 'o1', ['a'], null),
			_id: `${scope}old1`,
			trackingKey: 'old1',
			status: undefined,
		});
		await insertRaw(ShipmentModel, {
			...parcel('old2', 'o1', ['b'], null),
			_id: `${scope}old2`,
			trackingKey: 'old2',
			status: undefined,
			deliveredOn: '2026-11-20',
		});
		expect(await shipments.saveIfStatus(ended(await stored('old2'), 'returned'), 'shipped')).toBe(false);
		expect(await shipments.saveIfStatus(ended(await stored('old1'), 'returned'), 'delivered')).toBe(false);
		expect(await shipments.saveIfStatus(ended(await stored('old1'), 'returned'), 'shipped')).toBe(true);
		expect((await stored('old1')).status).toBe('returned');
		expect((await stored('old2')).status).toBeNull();
	});

	it('two "came back" steps at once end the parcel once and make one draft', async () => {
		await shipments.save(parcel('p3', 'o2', ['a'], 'out_for_delivery'));
		const noteId = `cn_parcel_${scope}p3_${scope}inv_0`;
		/** The step's own transaction, as `ReturnsService.parcelNote` runs it: end the parcel, then draft under its id. */
		const step = (index: number) =>
			transactions.withTransaction(async (context) => {
				const read = (await shipments.listByOrder(`${scope}o2`)).find(
					(row) => row.id === `${scope}p3`,
				) as Shipment;
				if (read.status === 'returned') return (await notes.get(noteId, context)) ? 0 : -1;
				if (!(await shipments.saveIfStatus(ended(read, 'returned', index), 'out_for_delivery', context)))
					return -1;
				await notes.insert(note(noteId, 'o2', 'p3', 'undelivered'), context);
				return index + 1;
			});
		const results = await raceAtOnce(3, step);
		// Nobody fails: the losers are run again by the database, find the parcel ended and its draft made.
		expect(results.map((result) => result.ok)).toEqual([true, true, true]);
		expect(results.filter((result) => result.ok && result.value > 0)).toHaveLength(1);
		expect(results.filter((result) => result.ok && result.value === 0)).toHaveLength(2);
		const after = await stored('p3');
		expect([after.status, after.endedOn]).toEqual(['returned', '2026-12-24']);
		expect(after.events.filter((event) => event.status === 'returned')).toHaveLength(1);
		expect(await CreditNoteModel.countDocuments({ _id: noteId })).toBe(1);
		// A draft under the same id outside the step meets the first and is refused by name.
		await expect(notes.insert(note(noteId, 'o2', 'p3', 'undelivered'))).rejects.toThrow('duplicate_credit_note');
	});

	it('release step 0082 marks parcels from their credit notes and works the orders out, once', async () => {
		// o3: its only parcel came back (a draft note). o4: one delivered, one lost. o5: delivered WITH a came-back note.
		await seedOrder('o3');
		await shipments.save(parcel('p4', 'o3', ['a', 'b'], 'shipped'));
		await notes.insert(note(`${scope}cn3`, 'o3', 'p4', 'undelivered'));
		await seedOrder('o4');
		await shipments.save(parcel('p5', 'o4', ['a'], 'delivered'));
		await shipments.save(parcel('p6', 'o4', ['b'], 'out_for_delivery'));
		await notes.insert(note(`${scope}cn4`, 'o4', 'p6', 'lost_in_transit'));
		await seedOrder('o5');
		await shipments.save(parcel('p7', 'o5', ['a', 'b'], 'delivered'));
		await notes.insert(note(`${scope}cn5`, 'o5', 'p7', 'undelivered'));
		// o6: a cancelled note changes nothing.
		await seedOrder('o6');
		await shipments.save(parcel('p8', 'o6', ['a', 'b'], 'shipped'));
		await notes.insert({ ...note(`${scope}cn6`, 'o6', 'p8', 'undelivered'), status: 'cancelled' });

		// o7: a note undone by a debit note changes nothing either.
		await seedOrder('o7');
		await shipments.save(parcel('p9', 'o7', ['a', 'b'], 'shipped'));
		await notes.insert({
			...note(`${scope}cn7`, 'o7', 'p9', 'lost_in_transit'),
			status: 'issued',
			debitNoteId: `${scope}dn7`,
		});

		const said = await markParcelsThatCameBackOrWereLost(new Date('2026-12-24T08:00:00.000Z'));
		expect(said).toContain(`${scope}o5/p7 (marked delivered, with a "came back" credit note in draft)`);
		const o3 = await orders.findById(`${scope}o3`);
		const o4 = await orders.findById(`${scope}o4`);
		expect([(await stored('p4')).status, (await stored('p4')).endedOn, o3?.status]).toEqual([
			'returned',
			'2026-12-22',
			'not_delivered',
		]);
		expect([(await stored('p6')).status, o4?.status]).toEqual(['lost', 'delivered']);
		expect([o3?.revision, o3?.closedAt, o3?.parcelState]).toEqual([
			4,
			'2026-12-24T08:00:00.000Z',
			{ waiting: 0, delivered: 0 },
		]);
		expect(o3?.statusTimeline.at(-1)).toEqual({ status: 'not_delivered', at: '2026-12-24T08:00:00.000Z' });
		expect(o3?.history.at(-1)).toMatchObject({ kind: 'status', from: 'shipped', to: 'not_delivered', by: null });
		expect(o4?.parcelState).toEqual({ waiting: 0, delivered: 1 });
		// The reasons the order waits on staff are kept as they were.
		const raw = await OrderModel.findById(`${scope}o3`).lean<{ attention?: string[] }>().exec();
		expect(raw?.attention).toEqual(['paymentReview']);
		// Nothing guessed, nothing touched.
		expect([(await stored('p7')).status, (await orders.findById(`${scope}o5`))?.status]).toEqual([
			'delivered',
			'shipped',
		]);
		expect([(await stored('p8')).status, (await orders.findById(`${scope}o6`))?.status]).toEqual([
			'shipped',
			'shipped',
		]);

		expect([(await stored('p9')).status, (await orders.findById(`${scope}o7`))?.status]).toEqual([
			'shipped',
			'shipped',
		]);

		// A second run, and two at once, change nothing more.
		await raceAtOnce(2, () => markParcelsThatCameBackOrWereLost(new Date('2026-12-25T08:00:00.000Z')));
		const again = await orders.findById(`${scope}o3`);
		expect([again?.revision, again?.closedAt, again?.history.length]).toEqual([
			4,
			o3?.closedAt,
			o3?.history.length,
		]);
		expect((await stored('p4')).events.filter((event) => event.status === 'returned')).toHaveLength(1);
		expect((await orders.findById(`${scope}o4`))?.revision).toBe(o4?.revision);
	});
});
