import {
	CashBoxModel,
	CreditNoteModel,
	MongoAdminOrderRepository,
	MongoCashRepository,
	MongoCreditNoteRepository,
	MongoOrderPaymentRepository,
	MongoRefundVoucherRepository,
	MongoTransactionManager,
	OrderModel,
	PaymentModel,
	RefundVoucherModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { CreditNote, Order, type OrderPayment, OrderSettings, type RefundVoucher } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { RefundReask } from '../src/disputes/refund-reask';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { ReturnsService } from '../src/returns/returns.service';
import { cashPaymentsOver, person } from './cash-box-people';

/**
 * Refunds raced on the real replica set (audit verdict, 23 Dec 2026: RR-01, RR-02, RR-03, RR-05, RR-16, A-76, OS-07).
 * Each "copy" is its own pair of services over the same test database, started together outside any session. The
 * orders, payments, refund vouchers and credit notes are the real Mongo repositories with their real indexes and
 * transactions; the gateway and the books are counted stand-ins, so a second refund would show.
 *
 * A double press, a retry and two API copies each end in exactly one refund per event:
 * - Cancel and refund pressed twice: one cancel, one voucher per payment, the gateway asked once per voucher;
 * - a second refund on the same payment (pieces cancelled twice) is saved and paid: the old one-voucher-per-payment
 *   index would have refused it after the gateway paid (RR-01);
 * - Cancel pieces pressed twice on the same revision: one voucher, one refund;
 * - the held-money give-back pressed twice: one give-back; and the payment's cap refuses more than was paid;
 * - a server that stops between the cancel and its refund: the round sends it from its own voucher, once;
 * - Pay by bank transfer against a waiting voucher is refused; two bank transfers on a refused voucher post once;
 * - a credit note's Refund now pressed twice: one gateway refund, one entry; and it never takes more of a payment than
 *   the payment's cap has left;
 * - a credit note paid back payment by payment claims nothing and is not marked as being sent when one part can't go;
 * - a refund started earlier gives way only to a new one that can start, and never when a gateway has made a part of it
 *   that the new one would send again;
 * - money handed back in cash leaves a cash box only by somebody of its location: anybody else is refused and nothing is
 *   written, and two people of it pressing together pay it out once (R4-18).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/refund-races-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_refund_races';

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
const actor = { id: 'adm_1', name: 'Owner' };
const address = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
};
const line = (lineId: string, quantity: number, extra: object = {}) => ({
	lineId,
	productId: `p_${lineId}`,
	title: { en: 'Maroon Temple Border Semi Crepe Saree' },
	sku: `ST-${lineId}`,
	quantity,
	unitPriceINR: 1_850,
	unitPricePaid: 1_850,
	lineTotalINR: 1_850 * quantity,
	lineTotalPaid: 1_850 * quantity,
	...extra,
});
const makeOrder = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000064',
		currency: 'INR',
		lines: [line('a', 3)],
		subtotalINR: 5_550,
		subtotalPaid: 5_550,
		totalINR: 5_550,
		totalPaid: 5_550,
		status: 'processing',
		paymentStatus: 'paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
		addresses: { billing: address, delivery: address },
		shipsFromLocationId: 'loc_bar',
		balance: {
			goodsINR: 5_550,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 5_550,
			paidINR: 5_550,
			dueINR: 0,
			paidAheadINR: 0,
		},
		createdAt: '2026-12-20T05:00:00.000Z',
		...over,
	});
const payment = (id: string, method: string, amountINR: number, over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id,
		orderId: 'ord_1',
		method,
		state: 'received',
		amountINR,
		currency: 'INR',
		amount: amountINR,
		reference: `REF-${id}`,
		gateway:
			method === 'gateway'
				? { id: 'ccavenue', attemptId: `att_${id}`, reference: `11000000${id.length}027`, requestId: null }
				: null,
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: '2026-12-20',
		receiptNumber: `RC/26-27/${id}`,
		note: null,
		proofMediaId: null,
		recordedBy: 'adm_1',
		recordedAt: '2026-12-20T05:00:00.000Z',
		...over,
	}) as OrderPayment;

const cancelWrite = (revision: number) =>
	({
		comment: null,
		cancel: { reason: 'outOfStock', note: null },
		revision,
		refund: { how: 'gateway' },
	}) as never;

describe.skipIf(!hasMongoEnv())('refunds, raced by two API copies on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const vouchers = new MongoRefundVoucherRepository();
	const notes = new MongoCreditNoteRepository();
	const boxes = new MongoCashRepository();
	const models = [OrderModel, PaymentModel, RefundVoucherModel, CreditNoteModel, CashBoxModel] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;

	/** What the stand-ins saw, shared by every copy of one test: the gateway's refunds and the books' entries. */
	let gateway: { refunds: Map<string, number>; asked: number; outcome: 'accepted' | 'refused' | 'silent' | 'lost' };
	let books: Map<string, unknown>;
	let numbers: number;

	/** One API copy: its own AdminOrdersService and RefundVouchersService on the shared database. */
	function copy(shipments: unknown[] = [], gatewayOn = true) {
		const tx = new MongoTransactionManager();
		const adminArgs: unknown[] = [
			orders,
			payments,
			{ listByOrder: async () => [] },
			{ listByOrder: async () => shipments, courierNames: async () => [], save: async (s: unknown) => s },
			{ get: async () => OrderSettings.parse({}) },
			{ findById: async () => null },
			{ balance: async () => 0, append: async () => undefined, list: async () => ({ rows: [] }) },
			NOT_CONNECTED_EINVOICE,
			NOT_CONNECTED_EWAYBILL,
			{ childNumber: async () => 'x', issue: async () => 'y' },
			{ check: async (input: object) => input },
			tx,
			{ release: async () => undefined, sell: async () => new Map() },
			...Array<null>(10).fill(null),
			{ listForOrder: async () => [] },
			...Array<null>(6).fill(null),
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
			refundPayment: async (input: { refundReference: string; amountMinor: number }) => {
				gateway.asked += 1;
				// A real gateway takes a moment, which is when a second copy would slip in.
				await new Promise((resolve) => setTimeout(resolve, 15));
				if (gateway.outcome === 'silent') throw new Error('no answer');
				if (gateway.outcome === 'refused')
					return { outcome: 'refused', refundReference: input.refundReference, refusalReason: 'No funds' };
				if (gateway.refunds.has(input.refundReference))
					return { outcome: 'duplicate', refundReference: input.refundReference, refusalReason: null };
				gateway.refunds.set(input.refundReference, input.amountMinor);
				// The refund was made, and its answer never reached us.
				if (gateway.outcome === 'lost') throw new Error('no answer');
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
		// The cash boxes as the database keeps them; where each person works is the test's.
		const cash = cashPaymentsOver(() => boxes.boxes(), 'led_till');
		const refunds = new RefundVouchersService(
			admin,
			orders,
			payments,
			{ listForOrder: async () => [] } as never,
			vouchers,
			{ list: async () => [{ id: 'loc_bar' }] } as never,
			{ inr: port, paypal: null } as never,
			tx,
			{
				issue: async () => `RF/26-27/${String(++numbers).padStart(6, '0')}`,
				refundRegistration: async () => null,
			} as never,
			{
				// The books keep one entry per key, as the ledger's own idempotency key does.
				post: async (entry: { idempotencyKey: string }) => {
					if (!books.has(entry.idempotencyKey)) books.set(entry.idempotencyKey, entry);
					return { id: `jv_${entry.idempotencyKey}` };
				},
				ensureRoleLedger: async () => 'led_role',
				chart: async () => ({
					ledgers: [
						{ id: 'led_hdfc', groupId: 'g_bank' },
						{ id: 'led_till', groupId: 'g_cash' },
					],
					groups: [
						{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
						{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
					],
				}),
			} as never,
			{ append: async () => undefined } as never,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			cash,
		);
		const returnsArgs: unknown[] = [
			orders,
			{ listByOrder: async () => [] },
			{ listForOrder: async () => [], get: async () => null },
			{ get: async () => null, listForOrder: async () => [], save: async () => undefined },
			notes,
			{ listForOrder: async () => [] },
			{ move: async () => undefined, consumeLayer: async () => undefined },
			{ createLayer: async () => undefined },
			{ save: async () => undefined, findById: async () => null },
			{ listForProduct: async () => [] },
			{ get: async () => ({}) },
			{ list: async () => [] },
			{ list: async () => [] },
			{ append: async () => undefined },
			tx,
			{ issue: async () => 'CN/26-27/000001' },
			{
				post: async (entry: { idempotencyKey: string }) => {
					if (!books.has(entry.idempotencyKey)) books.set(entry.idempotencyKey, entry);
					return { id: `jv_${entry.idempotencyKey}`, number: 'JV/1' };
				},
				ensureRoleLedger: async () => 'led_role',
				chart: async () => ({
					ledgers: [
						{ id: 'led_hdfc', groupId: 'g_bank' },
						{ id: 'led_till', groupId: 'g_cash' },
					],
					groups: [
						{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
						{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
					],
				}),
			},
			payments,
			{ append: async () => undefined },
			vouchers,
			{ inr: gatewayOn ? port : null, paypal: null },
			null,
			null,
			null,
			null,
			null,
			null,
			admin,
			...Array<null>(6).fill(null),
			cash,
		];
		const creditNotes = new (ReturnsService as unknown as new (...parts: unknown[]) => ReturnsService)(
			...returnsArgs,
		);
		return { admin, refunds, creditNotes };
	}

	const stored = async () => (await orders.findById('ord_1')) as Order;
	const allVouchers = (): Promise<RefundVoucher[]> => vouchers.listForOrder('ord_1');
	const paidBack = () => [...gateway.refunds.values()].reduce((sum, minor) => sum + minor, 0) / 100;

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		gateway = { refunds: new Map(), asked: 0, outcome: 'accepted' };
		books = new Map();
		numbers = 0;
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('Cancel and refund pressed twice at once: one cancel, one voucher, one refund of the whole payment', async () => {
		await orders.create(makeOrder(), null);
		await payments.save(payment('pay_gw', 'gateway', 5_550));
		const results = await raceAtOnce(2, () => copy().refunds.cancelAndRefund('ord_1', cancelWrite(0), actor, NOW));
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const made = await allVouchers();
		expect(made.map((v) => [v.paymentId, v.amountINR, v.status, v.eventKey])).toEqual([
			['pay_gw', 5_550, 'refunded', 'cancel:ord_1'],
		]);
		expect(gateway.asked).toBe(1);
		expect(paidBack()).toBe(5_550);
		expect(books.size).toBe(1);
		const order = await stored();
		expect(order.status).toBe('cancelled');
		expect(order.balance).toMatchObject({ paidINR: 5_550, refundedINR: 5_550, dueINR: 0, paidAheadINR: 0 });
		expect(order.paymentStatus).toBe('refunded');
		expect(await payments.findById('pay_gw')).toMatchObject({ state: 'refunded', refundClaimedINR: 5_550 });
		// Pressed again afterwards: refused, and nothing more is asked of the gateway.
		await expect(
			copy().refunds.cancelAndRefund('ord_1', cancelWrite(order.revision), actor, NOW),
		).rejects.toThrow();
		expect(gateway.asked).toBe(1);
	});

	it('Cancel and refund pressed twice from pop-ups that say where they opened: the second is told the order is Cancelled', async () => {
		// Owner, 23 Dec 2026: the pop-up sends `from`, the status it was opened on; a tab left open is refused by name.
		await orders.create(makeOrder(), null);
		await payments.save(payment('pay_gw', 'gateway', 5_550));
		const write = { ...(cancelWrite(0) as object), from: 'processing' } as never;
		const moved = {
			response: {
				issues: [expect.objectContaining({ code: 'order_status_changed', params: { status: 'cancelled' } })],
			},
		};
		const results = await raceAtOnce(2, () => copy().refunds.cancelAndRefund('ord_1', write, actor, NOW));
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.find((result) => !result.ok)?.error).toMatchObject(moved);
		expect((await allVouchers()).map((v) => [v.paymentId, v.amountINR, v.status])).toEqual([
			['pay_gw', 5_550, 'refunded'],
		]);
		expect(gateway.asked).toBe(1);
		expect(paidBack()).toBe(5_550);
		const order = await stored();
		expect(order.status).toBe('cancelled');
		expect(order.history.filter((entry) => entry.kind === 'status')).toHaveLength(1);
		// The tab left open presses again: refused by name before anything is read of its money, nothing asked.
		await expect(copy().refunds.cancelAndRefund('ord_1', write, actor, NOW)).rejects.toMatchObject(moved);
		expect(gateway.asked).toBe(1);
		expect(await allVouchers()).toHaveLength(1);
	});

	it('the gateway failing after the cancel leaves a voucher that resumes: asked again, never a second voucher', async () => {
		await orders.create(makeOrder(), null);
		await payments.save(payment('pay_gw', 'gateway', 5_550));
		gateway.outcome = 'silent';
		const [first] = await copy().refunds.cancelAndRefund('ord_1', cancelWrite(0), actor, NOW);
		expect(first).toMatchObject({ status: 'waiting_for_gateway', amountINR: 5_550 });
		expect((await stored()).status).toBe('cancelled');
		// Pay by bank transfer while the gateway has not answered: it holds no such refund, so the lookup lets it through
		// only because it was really asked; with the gateway silent on the lookup too, it is refused.
		const silent = copy();
		vi.spyOn(silent.refunds as unknown as { lookup: () => Promise<string> }, 'lookup').mockResolvedValue('unknown');
		await expect(
			silent.refunds.byHand(first!.id, { ledgerId: 'led_hdfc', reference: 'UTR-0001' }, actor.id, NOW),
		).rejects.toMatchObject({ response: { issues: [{ code: 'refund_voucher_gateway_unanswered' }] } });
		expect(books.size).toBe(0);
		// The gateway is back: two copies press "Ask the gateway again" together.
		gateway.outcome = 'accepted';
		const again = await raceAtOnce(2, () => copy().refunds.retry(first!.id, actor.id, NOW));
		expect(again.filter((result) => result.ok).length).toBeGreaterThanOrEqual(1);
		expect(await allVouchers()).toHaveLength(1);
		expect((await allVouchers())[0]).toMatchObject({ id: first!.id, status: 'refunded' });
		expect(gateway.refunds.size).toBe(1);
		expect(paidBack()).toBe(5_550);
		expect(books.size).toBe(1);
		expect(await payments.findById('pay_gw')).toMatchObject({ state: 'refunded' });
		// And now a bank transfer is refused: the money has gone back.
		await expect(
			copy().refunds.byHand(first!.id, { ledgerId: 'led_hdfc', reference: 'UTR-0001' }, actor.id, NOW),
		).rejects.toMatchObject({ response: { issues: [{ code: 'refund_voucher_already_refunded' }] } });
	});

	it('a server that stops between the cancel and its refund: the round of two copies sends it, and it is posted once', async () => {
		await orders.create(makeOrder(), null);
		await payments.save(payment('pay_cash', 'cash', 5_550));
		const stopped = copy();
		vi.spyOn(stopped.refunds as unknown as { sendAll: () => Promise<never> }, 'sendAll').mockRejectedValue(
			new Error('the server stopped'),
		);
		const byBank = { refund: { how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR-0009' } };
		await expect(
			stopped.refunds.cancelAndRefund('ord_1', { ...(cancelWrite(0) as object), ...byBank } as never, actor, NOW),
		).rejects.toThrow('the server stopped');
		expect((await stored()).status).toBe('cancelled');
		expect(await allVouchers()).toMatchObject([{ how: 'bank_transfer', status: 'to_send', amountINR: 5_550 }]);
		expect(books.size).toBe(0);

		const round = (at: Date) =>
			new RefundReask(vouchers, { get: async () => OrderSettings.parse({}) }, copy().refunds, {} as never).sweep(
				at,
			);
		// Not before its time: the request that saved it may still be sending it.
		expect(await round(NOW)).toEqual({ asked: 0, answered: 0 });
		const later = new Date(NOW.getTime() + 61 * 60_000);
		await raceAtOnce(2, () => round(later));

		expect(await allVouchers()).toMatchObject([{ reference: 'UTR-0009', status: 'refunded' }]);
		expect(books.size).toBe(1);
		expect(await payments.findById('pay_cash')).toMatchObject({ state: 'refunded' });
		expect(await round(later)).toEqual({ asked: 0, answered: 0 });
	});

	it('two bank transfers against one refused voucher: one is recorded, the books post once', async () => {
		await orders.create(makeOrder(), null);
		await payments.save(payment('pay_gw', 'gateway', 5_550));
		gateway.outcome = 'refused';
		const [refused] = await copy().refunds.cancelAndRefund('ord_1', cancelWrite(0), actor, NOW);
		expect(refused).toMatchObject({ status: 'failed', refusal: 'No funds' });
		const results = await raceAtOnce(2, (index) =>
			copy().refunds.byHand(refused!.id, { ledgerId: 'led_hdfc', reference: `UTR-000${index}` }, actor.id, NOW),
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const [voucher] = await allVouchers();
		expect(voucher).toMatchObject({
			how: 'bank_transfer',
			status: 'refunded',
			gatewayReference: refused!.reference,
		});
		expect(books.size).toBe(1);
		expect(gateway.refunds.size).toBe(0);
		expect(await payments.findById('pay_gw')).toMatchObject({ state: 'refunded', refundClaimedINR: 5_550 });
	});

	it('Cancel pieces twice: the second voucher on the same payment is saved and paid, each press once (RR-01, RR-05)', async () => {
		const shipped = [
			{
				id: 'shp_1',
				orderId: 'ord_1',
				number: 'P1',
				pieces: [{ lineId: 'a', quantity: 1 }],
				extraDeliveryINR: 0,
				status: 'shipped',
			},
		];
		await orders.create(makeOrder({ status: 'shipped' }), null);
		await payments.save(payment('pay_gw', 'gateway', 5_550));
		const press = (revision: number) =>
			copy(shipped).refunds.cancelWaitingPieces(
				'ord_1',
				{ ...(cancelWrite(revision) as object), pieces: [{ lineId: 'a', quantity: 1 }] } as never,
				actor,
				NOW,
			);
		// The first press, twice at once on the same revision: one cancel, one voucher.
		const first = await raceAtOnce(2, () => press(0));
		expect(first.filter((result) => result.ok)).toHaveLength(1);
		expect((await allVouchers()).map((v) => [v.amountINR, v.status])).toEqual([[1_850, 'refunded']]);
		// The second press cancels the other waiting piece: a second voucher on the same payment, for that piece only.
		const second = await press((await stored()).revision);
		expect(second.vouchers.map((v) => [v.amountINR, v.status])).toEqual([[1_850, 'refunded']]);
		const made = await allVouchers();
		expect(made).toHaveLength(2);
		expect(new Set(made.map((v) => v.eventKey)).size).toBe(2);
		expect(gateway.refunds.size).toBe(2);
		expect(paidBack()).toBe(3_700);
		const order = await stored();
		expect(order.lines[0]?.quantity).toBe(1);
		expect(order.balance).toMatchObject({ paidINR: 5_550, refundedINR: 3_700, dueINR: 0, paidAheadINR: 0 });
		expect(await payments.findById('pay_gw')).toMatchObject({
			state: 'received',
			refundedINR: 3_700,
			refundClaimedINR: 3_700,
		});
	});

	it('held money given back twice at once: one give-back for what the rule says is held (OS-07)', async () => {
		const held = { amountINR: 9_999, since: '2026-12-22T00:52:00.000Z', choice: 'hold', settledAt: null };
		await orders.create(
			makeOrder({
				status: 'packed',
				lines: [
					line('a', 3, {
						leftOut: [
							{
								quantity: 1,
								reason: 'damaged',
								comment: '',
								noteNumber: 'SO1',
								at: NOW.toISOString(),
								by: null,
								photoAssetIds: [],
								replacedByOrderNumber: null,
							},
						],
					}),
				],
				moneyLeft: held,
			}),
			null,
		);
		await payments.save(payment('pay_gw', 'gateway', 5_550));
		const write = { revision: 0, refund: { how: 'gateway' } } as never;
		const results = await raceAtOnce(2, () => copy().refunds.giveBackLeft('ord_1', write, actor, NOW));
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		// The stored amount was wrong on purpose: what goes back is the left-out piece, by the rule.
		expect((await allVouchers()).map((v) => [v.amountINR, v.reason, v.status])).toEqual([
			[1_850, 'pieces_left_out', 'refunded'],
		]);
		expect(paidBack()).toBe(1_850);
		const order = await stored();
		expect(order.moneyLeft).toMatchObject({ amountINR: 1_850, settledAt: NOW.toISOString() });
		expect(order.history.at(-1)).toMatchObject({ kind: 'moneyLeft', detail: { amountINR: 1_850 } });
		expect(order.balance).toMatchObject({ refundedINR: 1_850, dueINR: 0, paidAheadINR: 0 });
		// Nothing is held any more: a third press is refused.
		await expect(
			copy().refunds.giveBackLeft(
				'ord_1',
				{ revision: order.revision, refund: { how: 'gateway' } } as never,
				actor,
				NOW,
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'money_left_none' }] } });
	});

	it('the payment’s cap is the database’s: two claims at once never take more than was paid', async () => {
		await payments.save(payment('pay_gw', 'gateway', 5_550));
		const tx = new MongoTransactionManager();
		const results = await raceAtOnce(4, () =>
			tx.withTransaction((context) => payments.claimRefund('pay_gw', 185_000, context)),
		);
		// Three pieces' worth fits; the fourth claim finds nothing left.
		expect(results.filter((result) => result.ok && result.value).length).toBe(3);
		expect(await payments.findById('pay_gw')).toMatchObject({ refundClaimedINR: 5_550 });
		// A plain save of the payment never writes the cap back.
		await payments.save({ ...payment('pay_gw', 'gateway', 5_550), refundClaimedINR: 0 });
		expect(await payments.findById('pay_gw')).toMatchObject({ refundClaimedINR: 5_550 });
		await tx.withTransaction((context) => payments.releaseRefund('pay_gw', 185_000, context));
		expect(await payments.findById('pay_gw')).toMatchObject({ refundClaimedINR: 3_700 });
	});
	describe('a credit note’s Refund now', () => {
		const issued = (over: Record<string, unknown> = {}) =>
			CreditNote.parse({
				id: 'cn_1',
				number: 'CN/26-27/000001',
				status: 'issued',
				kind: 'goods_returned',
				date: '2026-12-23',
				invoiceId: 'ti_1',
				invoiceNumber: 'TI/26-27/000145',
				invoiceDate: '2026-12-21',
				gstRegistrationId: 'reg_wb',
				gstin: '19DBYPS6736R1ZZ',
				locationId: 'loc_bar',
				orderId: 'ord_1',
				orderNumber: 'ST-2612-000064',
				buyer: { name: 'Priya Sharma', gstin: null, address: 'Kolkata', stateCode: '19' },
				placeOfSupply: '19',
				interState: false,
				reason: 'Damaged on arrival',
				refundTo: 'original_payment',
				lines: [
					{
						lineId: 'a',
						sku: 'ST-a',
						title: 'Maroon Temple Border Semi Crepe Saree',
						hsn: '5007',
						quantity: 1,
						unitPriceINR: 1_850,
						ratePercent: 5,
						taxableINR: 1_761.9,
						cgstINR: 44.05,
						sgstINR: 44.05,
						totalINR: 1_850,
					},
				],
				taxableINR: 1_761.9,
				cgstINR: 44.05,
				sgstINR: 44.05,
				igstINR: 0,
				roundOffINR: 0,
				totalINR: 1_850,
				deadline: '2027-11-30',
				refund: { status: 'due' },
				createdAt: NOW.toISOString(),
				...over,
			});

		it('pressed twice at once: the gateway is asked once, the note is paid once, the payment is claimed once', async () => {
			await orders.create(makeOrder({ status: 'delivered' }), null);
			await payments.save(payment('pay_gw', 'gateway', 5_550));
			await notes.insert(issued());
			const results = await raceAtOnce(2, () =>
				copy().creditNotes.refund('cn_1', { how: 'gateway' }, actor.id, NOW),
			);
			expect(results.filter((result) => result.ok)).toHaveLength(1);
			expect(gateway.asked).toBe(1);
			expect(paidBack()).toBe(1_850);
			const note = await notes.get('cn_1');
			expect(note?.refund).toMatchObject({ status: 'paid', method: 'gateway', amount: 1_850 });
			expect(note?.refund?.sending ?? null).toBeNull();
			expect(note?.refund?.claims).toEqual([
				{ paymentId: 'pay_gw', paise: 185_000, gatewayReference: expect.any(String), amountMinor: 185_000 },
			]);
			expect(await payments.findById('pay_gw')).toMatchObject({ refundClaimedINR: 1_850 });
			expect([...books.keys()]).toEqual(['creditNoteRefund:cn_1']);
			// The order's summary followed in the refund's own transaction: worth one piece less, that money gone back.
			expect((await stored()).balance).toMatchObject({
				creditedINR: 1_850,
				refundedINR: 1_850,
				dueINR: 0,
				paidAheadINR: 0,
			});
			// Pressed again: nothing is due on it any more.
			await expect(copy().creditNotes.refund('cn_1', { how: 'gateway' }, actor.id, NOW)).rejects.toMatchObject({
				response: { issues: [{ code: 'credit_note_refund_not_due' }] },
			});
			expect(gateway.asked).toBe(1);
		});

		it('never takes more of a payment than its cap has left: refused before the gateway is asked', async () => {
			await orders.create(makeOrder({ status: 'delivered' }), null);
			await payments.save(payment('pay_gw', 'gateway', 5_550));
			// Another refund already holds ₹4,000 of this payment.
			await new MongoTransactionManager().withTransaction((context) =>
				payments.claimRefund('pay_gw', 400_000, context),
			);
			await notes.insert(issued());
			await expect(copy().creditNotes.refund('cn_1', { how: 'gateway' }, actor.id, NOW)).rejects.toMatchObject({
				response: { issues: [{ code: 'credit_note_refund_more_than_payment' }] },
			});
			expect(gateway.asked).toBe(0);
			expect((await notes.get('cn_1'))?.refund).toMatchObject({ status: 'due' });
			expect(await payments.findById('pay_gw')).toMatchObject({ refundClaimedINR: 4_000 });
		});

		it('a refusal gives the claim back; an order never paid has nothing to refund (A-58)', async () => {
			await orders.create(makeOrder({ status: 'delivered' }), null);
			await payments.save(payment('pay_gw', 'gateway', 5_550));
			await notes.insert(issued());
			gateway.outcome = 'refused';
			await expect(copy().creditNotes.refund('cn_1', { how: 'gateway' }, actor.id, NOW)).rejects.toThrow(
				'credit_note_refund_refused',
			);
			expect((await notes.get('cn_1'))?.refund?.sending ?? null).toBeNull();
			expect((await payments.findById('pay_gw'))?.refundClaimedINR ?? 0).toBe(0);
			// The same note on an order nobody paid: its credit lowers what is due, and nothing is paid out.
			await PaymentModel.deleteMany({});
			await expect(
				copy().creditNotes.refund(
					'cn_1',
					{ how: 'by_hand', method: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR-0009' },
					actor.id,
					NOW,
				),
			).rejects.toMatchObject({ response: { issues: [{ code: 'credit_note_refund_nothing_received' }] } });
			expect(books.size).toBe(0);
		});

		describe('in cash out of a cash box (R4-18)', () => {
			const slip = { ledgerId: 'led_till', reference: 'Till 2 slip' };
			const by = (userId: string | null) => ({ id: userId, name: null });
			const cancelInCash = {
				...(cancelWrite(0) as object),
				refund: { how: 'each', payments: [{ paymentId: 'pay_cash', way: { how: 'cash', ...slip } }] },
			} as never;
			const noteInCash = { how: 'by_hand', method: 'cash', ...slip } as const;
			const elsewhere = { response: { issues: [{ code: 'location_out_of_scope' }] } };
			const gariahat = person('adm_gar');
			const [baranagar, administrator] = [person('adm_bar'), person('adm_owner', true)];

			beforeEach(async () => {
				await boxes.saveBox({
					id: 'box_bar',
					name: 'Baranagar day box',
					locationId: 'loc_bar',
					kind: 'day_sheet',
					floatPaise: 200_000,
					countedBy: 'cashier',
					reviewedBy: 'location_manager',
					ledgerId: 'led_till',
					active: true,
					createdAt: NOW.toISOString(),
					updatedAt: NOW.toISOString(),
				});
				await payments.save(payment('pay_cash', 'cash', 5_550));
			});

			it('an order cancelled by somebody of another location: refused, and nothing is written', async () => {
				await orders.create(makeOrder(), null);
				await expect(
					copy().refunds.cancelAndRefund('ord_1', cancelInCash, by('adm_gar'), NOW, gariahat),
				).rejects.toMatchObject(elsewhere);
				expect(await stored()).toMatchObject({ status: 'processing', revision: 0 });
				expect([await allVouchers(), books.size]).toEqual([[], 0]);
				expect((await payments.findById('pay_cash'))?.refundClaimedINR ?? 0).toBe(0);
			});

			it('two people who may, pressing together: cancelled once, one voucher, the cash leaves the box once', async () => {
				await orders.create(makeOrder(), null);
				const pressed = await raceAtOnce(2, (index) => {
					const who = index ? administrator : baranagar;
					return copy().refunds.cancelAndRefund('ord_1', cancelInCash, by(who.userId), NOW, who);
				});
				expect(pressed.filter((result) => result.ok)).toHaveLength(1);
				expect((await allVouchers()).map((v) => [v.how, v.ledgerId, v.amountINR, v.status])).toEqual([
					['cash', 'led_till', 5_550, 'refunded'],
				]);
				expect(books.size).toBe(1);
				expect(await payments.findById('pay_cash')).toMatchObject({
					state: 'refunded',
					refundClaimedINR: 5_550,
				});
			});

			it('a server that stops before the cash is booked: no round books it, a person of the box does', async () => {
				await orders.create(makeOrder(), null);
				const stopped = copy();
				vi.spyOn(stopped.refunds as unknown as { sendAll: () => Promise<never> }, 'sendAll').mockRejectedValue(
					new Error('the server stopped'),
				);
				await expect(
					stopped.refunds.cancelAndRefund('ord_1', cancelInCash, by('adm_bar'), NOW, baranagar),
				).rejects.toThrow('the server stopped');
				const [waiting] = await allVouchers();
				expect(waiting).toMatchObject({ how: 'cash', ledgerId: 'led_till', status: 'to_send' });

				const settings = { get: async () => OrderSettings.parse({}) };
				const round = new RefundReask(vouchers, settings, copy().refunds, {} as never);
				const later = new Date(NOW.getTime() + 24 * 60 * 60_000);
				expect(await round.sweep(later)).toEqual({ asked: 0, answered: 0 });
				expect([(await allVouchers())[0], books.size]).toEqual([waiting, 0]);

				await copy().refunds.retry(waiting!.id, 'adm_bar', later, baranagar);
				expect((await allVouchers()).map((v) => v.status)).toEqual(['refunded']);
				expect(books.size).toBe(1);
			});

			it('a refund still to send: refused to somebody of another location, sent once by two who may', async () => {
				await orders.create(makeOrder(), null);
				const [made] = await copy().refunds.cancelAndRefund(
					'ord_1',
					cancelInCash,
					by('adm_bar'),
					NOW,
					baranagar,
				);
				// As it stands when the server stopped before the cash was booked.
				const waiting = { ...(await vouchers.get(made!.id))!, status: 'to_send' as const, voucherId: null };
				await vouchers.save(waiting, waiting.updatedAt);
				books.clear();
				const send = (who: ReturnType<typeof person>) => copy().refunds.retry(waiting.id, who.userId, NOW, who);
				await expect(send(gariahat)).rejects.toMatchObject(elsewhere);
				expect(await vouchers.get(waiting.id)).toMatchObject({ status: 'to_send' });
				expect(books.size).toBe(0);
				await raceAtOnce(2, (index) => send(index ? administrator : baranagar));
				expect(await vouchers.get(waiting.id)).toMatchObject({ status: 'refunded' });
				expect([...books.keys()]).toEqual([`refundVoucher:${waiting.id}`]);
			});

			it('the system’s own refund has no person and is not stopped', async () => {
				await orders.create(makeOrder(), null);
				const [voucher] = await copy().refunds.cancelAndRefund('ord_1', cancelInCash, by(null), NOW);
				expect(voucher).toMatchObject({ how: 'cash', status: 'refunded' });
				expect(books.size).toBe(1);
			});

			it('a credit note: refused to somebody of another location, paid once when two who may press together', async () => {
				await orders.create(makeOrder({ status: 'delivered' }), null);
				await notes.insert(issued());
				const press = (who: ReturnType<typeof person>) =>
					copy().creditNotes.refund('cn_1', noteInCash, who.userId, NOW, who);
				await expect(press(gariahat)).rejects.toMatchObject(elsewhere);
				expect(await notes.get('cn_1')).toMatchObject({ version: 0, refund: { status: 'due' } });
				expect(books.size).toBe(0);
				const pressed = await raceAtOnce(2, (index) => press(index ? administrator : baranagar));
				expect(pressed.filter((result) => result.ok)).toHaveLength(1);
				expect((await notes.get('cn_1'))?.refund).toMatchObject({ status: 'paid', method: 'cash' });
				expect([...books.keys()]).toEqual(['creditNoteRefund:cn_1']);
			});

			it('a credit note the system pays back by itself is not stopped', async () => {
				await orders.create(makeOrder({ status: 'delivered' }), null);
				await notes.insert(issued());
				expect((await copy().creditNotes.refund('cn_1', noteInCash, null, NOW)).refund?.status).toBe('paid');
			});
		});

		describe('paid back payment by payment', () => {
			const upi = { paymentId: 'pay_upi', way: { how: 'upi', ledgerId: 'led_hdfc', reference: 'UTR-0100' } };
			const online = { paymentId: 'pay_gw', way: { how: 'gateway' } };
			const each = { how: 'each', payments: [upi, online] } as never;
			/** ₹3,700 paid by UPI and ₹1,850 through the gateway: a third of each comes back with the note. */
			const paidTwoWays = async (gatewayPayment: Partial<OrderPayment> = {}) => {
				await orders.create(makeOrder({ status: 'delivered' }), null);
				await payments.save(payment('pay_upi', 'upi', 3_700));
				await payments.save(payment('pay_gw', 'gateway', 1_850, gatewayPayment));
				await notes.insert(issued());
			};
			const claimed = async () =>
				Promise.all(
					['pay_upi', 'pay_gw'].map(async (id) => (await payments.findById(id))?.refundClaimedINR ?? 0),
				);

			it('a gateway that isn’t connected leaves the note as it was, with nothing claimed or asked', async () => {
				await paidTwoWays();
				const before = await notes.get('cn_1');
				const order = await stored();
				await expect(copy([], false).creditNotes.refund('cn_1', each, actor.id, NOW)).rejects.toMatchObject({
					response: { issues: [{ code: 'credit_note_refund_gateway_unavailable' }] },
				});
				expect(await notes.get('cn_1')).toEqual(before);
				expect(await claimed()).toEqual([0, 0]);
				expect((await stored()).revision).toBe(order.revision);
				expect([gateway.asked, books.size]).toEqual([0, 0]);
				// Nothing holds the note: with the gateway back, the same press pays it.
				const paid = await copy().creditNotes.refund('cn_1', each, actor.id, NOW);
				expect(paid.refund).toMatchObject({ status: 'paid', parts: [{ how: 'upi' }, { how: 'gateway' }] });
			});

			it('a share that is more than the payment has left leaves the note as it was, with nothing claimed or asked', async () => {
				await paidTwoWays({ currency: 'USD', amount: 22 });
				// Another note took all but ₹1 of the dollars before payments kept what was claimed of them.
				await notes.insert(
					issued({
						id: 'cn_0',
						number: 'CN/26-27/000000',
						status: 'cancelled',
						refund: { status: 'paid', method: 'gateway', paymentId: 'pay_gw', currency: 'USD', amount: 21 },
					}),
				);
				const before = await notes.get('cn_1');
				await expect(copy().creditNotes.refund('cn_1', each, actor.id, NOW)).rejects.toMatchObject({
					response: { issues: [{ code: 'credit_note_refund_more_than_payment' }] },
				});
				expect(await notes.get('cn_1')).toEqual(before);
				expect(await claimed()).toEqual([0, 0]);
				expect([gateway.asked, books.size]).toEqual([0, 0]);
			});

			it('a part the gateway itself refuses stays being sent with its claims, until it is pressed again', async () => {
				await paidTwoWays();
				gateway.outcome = 'refused';
				await expect(copy().creditNotes.refund('cn_1', each, actor.id, NOW)).rejects.toThrow(
					'credit_note_refund_refused',
				);
				expect((await notes.get('cn_1'))?.refund).toMatchObject({
					status: 'due',
					sending: {
						by: actor.id,
						write: each,
						claims: [
							{ paymentId: 'pay_upi', paise: 123_333, gatewayReference: null },
							{ paymentId: 'pay_gw', paise: 61_667, gatewayReference: expect.stringMatching(/^CN2/) },
						],
					},
				});
				expect(await claimed()).toEqual([1_233.33, 616.67]);
				expect(books.size).toBe(0);
				gateway.outcome = 'accepted';
				const paid = await copy().creditNotes.refund('cn_1', each, actor.id, NOW);
				expect(paid.refund).toMatchObject({ status: 'paid', parts: [{ how: 'upi' }, { how: 'gateway' }] });
				expect(paid.refund?.sending ?? null).toBeNull();
				expect(await claimed()).toEqual([1_233.33, 616.67]);
				expect([gateway.asked, paidBack(), books.size]).toEqual([2, 616.67, 2]);
			});

			const byHand = {
				how: 'by_hand',
				method: 'bank_transfer',
				ledgerId: 'led_hdfc',
				reference: 'NEFT0003',
			} as const;
			const upiAgain = (ledgerId: string) =>
				({
					how: 'each',
					payments: [{ paymentId: 'pay_upi', way: { how: 'upi', ledgerId, reference: 'UTR-0200' } }, online],
				}) as never;
			/** Refund now pressed once with no good answer from the gateway: the note is being sent, both parts claimed. */
			const started = async (outcome: 'lost' | 'silent') => {
				await paidTwoWays();
				gateway.outcome = outcome;
				await expect(copy().creditNotes.refund('cn_1', each, actor.id, NOW)).rejects.toThrow('no answer');
				gateway.outcome = 'accepted';
				expect(await claimed()).toEqual([1_233.33, 616.67]);
				return (await notes.get('cn_1')) as CreditNote;
			};

			it('a new request that is refused leaves the refund started earlier as it was: the gateway had made its part', async () => {
				const before = await started('lost');
				await expect(
					copy().creditNotes.refund('cn_1', upiAgain('led_none'), actor.id, NOW),
				).rejects.toMatchObject({ response: { issues: [{ code: 'refund_needs_cash_or_bank' }] } });
				expect(await notes.get('cn_1')).toEqual(before);
				expect(before.refund?.sending?.claims).toHaveLength(2);
				expect(await claimed()).toEqual([1_233.33, 616.67]);
				// The bank named right, the gateway's part as it was: it is paid, and the gateway refunded once.
				const paid = await copy().creditNotes.refund('cn_1', upiAgain('led_hdfc'), actor.id, NOW);
				expect(paid.refund).toMatchObject({
					status: 'paid',
					parts: [{ reference: 'UTR-0200' }, { how: 'gateway', reference: expect.stringMatching(/^CN2/) }],
				});
				expect(paid.refund?.sending ?? null).toBeNull();
				expect(await claimed()).toEqual([1_233.33, 616.67]);
				expect(paidBack()).toBe(616.67);
			});

			it('a part the gateway has refunded is never sent again another way or for another amount', async () => {
				const before = await started('lost');
				for (const write of [{ how: 'gateway' } as const, byHand])
					await expect(copy().creditNotes.refund('cn_1', write, actor.id, NOW)).rejects.toMatchObject({
						response: { issues: [{ code: 'credit_note_refund_gateway_refunded' }] },
					});
				expect(await notes.get('cn_1')).toEqual(before);
				expect(await claimed()).toEqual([1_233.33, 616.67]);
				expect([gateway.asked, paidBack(), books.size]).toEqual([1, 616.67, 0]);
			});

			it('gives way when the gateway made none of it: the claims move to the new refund', async () => {
				await started('silent');
				const paid = await copy().creditNotes.refund('cn_1', { how: 'gateway' }, actor.id, NOW);
				expect(paid.refund).toMatchObject({ status: 'paid', method: 'gateway', amount: 1_850 });
				expect(paid.refund?.sending ?? null).toBeNull();
				expect(await claimed()).toEqual([0, 1_850]);
				expect(paidBack()).toBe(1_850);
			});

			it('gives way to money paid by hand, which claims no payment', async () => {
				await started('silent');
				const paid = await copy().creditNotes.refund('cn_1', byHand, actor.id, NOW);
				expect(paid.refund).toMatchObject({ status: 'paid', method: 'bank_transfer', claims: [] });
				expect(paid.refund?.sending ?? null).toBeNull();
				expect(await claimed()).toEqual([0, 0]);
				expect(paidBack()).toBe(0);
			});

			it('gives way when all that is left stays on the business account', async () => {
				await started('silent');
				// Since then the order's payments were corrected: all of it was a set-off.
				for (const id of ['pay_upi', 'pay_gw'])
					await payments.save({ ...(await payments.findById(id))!, state: 'void' });
				await payments.save(payment('pay_so', 'setOff', 5_550));
				const kept = await copy().creditNotes.refund('cn_1', upiAgain('led_hdfc'), actor.id, NOW);
				expect(kept.refund).toMatchObject({ status: 'kept', method: 'set_off', setOffINR: 1_850 });
				expect(kept.refund?.sending ?? null).toBeNull();
				expect(await claimed()).toEqual([0, 0]);
			});
		});
	});
});
