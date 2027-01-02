import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CartModel,
	CustomerModel,
	EDocumentModel,
	getMongoose,
	InsightOrderChangeModel,
	LocationModel,
	MongoAdminOrderRepository,
	MongoCartRepository,
	MongoCustomerRepository,
	MongoEDocRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	MongoTransferRepository,
	OrderModel,
	PaymentModel,
	StockTransferModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminOrderCreate,
	EInvoiceWrite,
	EWayBillCancelWrite,
	EWayBillPartBWrite,
	EWayBillWrite,
	LocationWrite,
	Order,
	OrderPayment,
	PaymentAttempt,
	ShipsFromWrite,
	TransferEWayBillWrite,
} from '@saha-textile/contracts';
import type { PaymentReport } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { OrderStock } from '../src/admin-orders/order-stock';
import { EWayBillActionsService } from '../src/edocs/ewb-actions.service';
import { LocationsService } from '../src/locations/locations.service';
import { OrderShipsFromService } from '../src/routing/order-ships-from.service';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';
import { TransfersService } from '../src/transfers/transfers.service';
import { bootOn, canRun, gstin, OWNER_ID, owner, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { nothingOfItStays, oneWithItsLine } from './accuracy/line-with-step';
import { addPlace, sendStock } from './accuracy/moving';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * What one press or one answer changes on an order, changed whole or not at all, on the whole API and the replica set. A
 * server that stops between two saves leaves everything as it was: no e-way bill number without its record, no order sent
 * from another place without its transfer request, no paid order whose bag still holds what was bought.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_whole_orders_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/whole-orders-replica-set.test.ts
 */
const DATABASE = 'saha_textile_whole_orders_test';
const { tant, banarasi } = CATALOGUE;
const NOW = new Date('2026-08-20T06:00:00.000Z');
const TOMORROW = '2026-08-21T18:29:59.000Z';
const DUE = tant.priceINR;
const home = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	stateCode: '19',
	country: 'IN',
};
const clerk = { id: OWNER_ID, name: 'Owner' };

describe.skipIf(!canRun())('what one press changes on an order is one step', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let store = '';
	let shop = '';
	let made = 0;
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const attempts = new MongoPaymentAttemptRepository();
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);

	beforeAll(async () => {
		// The browser tests' small country files, which hold the State used here: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		// Orders and transfers listen for a changed e-way bill from the server's start on.
		at(AdminOrdersService).onModuleInit();
		at(TransfersService).onModuleInit();
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW);
		({ storeId: store } = await oneStore(app, '2026-04-01'));
		// The store sends what is ordered online, so its pieces can be ordered.
		await LocationModel.updateOne({ _id: store }, { $set: { shipsOnline: true } });
		shop = await addPlace(app, 'Gariahat shop', 'GRH');
		await addCatalogue();
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'priya@example.test',
			displayName: 'Priya Sharma',
			status: 'active',
		} as never);
		await bought('WO-1', store, tant.variantId, 40);
	}, 240_000);
	/** The portal or the gateway a service asks, for one test. */
	const answeredBy = (asking: object, port: string, answers: unknown) => {
		const [service, real] = [asking as Record<string, unknown>, (asking as Record<string, unknown>)[port]];
		service[port] = answers;
		putBack.push(() => void (service[port] = real));
	};
	const putBack: (() => void)[] = [];
	afterEach(() => {
		vi.restoreAllMocks();
		for (const back of putBack.splice(0).reverse()) back();
	});
	afterAll(async () => {
		vi.useRealTimers();
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	let supplierId = '';
	async function bought(number: string, locationId: string, variantId: string, quantity: number) {
		supplierId ||= (
			await supplierOf(app, 'Phulia Weavers', {
				kind: 'regular',
				gstin: gstin('19', 'AAACP1234A'),
				pan: 'AAACP1234A',
			})
		).id;
		await buy(app, {
			supplierId,
			locationId,
			number,
			date: '2026-08-10',
			lines: [{ variantId, quantity, unitPriceINR: 1_000 }],
		});
	}

	/** An order of one tant saree for Priya, placed and unpaid unless said. */
	async function order(
		over: Record<string, unknown> = {},
		item: (typeof CATALOGUE)[keyof typeof CATALOGUE] = tant,
		quantity = 1,
	): Promise<Order> {
		made += 1;
		const totalINR = item.priceINR * quantity;
		return orders.create(
			Order.parse({
				id: `wo_${made}`,
				orderNumber: `ST-WO-${made}`,
				userId: 'cus_1',
				currency: 'INR',
				lines: [
					{
						lineId: `wo_${made}_1`,
						productId: item.productId,
						variationId: item.variantId,
						title: { en: 'Saree' },
						sku: item.sku,
						quantity,
						unitPriceINR: item.priceINR,
						unitPricePaid: item.priceINR,
						lineTotalINR: totalINR,
						lineTotalPaid: totalINR,
						tax: { hsn: item.hsn },
					},
				],
				subtotalINR: totalINR,
				subtotalPaid: totalINR,
				totalINR,
				totalPaid: totalINR,
				status: 'placed',
				paymentStatus: 'unpaid',
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
				addresses: { billing: home, delivery: home },
				createdAt: NOW.toISOString(),
				...over,
			}),
			null,
		);
	}
	const stored = async (id: string) => (await orders.findById(id)) as Order;
	/** The e-documents of an order or transfer: each number with whether it still counts. */
	const papers = async (documentId: string) =>
		(await EDocumentModel.find({ documentId }).sort({ _id: 1 }).lean<Record<string, unknown>[]>())
			.map((one) => `${String(one['ewbNumber'] ?? one['ackNo'])} ${String(one['status'])}`)
			.sort();

	describe('an e-invoice or e-way bill and its record', () => {
		const bill = async (id: string, number: string) =>
			at(AdminOrdersService).setEWayBill(
				id,
				EWayBillWrite.parse({
					number,
					generatedOn: NOW.toISOString(),
					validUntil: TOMORROW,
					vehicleOrDocumentNo: 'WB02AK1111',
					revision: (await stored(id)).revision,
				}),
				clerk,
				NOW,
			);
		const active = async (documentId: string) =>
			(await new MongoEDocRepository().findActive('eWayBill', documentId))?.id as string;

		it('typed by hand, and typed again: the number, its record and the end of the old one', async () => {
			const { id } = await order();
			await nothingOfItStays([MongoEDocRepository.prototype, 'insert'], () => bill(id, '191234567801'));
			await nothingOfItStays([MongoEDocRepository.prototype, 'logCall'], () => bill(id, '191234567801'));
			await bill(id, '191234567801');
			expect(await papers(id)).toEqual(['191234567801 active']);
			await nothingOfItStays([MongoEDocRepository.prototype, 'insert'], () => bill(id, '191234567802'));
			await bill(id, '191234567802');
			expect(await papers(id)).toEqual(['191234567801 cancelled', '191234567802 active']);
			expect((await stored(id)).eWayBill?.number).toBe('191234567802');

			const invoiced = async () =>
				at(AdminOrdersService).setEInvoice(
					id,
					EInvoiceWrite.parse({
						irn: 'a'.repeat(64),
						ackNo: '112',
						ackDate: NOW.toISOString(),
						revision: (await stored(id)).revision,
					}),
					clerk,
					NOW,
				);
			await nothingOfItStays([MongoEDocRepository.prototype, 'insert'], invoiced);
			await invoiced();
			expect(await papers(id)).toContain('112 active');
			expect((await stored(id)).eInvoice?.ackNo).toBe('112');
		});

		it('raised at the portal', async () => {
			const { id } = await order();
			const raise = () => at(AdminOrdersService).raise(id, 'eWayBill', clerk, NOW);
			answeredBy(at(AdminOrdersService), 'eWayBill', {
				connected: true,
				raise: async () => ({
					kind: 'raised',
					record: { number: '191234567803', generatedOn: NOW.toISOString(), validUntil: TOMORROW },
					invoice: null,
				}),
			});
			await nothingOfItStays([MongoEDocRepository.prototype, 'insert'], raise);
			expect(await raise()).toMatchObject({ outcome: 'raised' });
			expect((await stored(id)).eWayBill?.number).toBe('191234567803');
			expect(await papers(id)).toEqual(['191234567803 active']);
		});

		it('changed or cancelled later: the record and the order together, also when the order is saved meanwhile', async () => {
			const { id } = await order();
			await bill(id, '191234567804');
			const vehicle = (vehicleNo: string) => async () =>
				at(EWayBillActionsService).partB(
					await active(id),
					EWayBillPartBWrite.parse({
						mode: 'road',
						vehicleNo,
						fromPlace: 'Kharagpur',
						fromStateCode: '19',
						reason: 'breakdown',
						byHand: true,
					}),
					owner,
					NOW,
				);
			await nothingOfItStays([MongoAdminOrderRepository.prototype, 'update'], vehicle('WB02AK2222'));
			for (let round = 0; round < 10; round += 1) {
				const vehicleNo = `WB02AK30${10 + round}`;
				const both = await raceAtOnce(2, async (index) => {
					if (index) await OrderModel.updateOne({ _id: id }, { $inc: { revision: 1 } });
					else await vehicle(vehicleNo)();
				});
				expect(both.filter((one) => !one.ok)).toEqual([]);
				expect((await stored(id)).eWayBill?.vehicleOrDocumentNo).toBe(vehicleNo);
			}

			const cancel = async () =>
				at(EWayBillActionsService).cancel(
					await active(id),
					EWayBillCancelWrite.parse({ reason: 'dataEntryMistake', byHand: true }),
					owner,
					NOW,
				);
			await nothingOfItStays([MongoAdminOrderRepository.prototype, 'update'], cancel);
			expect(await papers(id)).toEqual(['191234567804 active']);
			await cancel();
			expect(await papers(id)).toEqual(['191234567804 cancelled']);
			expect((await stored(id)).eWayBill).toBeNull();
		});

		it('of a stock transfer: at dispatch, cancelled, and entered again on the way', async () => {
			const lines = [{ variantId: tant.variantId, quantity: 2 }];
			// `sendStock` asks for the transfer and then dispatches it: only the asking stays when the dispatch stops.
			const stop = vi.spyOn(MongoEDocRepository.prototype, 'insert').mockRejectedValueOnce(new Error('stopped'));
			await expect(sendStock(app, { from: store, to: shop, lines, at: NOW, ewayBill: true })).rejects.toThrow(
				'stopped',
			);
			stop.mockRestore();
			expect((await StockTransferModel.find().lean<{ status: string }[]>()).map((one) => one.status)).toEqual([
				'packing',
			]);
			const gone = await sendStock(app, { from: store, to: shop, lines, at: NOW, ewayBill: true });
			expect(await papers(gone.id)).toEqual(['191234567890 active']);

			const cancel = async () =>
				at(EWayBillActionsService).cancel(
					await active(gone.id),
					EWayBillCancelWrite.parse({ reason: 'dataEntryMistake', byHand: true }),
					owner,
					NOW,
				);
			await nothingOfItStays([MongoTransferRepository.prototype, 'save'], cancel);
			await cancel();
			const without = await new MongoTransferRepository().get(gone.id);
			expect(without?.ewayBillNumber).toBeNull();

			const enter = () =>
				at(TransfersService).enterEWayBill(
					gone.id,
					TransferEWayBillWrite.parse({
						ewayBillNumber: '191234567891',
						ewayBillMadeAt: NOW.toISOString(),
						ewayBillValidUntil: TOMORROW,
						version: without?.version,
					}),
					owner,
					NOW,
				);
			await nothingOfItStays([MongoEDocRepository.prototype, 'insert'], enter);
			await enter();
			expect(await papers(gone.id)).toEqual(['191234567890 cancelled', '191234567891 active']);
		});
	});

	it('an order staff make saves the address typed for it once, with who added it, in the same step', async () => {
		const typed = {
			fullName: 'Priya Sharma',
			line1: '22 Lake Road',
			city: 'Kolkata',
			subdivisionCode: 'WB',
			postalCode: '700029',
			countryCode: 'IN',
			mobile: { countryCallingCode: '91', number: '9830012345' },
		};
		const asked = AdminOrderCreate.parse({
			cart: {
				buyer: { kind: 'person', customerId: 'cus_1' },
				currency: 'INR',
				lines: [{ productId: tant.productId, variationId: tant.variantId, quantity: 1 }],
			},
			delivery: { kind: 'new', address: typed, saveAs: 'Lake Road' },
			billing: null,
			couponCodes: [],
			payment: { method: 'keepOpen' },
			idempotencyKey: 'staff-order-0123456789abcdef',
		});
		const create = () =>
			at(AdminOrderCreateService).create(
				asked,
				clerk,
				{ belowCost: true, creditOverride: true, keepOpen: true },
				NOW,
			);
		const book = async () => (await new MongoCustomerRepository().findById('cus_1'))?.addresses ?? [];
		await nothingOfItStays([MongoCustomerRepository.prototype, 'addAddress'], create);

		const { done, line } = await oneWithItsLine('customer.address.add', create);

		expect(await book()).toMatchObject([{ label: 'Lake Road', line1: '22 Lake Road', isDefault: false }]);
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: 'cus_1' });
		expect(await book()).toHaveLength(1);
		// The same press again finds the order made, and the customer has the address once.
		expect((await create()).id).toBe(done.id);
		expect(await book()).toHaveLength(1);
		// Typed and ticked again for another order: it is in the book already.
		const other = await at(AdminOrderCreateService).create(
			{ ...asked, idempotencyKey: 'staff-order-second-0123456789abcdef' },
			clerk,
			{ belowCost: true, creditOverride: true, keepOpen: true },
			NOW,
		);
		expect(other.id).not.toBe(done.id);
		expect(await book()).toHaveLength(1);
	});

	it('an order sent from another place asks for the pieces missing there in the same step', async () => {
		const online = async (name: string, shortCode: string) =>
			(
				await at(LocationsService).create(
					LocationWrite.parse({
						name,
						shortCode,
						warehouse: true,
						store: true,
						shipsOnline: true,
						address: '4 Station Road',
						pin: '700019',
						city: 'Kolkata',
						stateCode: '19',
						gstRegistrationId: 'gst_one',
					}),
					OWNER_ID,
				)
			).id;
		const [near, far] = [await online('Salt Lake warehouse', 'SLK'), await online('Barasat warehouse', 'BST')];
		await bought('WO-2', near, banarasi.variantId, 2);
		await bought('WO-3', far, banarasi.variantId, 1);
		const { id, revision } = await order({}, banarasi, 3);
		// No PIN directory here: the pieces come from the one other place.
		answeredBy(at(OrderStock), 'geo', { pin: async () => null });
		const assign = () =>
			at(OrderShipsFromService).assign(
				id,
				ShipsFromWrite.parse({ locationId: near, afterTransfer: true, revision }),
				owner,
			);
		await nothingOfItStays([MongoTransferRepository.prototype, 'insert'], assign);
		expect((await assign()).shipsFromLocationId).toBe(near);
		expect(await StockTransferModel.find({ forOrderId: id }).lean()).toMatchObject([
			{ status: 'requested', fromLocationId: far, toLocationId: near, lines: [{ quantity: 1 }] },
		]);
	});

	describe('a payment on the shop', () => {
		/** What CCAvenue answers when it is asked about an attempt. */
		let answer: Partial<PaymentReport> = {};
		const ask = (attempt: PaymentAttempt) => {
			answeredBy(at(ShopPaymentsService), 'gateways', {
				inr: {
					gateway: 'ccavenue',
					fetchPaymentStatus: async () => ({
						gateway: 'ccavenue',
						attemptId: attempt.id,
						gatewayReference: `3130${attempt.id}`,
						state: 'captured',
						amountMinor: attempt.amountMinor,
						currency: 'INR',
						failureReason: null,
						auditRecord: {},
						...answer,
					}),
				},
				paypal: null,
			});
			return at(ShopPaymentsService).settle(attempt, undefined, NOW);
		};
		afterEach(() => {
			answer = {};
		});

		/** An order at the shop's payment step, its piece in the bag beside another one. */
		async function checkout(over: Record<string, unknown> = {}) {
			const waiting = await order({
				status: 'awaiting_payment',
				holdUntil: '2026-08-20T06:15:00.000Z',
				...over,
			});
			await CartModel.deleteMany({ userId: 'cus_1' });
			await new MongoCartRepository().save({
				id: `cart_${waiting.id}`,
				userId: 'cus_1',
				guestToken: null,
				currency: 'INR',
				lines: [waiting.lines[0]?.lineId as string, 'kept'].map((id) => ({
					id,
					productId: tant.productId,
					variationId: tant.variantId,
					quantity: 1,
					addons: [],
					bundle: null,
					free: [],
				})),
			});
			return waiting;
		}
		const bag = async () => (await new MongoCartRepository().findByUserId('cus_1'))?.lines.map((line) => line.id);
		let count = 0;
		const attemptOn = (orderId: string) => {
			count += 1;
			return attempts.save(
				PaymentAttempt.parse({
					id: `STWO${count}-1`,
					orderId,
					gateway: 'ccavenue',
					currency: 'INR',
					amountMinor: DUE * 100,
					amountINR: DUE,
					state: 'pending',
					createdAt: NOW.toISOString(),
					updatedAt: NOW.toISOString(),
				}),
			);
		};
		const paidWith = (orderId: string, over: Record<string, unknown>) =>
			payments.save(
				OrderPayment.parse({
					id: `pay_${orderId}`,
					orderId,
					method: 'wallet',
					state: 'received',
					amountINR: DUE,
					currency: 'INR',
					amount: DUE,
					reference: 'wallet',
					receivedOn: '2026-08-20',
					recordedBy: null,
					recordedAt: NOW.toISOString(),
					...over,
				}),
			);
		const saved = (orderId: string) => PaymentModel.countDocuments({ orderId });

		it('places the order and takes its pieces out of the bag', async () => {
			const { id } = await checkout();
			const attempt = await attemptOn(id);
			// The payment not saved is told to staff on the order itself, which is the one thing that stays.
			const flag = [OrderModel, InsightOrderChangeModel];
			for (const stop of [
				() =>
					nothingOfItStays(
						[MongoAdminOrderRepository.prototype, 'markPlacedEffects'],
						() => ask(attempt),
						flag,
					),
				() => nothingOfItStays([MongoCartRepository.prototype, 'save'], () => ask(attempt), flag),
			]) {
				await stop();
				expect(await stored(id)).toMatchObject({
					status: 'awaiting_payment',
					paymentReview: { attemptId: attempt.id, reason: 'paymentNotRecorded' },
				});
			}
			expect(await bag()).toHaveLength(2);

			const told = vi.spyOn(at(AdminOrdersService), 'tell');
			expect((await ask(attempt)).state).toBe('captured');
			expect(await stored(id)).toMatchObject({ status: 'placed', paymentStatus: 'paid', paymentReview: null });
			expect(await bag()).toEqual(['kept']);
			expect(await saved(id)).toBe(1);
			expect(told).toHaveBeenCalledTimes(1);
			// Asked again, the payment is known: nothing more is saved and nobody is told twice.
			await ask(attempt);
			expect(told).toHaveBeenCalledTimes(1);
			expect(await saved(id)).toBe(1);
		});

		it('places an order its wallet covers and takes its pieces out of the bag', async () => {
			const waiting = await checkout();
			// Its piece is kept for it, as Pay left it.
			await OrderModel.updateOne({ _id: waiting.id }, { $set: { 'lines.0.held': true } });
			await paidWith(waiting.id, {});
			const place = () => at(ShopPaymentsService).placeWhenNothingDue(waiting, NOW);
			await nothingOfItStays([MongoAdminOrderRepository.prototype, 'markPlacedEffects'], place);
			await nothingOfItStays([MongoCartRepository.prototype, 'save'], place);
			const told = vi.spyOn(at(AdminOrdersService), 'tell');
			expect((await place()).status).toBe('placed');
			expect(await bag()).toEqual(['kept']);
			expect((await place()).status).toBe('placed');
			expect(told).toHaveBeenCalledTimes(1);
		});

		it('is marked as paid twice where it is recorded, or not recorded', async () => {
			const { id } = await order({ status: 'placed', paymentStatus: 'paid' });
			await paidWith(id, {});
			const attempt = await attemptOn(id);
			const { update } = MongoAdminOrderRepository.prototype;
			const stop = vi.spyOn(MongoAdminOrderRepository.prototype, 'update').mockImplementation(async function (
				this: MongoAdminOrderRepository,
				next,
				...rest
			) {
				if (next.paymentReview?.reason === 'paidTwice') throw new Error('the server stopped');
				return update.call(this, next, ...rest);
			});
			await expect(ask(attempt)).rejects.toThrow('the server stopped');
			stop.mockRestore();
			expect(await saved(id)).toBe(1);
			expect((await attempts.findById(attempt.id))?.state).toBe('pending');

			await ask(attempt);
			expect(await saved(id)).toBe(2);
			expect((await stored(id)).paymentReview).toMatchObject({ attemptId: attempt.id, reason: 'paidTwice' });
		});

		it('is answered and its order marked together, when its reference is on another order or it is held', async () => {
			const other = await order({ status: 'placed', paymentStatus: 'paid' });
			const { id } = await order({ status: 'awaiting_payment', holdUntil: '2026-08-20T06:15:00.000Z' });
			const attempt = await attemptOn(id);
			const reference = `3130${attempt.id}`;
			await paidWith(other.id, {
				method: 'gateway',
				reference,
				gateway: { id: 'ccavenue', attemptId: 'STOTHER-1', reference, requestId: null },
			});
			await nothingOfItStays([MongoAdminOrderRepository.prototype, 'update'], () => ask(attempt));
			expect((await ask(attempt)).state).toBe('captured');
			expect(await stored(id)).toMatchObject({
				status: 'awaiting_payment',
				paymentReview: { attemptId: attempt.id, reason: 'referenceOnAnotherOrder' },
			});

			const held = await attemptOn((await order({ status: 'awaiting_payment' })).id);
			answer = { state: 'review' };
			await nothingOfItStays([MongoAdminOrderRepository.prototype, 'update'], () => ask(held));
			expect((await ask(held)).reviewReason).toBe('gateway-flagged');
			expect((await stored(held.orderId)).paymentReview).toMatchObject({ reason: 'gateway-flagged' });
		});
	});
});
