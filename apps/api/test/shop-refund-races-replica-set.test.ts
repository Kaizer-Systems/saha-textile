import {
	MongoAdminOrderRepository,
	MongoCreditNoteRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	MongoPaymentDisputeRepository,
	MongoRefundVoucherRepository,
	MongoTransactionManager,
	OrderModel,
	PaymentAttemptModel,
	PaymentDisputeModel,
	PaymentModel,
	RefundVoucherModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import {
	Order,
	type OrderPayment,
	OrderSettings,
	PaymentAttempt,
	PaymentDispute,
	type RefundVoucher,
} from '@saha-textile/contracts';
import {
	NOT_CONNECTED_EINVOICE,
	NOT_CONNECTED_EWAYBILL,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { PaymentDisputesService } from '../src/disputes/payment-disputes.service';
import { RefundReask } from '../src/disputes/refund-reask';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';

/**
 * The shop's own refund, the timed re-ask and a lost dispute, raced on the real replica set (audit verdict, 23 Dec 2026:
 * RR-02 and RR-03 on the shop's path, L-09, and the lost dispute's cap). Each "copy" is its own set of services over the
 * same test database, started together outside any session. Orders, payments, attempts, refund vouchers and disputes are
 * the real Mongo repositories with their real indexes and transactions; the gateway and the books are counted stand-ins,
 * so a second refund would show.
 *
 * - A payment that came after its pieces sold, answered twice at once (the return and the server notice): one cancel,
 *   one voucher under the refund's own key, the gateway asked for one refund, the payment's cap taken once.
 * - The same payment with every piece still free, while someone saves the order: saved again and placed, not refunded.
 * - Pay pressed at once on four API copies: the gateway is asked for one payment, and every press gets it.
 * - A gateway that answers "duplicate" while its own refund list holds no such refund: never read as refunded; the
 *   voucher waits and the payment still reads received.
 * - The timed re-ask run by two copies at once: the waiting voucher is answered once, never a second voucher.
 * - A lost dispute closed twice at once: one close, the payment's cap taken once, the order's money worked out again.
 * - A refund that claims part of the payment after the lost dispute's figures were read: the close is refused whole.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/shop-refund-races-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_shop_refund_races';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-23T05:00:00.000Z');
const minutesLater = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const ATTEMPT_ID = 'ST2612000064-1';
const REFUND_REFERENCE = 'RST26120000641';
const address = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
};
const makeOrder = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000064',
		userId: 'cus_1',
		currency: 'INR',
		lines: [
			{
				lineId: 'a',
				productId: 'p_a',
				title: { en: 'Maroon Temple Border Semi Crepe Saree' },
				sku: 'ST-a',
				quantity: 3,
				unitPriceINR: 1_850,
				unitPricePaid: 1_850,
				lineTotalINR: 5_550,
				lineTotalPaid: 5_550,
				held: false,
			},
		],
		subtotalINR: 5_550,
		subtotalPaid: 5_550,
		totalINR: 5_550,
		totalPaid: 5_550,
		status: 'awaiting_payment',
		channel: 'shop',
		// The 15-minute hold ran out before the money came.
		holdUntil: '2026-12-23T04:00:00.000Z',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
		addresses: { billing: address, delivery: address },
		shipsFromLocationId: 'loc_bar',
		balance: {
			goodsINR: 5_550,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 5_550,
			paidINR: 0,
			dueINR: 5_550,
			paidAheadINR: 0,
		},
		createdAt: '2026-12-23T03:45:00.000Z',
		...over,
	});
const makeAttempt = () =>
	PaymentAttempt.parse({
		id: ATTEMPT_ID,
		orderId: 'ord_1',
		gateway: 'ccavenue',
		currency: 'INR',
		amountMinor: 555_000,
		amountINR: 5_550,
		state: 'pending',
		createdAt: '2026-12-23T03:45:00.000Z',
		updatedAt: '2026-12-23T03:45:00.000Z',
	});
const paypalPayment = (): OrderPayment =>
	({
		id: 'pay_pp',
		orderId: 'ord_1',
		method: 'gateway',
		state: 'received',
		amountINR: 5_550,
		currency: 'USD',
		amount: 60,
		reference: '3C679366HH908993F',
		gateway: { id: 'paypal', attemptId: 'att_pp', reference: '3C679366HH908993F', requestId: null },
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: '2026-12-20',
		receiptNumber: 'RC/26-27/000031',
		note: null,
		proofMediaId: null,
		recordedBy: null,
		recordedAt: '2026-12-20T05:00:00.000Z',
	}) as OrderPayment;
const openDispute = () =>
	PaymentDispute.parse({
		id: 'pdp_1',
		orderId: 'ord_1',
		orderNumber: 'ST-2612-000064',
		paymentId: 'pay_pp',
		gateway: 'paypal',
		caseId: 'PP-D-27803',
		kind: 'dispute',
		source: 'staff',
		status: 'open',
		openedOn: '2026-12-21',
		currency: 'USD',
		amount: 60,
		heldINR: 5_550,
		locationId: 'loc_bar',
		createdAt: '2026-12-21T05:00:00.000Z',
		updatedAt: '2026-12-21T05:00:00.000Z',
	});
const lost = (version: number) =>
	({ outcome: 'lost', version, on: '2026-12-23', creditNoteId: null, note: '' }) as const;

describe.skipIf(!hasMongoEnv())('the shop’s refund, the re-ask and a lost dispute, raced on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const attempts = new MongoPaymentAttemptRepository();
	const vouchers = new MongoRefundVoucherRepository();
	const notes = new MongoCreditNoteRepository();
	const disputes = new MongoPaymentDisputeRepository();
	const models = [
		OrderModel,
		PaymentModel,
		PaymentAttemptModel,
		RefundVoucherModel,
		PaymentDisputeModel,
	] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;

	/** What the stand-ins saw, shared by every copy of one test. */
	let gateway: {
		/** Refunds the gateway really made, by our reference (its own refund list). */
		refunds: Map<string, number>;
		asked: number;
		outcome: 'accepted' | 'silent' | 'duplicate_unlisted';
	};
	/** Payments PayPal was asked to start, by our attempt id. */
	let started: string[];
	/** The pieces that sold while the payment was on its way, and what happens as the others are kept again. */
	let shelf: { sold: string[]; onKeep: () => Promise<void> };
	let books: Map<string, unknown>;
	let numbers: number;
	let told: string[];
	/** Written down to be told, in the steps that were saved or begun. */
	let waiting: string[];

	/** One API copy on the shared database; `tx` lets a test stand between a read and its transaction. */
	function copy(tx: TransactionManagerPort = new MongoTransactionManager()) {
		const adminArgs: unknown[] = [
			orders,
			payments,
			{ listByOrder: async () => [] },
			{ listByOrder: async () => [], courierNames: async () => [], save: async (s: unknown) => s },
			{ get: async () => OrderSettings.parse({}) },
			{ findById: async () => null },
			{ balance: async () => 0, append: async () => undefined, list: async () => ({ rows: [] }) },
			NOT_CONNECTED_EINVOICE,
			NOT_CONNECTED_EWAYBILL,
			{ childNumber: async () => 'x', issue: async () => 'y' },
			{ check: async (input: object) => input },
			new MongoTransactionManager(),
			{ release: async () => undefined, sell: async () => new Map() },
			...Array<null>(10).fill(null),
			{ listForOrder: async () => [] },
			null,
			null,
			null,
			// The order money rule reads the order's disputes: a lost one counts.
			disputes,
			null,
			null,
			vouchers,
			null,
			null,
			null,
			notes,
		];
		const admin = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(
			...adminArgs,
		);
		const port = {
			gateway: 'ccavenue',
			fetchPaymentStatus: async (query: { attemptId: string }) => ({
				gateway: 'ccavenue',
				attemptId: query.attemptId,
				gatewayReference: '313012345678',
				state: 'captured',
				amountMinor: 555_000,
				currency: 'INR',
				failureReason: null,
				auditRecord: {},
			}),
			refundPayment: async (input: { refundReference: string; amountMinor: number }) => {
				gateway.asked += 1;
				// A real gateway takes a moment, which is when a second copy would slip in.
				await new Promise((resolve) => setTimeout(resolve, 15));
				if (gateway.outcome === 'silent') throw new Error('no answer');
				// "Duplicate" with nothing in the refund list: the gateway knows the reference and made no refund.
				if (gateway.outcome === 'duplicate_unlisted' || gateway.refunds.has(input.refundReference))
					return { outcome: 'duplicate', refundReference: input.refundReference, refusalReason: null };
				gateway.refunds.set(input.refundReference, input.amountMinor);
				return { outcome: 'accepted', refundReference: input.refundReference, refusalReason: null };
			},
			fetchRefunds: async () =>
				[...gateway.refunds].map(([refundReference, amountMinor]) => ({
					refundReference,
					amountMinor,
					state: 'completed',
					auditRecord: {},
				})),
		};
		const paypal = {
			gateway: 'paypal',
			createPayment: async (input: { attemptId: string }) => {
				started.push(input.attemptId);
				await new Promise((resolve) => setTimeout(resolve, 15));
				const id = `5O190127TN36471${started.length}T`;
				return {
					attemptId: input.attemptId,
					handoff: { kind: 'redirect', url: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` },
					auditRecord: { paypal_order_id: id },
				};
			},
		};
		const ledger = {
			// The books keep one entry per key, as the ledger's own idempotency key does.
			post: async (entry: { idempotencyKey: string }) => {
				if (!books.has(entry.idempotencyKey)) books.set(entry.idempotencyKey, entry);
				return { id: `jv_${entry.idempotencyKey}` };
			},
			ensureRoleLedger: async () => 'led_role',
			chart: async () => ({ ledgers: [], groups: [] }),
			isSuperAdmin: async () => false,
		};
		const refunds = new RefundVouchersService(
			admin,
			orders,
			payments,
			{ listForOrder: async () => [] } as never,
			vouchers,
			{ list: async () => [{ id: 'loc_bar' }] } as never,
			{ inr: port, paypal: null } as never,
			new MongoTransactionManager(),
			{
				issue: async () => `RF/26-27/${String(++numbers).padStart(6, '0')}`,
				refundRegistration: async () => null,
			} as never,
			ledger as never,
			{ append: async () => undefined } as never,
		);
		const shop = new ShopPaymentsService(
			admin,
			{
				unavailableLines: async () => shelf.sold,
				release: async () => undefined,
				keepAgain: async (order: Order) => {
					await shelf.onKeep();
					return order;
				},
			} as never,
			{ issue: async () => 'RC/26-27/000031' } as never,
			{ check: async () => undefined } as never,
			{ listForShop: async () => [{ code: 'INR' }] } as never,
			{ payments: {}, media: { shopOrigin: 'https://shop.test' } } as never,
			{ inr: port, paypal } as never,
			orders,
			attempts,
			payments,
			{ findByGatewayRequestId: async () => null } as never,
			{ findByUserId: async () => null, save: async () => undefined } as never,
			{ recordUse: async () => undefined } as never,
			{ getSettings: async () => null } as never,
			new MongoTransactionManager(),
			{
				wait: async (_order: Order, templates: string[]) => void waiting.push(...templates),
				send: async (_order: Order, templates: string[]) => void told.push(...templates),
			} as never,
			null,
			refunds,
		);
		const reask = new RefundReask(vouchers, { get: async () => OrderSettings.parse({}) }, refunds, {
			scope: async () => ({ all: true, ids: [] }),
		} as never);
		const dispute = new PaymentDisputesService(
			disputes,
			orders,
			payments,
			{ listForOrder: async () => [] } as never,
			{ get: async () => null } as never,
			{ get: async () => ({ receivedByGateway: null, receivedByBank: null }) } as never,
			{ list: async () => [{ id: 'loc_bar' }] } as never,
			tx,
			ledger as never,
			{
				holdFor: async () => 0,
				heldFor: async () => 0,
				settleHolds: async () => undefined,
				release: async () => undefined,
				move: async () => undefined,
			} as never,
			{ paidElsewhere: async (note: unknown) => note } as never,
			{ append: async () => undefined } as never,
			{ gatewayClearing: async () => null },
			{} as never,
			{ issue: async () => 'RC/26-27/000032' } as never,
			admin,
		);
		return { admin, refunds, shop, reask, dispute };
	}

	const stored = async () => (await orders.findById('ord_1')) as Order;
	const allVouchers = (): Promise<RefundVoucher[]> => vouchers.listForOrder('ord_1');
	const paidBack = () => [...gateway.refunds.values()].reduce((sum, minor) => sum + minor, 0) / 100;
	const cancels = (order: Order) =>
		order.history.filter((entry) => entry.kind === 'status' && entry.to === 'cancelled').length;

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		gateway = { refunds: new Map(), asked: 0, outcome: 'accepted' };
		started = [];
		// Every piece sold while the payment was on its way.
		shelf = { sold: ['a'], onKeep: async () => undefined };
		books = new Map();
		numbers = 0;
		[told, waiting] = [[], []];
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('a payment for pieces that sold, answered twice at once: one cancel, one voucher, one refund', async () => {
		await orders.create(makeOrder(), null);
		await attempts.save(makeAttempt());
		const results = await raceAtOnce(2, () => copy().shop.settle(makeAttempt(), undefined, NOW));
		// Both answers found the payment unrecorded; the second to record it is refused by the payment's own key.
		expect(results.filter((result) => result.ok).length).toBeGreaterThanOrEqual(1);
		const made = await allVouchers();
		expect(made.map((v) => [v.amountINR, v.status])).toEqual([[5_550, 'refunded']]);
		expect(made[0]).toMatchObject({
			eventKey: `auto:${REFUND_REFERENCE}`,
			reference: REFUND_REFERENCE,
			how: 'gateway',
			reason: 'sold_out_before_payment',
		});
		expect(gateway.asked).toBe(1);
		expect(paidBack()).toBe(5_550);
		// One entry in the books: the refund voucher's (the stand-in books take no receipt).
		expect([...books.keys()]).toEqual([`refundVoucher:${(made[0] as RefundVoucher).id}`]);
		const order = await stored();
		expect(order.status).toBe('cancelled');
		expect(cancels(order)).toBe(1);
		expect(order.balance).toMatchObject({ paidINR: 5_550, refundedINR: 5_550, dueINR: 0, paidAheadINR: 0 });
		expect(order.paymentStatus).toBe('refunded');
		const [payment] = await payments.listByOrder('ord_1');
		expect(await payments.listByOrder('ord_1')).toHaveLength(1);
		expect(payment).toMatchObject({ state: 'refunded', amountINR: 5_550, refundClaimedINR: 5_550 });
		expect((await attempts.findById(ATTEMPT_ID))?.refund).toMatchObject({
			reference: REFUND_REFERENCE,
			outcome: 'accepted',
			soldOutLineIds: ['a'],
		});
		expect(told).toEqual(['order_refunded_sold_out']);
		expect(new Set(waiting)).toEqual(new Set(told));
		// The same answer again, later: the attempt is settled, nothing more is asked or made.
		await copy().shop.settle((await attempts.findById(ATTEMPT_ID)) as PaymentAttempt, undefined, minutesLater(5));
		expect(gateway.asked).toBe(1);
		expect(await allVouchers()).toHaveLength(1);
	});

	it('a payment after the hold, every piece free, while someone saves the order: saved again and placed', async () => {
		await orders.create(makeOrder(), null);
		await attempts.save(makeAttempt());
		// Someone else's saves, waiting here outside the payment's session: each lands once the pieces are being kept.
		const saves = Array.from({ length: 2 }, () => {
			let begin = () => undefined as void;
			const asked = new Promise<void>((resolve) => (begin = resolve));
			const saved = asked.then(async () => {
				const read = await stored();
				await orders.update({ ...read, locale: 'bn' }, read.revision);
			});
			return { begin, saved };
		});
		shelf = {
			sold: [],
			onKeep: async () => {
				const next = saves.shift();
				next?.begin();
				await next?.saved;
			},
		};
		const paid = await copy().shop.settle(makeAttempt(), undefined, NOW);
		expect(paid.state).toBe('captured');
		expect(saves).toEqual([]);
		const order = await stored();
		expect(order).toMatchObject({ status: 'placed', locale: 'bn' });
		expect(order.paymentReview ?? null).toBeNull();
		expect(order.balance).toMatchObject({ paidINR: 5_550, dueINR: 0 });
		expect(await payments.listByOrder('ord_1')).toHaveLength(1);
		expect(gateway.asked).toBe(0);
		expect(await allVouchers()).toEqual([]);
	});

	it('Pay pressed at once on four copies: one payment asked for, and every press goes to it', async () => {
		await orders.create(makeOrder({ currency: 'USD', totalPaid: 60, subtotalPaid: 60 }), null);
		const order = await stored();
		const presses = await raceAtOnce(4, () => copy().shop.start(order, 'en', NOW));
		expect(started).toEqual([ATTEMPT_ID]);
		const row = (await attempts.findById(ATTEMPT_ID)) as PaymentAttempt;
		expect(row).toMatchObject({ gatewayOrderId: '5O190127TN364711T', state: 'pending', amountMinor: 6_000 });
		expect(presses.map((press) => (press.ok ? press.value.handoff : press.error))).toEqual(
			presses.map(() => row.handoff),
		);
		expect(await attempts.listByOrder('ord_1')).toHaveLength(1);
	});

	it('the payment already recorded, its refund started by two copies at once: one intent, the gateway asked once', async () => {
		await orders.create(makeOrder(), null);
		await attempts.save(makeAttempt());
		await payments.save({
			...paypalPayment(),
			id: 'pay_gw',
			currency: 'INR',
			amount: 5_550,
			reference: '313012345678',
			gateway: { id: 'ccavenue', attemptId: ATTEMPT_ID, reference: '313012345678', requestId: null },
		});
		const results = await raceAtOnce(2, () => copy().shop.settle(makeAttempt(), undefined, NOW));
		expect(results.filter((result) => result.ok)).toHaveLength(2);
		const made = await allVouchers();
		expect(made.map((v) => [v.paymentId, v.amountINR, v.status, v.eventKey])).toEqual([
			['pay_gw', 5_550, 'refunded', `auto:${REFUND_REFERENCE}`],
		]);
		expect(gateway.asked).toBe(1);
		expect(paidBack()).toBe(5_550);
		expect(books.size).toBe(1);
		const order = await stored();
		expect(cancels(order)).toBe(1);
		expect(order.balance).toMatchObject({ paidINR: 5_550, refundedINR: 5_550, dueINR: 0 });
		expect(await payments.findById('pay_gw')).toMatchObject({ state: 'refunded', refundClaimedINR: 5_550 });
		expect(told).toEqual(['order_refunded_sold_out']);
	});

	it('a server that stops between recording the payment and its refund: with every piece free again the order goes ahead, paid once', async () => {
		await orders.create(makeOrder(), null);
		await attempts.save(makeAttempt());
		const stopped = copy();
		vi.spyOn(stopped.shop as unknown as { voucherWithin: () => Promise<never> }, 'voucherWithin').mockRejectedValue(
			new Error('the server stopped'),
		);
		await expect(stopped.shop.settle(makeAttempt(), undefined, NOW)).rejects.toThrow('the server stopped');
		expect(await payments.listByOrder('ord_1')).toMatchObject([{ state: 'received', amountINR: 5_550 }]);
		expect(await stored()).toMatchObject({
			status: 'awaiting_payment',
			paymentReview: { reason: 'refundVoucherNotMade' },
		});

		shelf.sold = [];
		const results = await raceAtOnce(2, () => copy().shop.settle(makeAttempt(), undefined, NOW));
		expect(results.filter((result) => result.ok)).toHaveLength(2);
		const order = await stored();
		expect(order).toMatchObject({ status: 'placed', paymentReview: null });
		expect(order.lines.map((line) => line.held)).toEqual([true]);
		expect(order.balance).toMatchObject({ paidINR: 5_550, dueINR: 0 });
		expect(order.history.filter((entry) => entry.kind === 'payment')).toHaveLength(1);
		expect(await payments.listByOrder('ord_1')).toHaveLength(1);
		expect(await attempts.findById(ATTEMPT_ID)).toMatchObject({ state: 'captured', refund: null });
		expect([await allVouchers(), gateway.asked]).toEqual([[], 0]);
	});

	it('"duplicate" from a gateway whose refund list holds none is never read as refunded; the re-ask, by two copies at once, answers it once', async () => {
		await orders.create(makeOrder(), null);
		await attempts.save(makeAttempt());
		gateway.outcome = 'duplicate_unlisted';
		const saved = await copy().shop.settle(makeAttempt(), undefined, NOW);
		expect(saved.refund).toMatchObject({ reference: REFUND_REFERENCE, outcome: 'unknown' });
		const [waiting] = await allVouchers();
		expect(waiting).toMatchObject({ status: 'waiting_for_gateway', amountINR: 5_550, how: 'gateway' });
		// Nothing has gone back: the payment still reads received, the books hold no refund, the shopper is told nothing.
		const [payment] = await payments.listByOrder('ord_1');
		expect(payment).toMatchObject({ state: 'received', refundClaimedINR: 5_550 });
		expect(payment?.refundedINR ?? 0).toBe(0);
		expect(books.size).toBe(0);
		expect(told).toEqual([]);
		const order = await stored();
		expect(order.status).toBe('cancelled');
		expect(order.paymentReview).toMatchObject({ attemptId: ATTEMPT_ID, reason: 'refundNotConfirmed' });
		// The money is on its way back on a document, so it is not offered for a second refund.
		expect(order.balance).toMatchObject({ paidINR: 5_550, refundedINR: 0, paidAheadINR: 0, onItsWayINR: 5_550 });

		// The timed re-ask, before the set wait has passed: nothing is asked.
		const askedBefore = gateway.asked;
		expect(await copy().reask.sweep(minutesLater(10))).toEqual({ asked: 0, answered: 0 });
		expect(gateway.asked).toBe(askedBefore);

		// The gateway takes refunds again. Two copies run the round at the same moment (a lapsed lease).
		gateway.outcome = 'accepted';
		await raceAtOnce(2, () => copy().reask.sweep(minutesLater(61)));
		const after = await allVouchers();
		expect(after.map((v) => [v.id, v.status, v.amountINR])).toEqual([[waiting?.id, 'refunded', 5_550]]);
		expect(paidBack()).toBe(5_550);
		expect([...books.keys()]).toEqual([`refundVoucher:${waiting?.id}`]);
		expect(await payments.listByOrder('ord_1')).toMatchObject([{ state: 'refunded', refundClaimedINR: 5_550 }]);
		expect((await stored()).balance).toMatchObject({ paidINR: 5_550, refundedINR: 5_550, dueINR: 0 });
		// A later round finds nothing waiting.
		const askedAfter = gateway.asked;
		expect(await copy().reask.sweep(minutesLater(200))).toEqual({ asked: 0, answered: 0 });
		expect(gateway.asked).toBe(askedAfter);
	});

	it('a gateway that gives no answer leaves the voucher waiting; the re-ask asks again with the same reference', async () => {
		await orders.create(makeOrder(), null);
		await attempts.save(makeAttempt());
		gateway.outcome = 'silent';
		await copy().shop.settle(makeAttempt(), undefined, NOW);
		const [waiting] = await allVouchers();
		expect(waiting).toMatchObject({ status: 'waiting_for_gateway', reference: REFUND_REFERENCE });
		expect(gateway.asked).toBe(1);
		// Still silent an hour later: asked once more, still waiting, never a second voucher.
		expect(await copy().reask.sweep(minutesLater(61))).toEqual({ asked: 1, answered: 0 });
		expect(gateway.asked).toBe(2);
		expect((await allVouchers()).map((v) => v.status)).toEqual(['waiting_for_gateway']);
		// It answers at last.
		gateway.outcome = 'accepted';
		expect(await copy().reask.sweep(minutesLater(125))).toEqual({ asked: 1, answered: 1 });
		expect((await allVouchers()).map((v) => [v.id, v.status])).toEqual([[waiting?.id, 'refunded']]);
		expect(paidBack()).toBe(5_550);
		expect(books.size).toBe(1);
	});

	it('a lost dispute closed twice at once: one close, the payment’s cap taken once, the order’s money worked out again', async () => {
		await orders.create(makeOrder({ status: 'processing', paymentStatus: 'paid', holdUntil: null }), null);
		await payments.save(paypalPayment());
		await disputes.insert(openDispute());
		const results = await raceAtOnce(2, () => copy().dispute.close('pdp_1', lost(0), 'adm_1', NOW));
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const record = await disputes.get('pdp_1');
		expect(record).toMatchObject({ status: 'lost', walletHeldINR: 0 });
		// Nothing was invoiced and nothing refunded: the whole payment was still the buyer's advance.
		expect(record?.close).toMatchObject({ owedINR: 5_550, advanceINR: 5_550, walletINR: 0, receivableINR: 0 });
		expect(await payments.findById('pay_pp')).toMatchObject({
			state: 'refunded',
			refundClaimedINR: 5_550,
		});
		const order = await stored();
		expect(order.history.filter((entry) => entry.kind === 'dispute' && entry.to === 'lost')).toHaveLength(1);
		// The gateway took the money back: the order is worth what it was, and nothing of it is paid now.
		expect(order.balance).toMatchObject({ paidINR: 5_550, refundedINR: 5_550, dueINR: 5_550, paidAheadINR: 0 });
		// A third press: refused, the case is closed.
		await expect(copy().dispute.close('pdp_1', lost(record?.version ?? 1), 'adm_1', NOW)).rejects.toThrow();
		expect(await payments.findById('pay_pp')).toMatchObject({ refundClaimedINR: 5_550 });
	});

	it('a refund that claims part of the payment after the lost dispute’s figures were read: the close is refused whole', async () => {
		await orders.create(makeOrder({ status: 'processing', paymentStatus: 'paid', holdUntil: null }), null);
		await payments.save(paypalPayment());
		await disputes.insert(openDispute());
		// Stands between the dispute's reads and its transaction: a refund's intent takes ₹1,850 of the payment's cap.
		const real = new MongoTransactionManager();
		const late: TransactionManagerPort = {
			withTransaction: async <T>(work: (context: TransactionContext) => Promise<T>) => {
				await real.withTransaction((context) => payments.claimRefund('pay_pp', 185_000, context));
				return real.withTransaction(work);
			},
		};
		await expect(copy(late).dispute.close('pdp_1', lost(0), 'adm_1', NOW)).rejects.toThrow(
			'payment_dispute_changed',
		);
		expect(await disputes.get('pdp_1')).toMatchObject({ status: 'open', close: null, version: 0 });
		const untouched = await payments.findById('pay_pp');
		expect(untouched).toMatchObject({ state: 'received', refundClaimedINR: 1_850 });
		expect(untouched?.refundedINR ?? 0).toBe(0);
		expect((await stored()).history.filter((entry) => entry.kind === 'dispute')).toHaveLength(0);

		// Opened again with today's figures: ₹3,700 is still the buyer's advance, the other ₹1,850 the buyer owes.
		await copy().dispute.close('pdp_1', lost(0), 'adm_1', NOW);
		expect((await disputes.get('pdp_1'))?.close).toMatchObject({
			owedINR: 5_550,
			advanceINR: 3_700,
			receivableINR: 1_850,
		});
		expect(await payments.findById('pay_pp')).toMatchObject({ refundedINR: 3_700, refundClaimedINR: 5_550 });
	});
});
