import {
	CreditNoteModel,
	InventoryCostLayerModel,
	LedgerEntryModel,
	MongoAdminOrderRepository,
	MongoCashRepository,
	MongoCreditNoteRepository,
	MongoInventoryCostLayerRepository,
	MongoLedgerRepository,
	MongoOrderPaymentRepository,
	MongoRefundVoucherRepository,
	MongoStockHoldRepository,
	MongoStockOutNoteRepository,
	MongoTaxInvoiceRepository,
	MongoTransactionManager,
	OrderModel,
	PaymentModel,
	RefundVoucherModel,
	StockHoldModel,
	StockOutNoteModel,
	TaxInvoiceModel,
	INVOICED_LINE_KEY,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	invoicedLineKeyStep,
} from '@saha-textile/adapters-db-mongo';
import {
	type CreditNote,
	LedgerEntry,
	Order,
	type OrderPayment,
	OrderSettings,
	type StockOutNote,
	TaxInvoice,
} from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL, splitTax } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { PieceHolds } from '../src/admin-orders/piece-holds';
import { AccountHoldService } from '../src/invoicing/account-hold.service';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { ReturnsService } from '../src/returns/returns.service';
import { NoteInvoiceService } from '../src/stock-out-notes/note-invoice.service';

/**
 * The Order to Invoice fixes raced on the real replica set (audit verdict, 23 Dec 2026: OS-03, OS-04, OS-05, OS-06,
 * OS-09). Each "copy" is its own set of services over the same test database, started together outside any session.
 * Orders, payments, refund vouchers, credit notes, tax invoices, stock-out notes, stock holds, cost layers and the
 * business account are the real Mongo repositories with their real indexes and transactions, so what a losing copy
 * wrote is really undone; only the gateway, the books and the stock counters are stand-ins.
 *
 * A double press, a retry and two API copies each end in exactly one outcome:
 * - two invoices for one order line: one is saved, the other is refused by the database's own key;
 * - the key's release step lists a line already on two invoices and builds the key only once there is none;
 * - "Close the note: nothing can go" pressed twice: one close, each piece held once, the money held is the rule's;
 * - an order on account: the hold is let go of once, and an invoice charges the account once;
 * - Cancel and refund of an invoiced order pressed twice: one cancel, one credit note, the goods back in stock once at
 *   their recorded cost, and no refund voucher for money the note already carries;
 * - Cancel pieces still waiting, for a piece its invoice sold, pressed twice: one credit note, one piece back.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/o2i-races-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_o2i_races';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-23T07:00:00.000Z');
const actor = { id: 'adm_1', name: 'Owner' };
const OWNER = { userId: 'adm_1', permissions: ['order.check', 'order.invoice'] } as never;
const address = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
};
/** Sarees at ₹2,100 each, 5% GST inside the State. */
const line = (lineId: string, quantity: number, extra: object = {}) => ({
	lineId,
	productId: `p_${lineId}`,
	variationId: `v_${lineId}`,
	title: { en: 'Cream Kalamkari Print Saree' },
	sku: `ST-${lineId}`,
	quantity,
	unitPriceINR: 2_100,
	unitPricePaid: 2_100,
	lineTotalINR: 2_100 * quantity,
	lineTotalPaid: 2_100 * quantity,
	held: true,
	...extra,
});
const makeOrder = (lines: ReturnType<typeof line>[], shippingINR: number, over: Record<string, unknown> = {}) => {
	const goods = lines.reduce((sum, row) => sum + row.lineTotalINR, 0);
	return Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000071',
		currency: 'INR',
		lines,
		subtotalINR: goods,
		subtotalPaid: goods,
		totalINR: goods + shippingINR,
		totalPaid: goods + shippingINR,
		status: 'processing',
		paymentStatus: 'paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
		addresses: { billing: address, delivery: address },
		shipsFromLocationId: 'loc_bar',
		balance: {
			goodsINR: goods,
			couponINR: 0,
			shippingINR,
			totalINR: goods + shippingINR,
			paidINR: goods + shippingINR,
			dueINR: 0,
			paidAheadINR: 0,
		},
		createdAt: '2026-12-20T05:00:00.000Z',
		...over,
	});
};
const payment = (amountINR: number): OrderPayment =>
	({
		id: 'pay_gw',
		orderId: 'ord_1',
		method: 'gateway',
		state: 'received',
		amountINR,
		currency: 'INR',
		amount: amountINR,
		reference: 'REF-pay_gw',
		gateway: { id: 'ccavenue', attemptId: 'att_1', reference: '110000001027', requestId: null },
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: '2026-12-20',
		receiptNumber: 'RC/26-27/000071',
		note: null,
		proofMediaId: null,
		recordedBy: 'adm_1',
		recordedAt: '2026-12-20T05:00:00.000Z',
	}) as OrderPayment;
/** A tax invoice for some pieces of some lines, with a delivery charge, as the stock-out note's invoice makes it. */
const invoice = (id: string, pieces: Record<string, number>, deliveryINR: number, over: object = {}) => {
	const lines = Object.entries(pieces).map(([lineId, quantity]) => ({
		lineId,
		sku: `ST-${lineId}`,
		title: 'Cream Kalamkari Print Saree',
		hsn: '5407',
		quantity,
		unit: 'PCS',
		unitPriceINR: 2_100,
		ratePercent: 5,
		...splitTax(2_100 * quantity, 5, false),
	}));
	const delivery = deliveryINR ? [splitTax(deliveryINR, 5, false)] : [];
	const sum = (field: 'taxableINR' | 'cgstINR' | 'sgstINR') =>
		Math.round([...lines, ...delivery].reduce((total, row) => total + row[field] * 100, 0)) / 100;
	return TaxInvoice.parse({
		id,
		number: `TI/26-27/${id.slice(-6).padStart(6, '0')}`,
		date: '2026-12-22',
		gstRegistrationId: 'gst_wb',
		gstin: '19AAAAA0000A1Z5',
		locationId: 'loc_bar',
		orderId: 'ord_1',
		orderNumber: 'ST-2612-000071',
		shipmentId: null,
		seller: { name: 'Saha Textile', gstin: '19AAAAA0000A1Z5', address: 'Barasat', stateCode: '19' },
		buyer: { name: 'Priya Sharma', gstin: null, address: 'Kolkata', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		lines,
		shippingINR: deliveryINR,
		taxableINR: sum('taxableINR'),
		cgstINR: sum('cgstINR'),
		sgstINR: sum('sgstINR'),
		igstINR: 0,
		roundOffINR: 0,
		totalINR: lines.reduce((total, row) => total + row.totalINR, 0) + deliveryINR,
		voucherId: 'jv_ti',
		createdBy: 'adm_1',
		createdAt: '2026-12-22T06:00:00.000Z',
		...over,
	});
};
const note = (locationId: string, rows: Array<Record<string, unknown>>, over: Partial<StockOutNote> = {}) =>
	({
		id: `sn_${locationId}`,
		number: `SN/26-27/00000${locationId === 'loc_bar' ? 1 : 2}`,
		orderId: 'ord_1',
		orderNumber: 'ST-2612-000071',
		locationId,
		status: 'open',
		rows: rows.map((row) => ({
			quantity: 1,
			check: 'cant_go',
			reason: 'damaged',
			comment: 'Tear near border',
			photoAssetIds: [],
			outcome: 'leave_out',
			checkedBy: 'adm_1',
			checkedAt: '2026-12-23T06:30:00.000Z',
			...row,
		})),
		printedAt: null,
		printedBy: null,
		invoiceId: null,
		createdAt: '2026-12-23T06:00:00.000Z',
		createdBy: 'adm_1',
		updatedAt: '2026-12-23T06:30:00.000Z',
		revision: 0,
		...over,
	}) as StockOutNote;

describe.skipIf(!hasMongoEnv())('Order to Invoice, raced by two API copies on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const vouchers = new MongoRefundVoucherRepository();
	const creditNotes = new MongoCreditNoteRepository();
	const invoices = new MongoTaxInvoiceRepository();
	const notes = new MongoStockOutNoteRepository();
	const holds = new MongoStockHoldRepository();
	const layers = new MongoInventoryCostLayerRepository();
	const account = new MongoLedgerRepository();
	const models = [
		OrderModel,
		PaymentModel,
		RefundVoucherModel,
		CreditNoteModel,
		TaxInvoiceModel,
		StockOutNoteModel,
		StockHoldModel,
		InventoryCostLayerModel,
		LedgerEntryModel,
	] as unknown as Array<{ deleteMany(filter: object): Promise<unknown>; syncIndexes(): Promise<unknown> }>;

	let books: Map<string, unknown>;
	let numbers: number;
	let shipments: unknown[];

	/** One API copy: its own services on the shared database. */
	function copy() {
		const tx = new MongoTransactionManager();
		const accountHold = new AccountHoldService(
			account,
			{ findById: async () => ({ roles: { customer: { creditDays: 30 } } }) } as never,
			orders,
			payments,
			vouchers,
			{ listForOrder: async () => [] },
			new MongoCashRepository(),
		);
		const orderStock = { release: async () => undefined, sell: async () => new Map<string, number>() };
		const stock = {
			move: async () => undefined,
			consumeLayer: async () => undefined,
			locationStock: async () => [],
		};
		const pieceHolds = new PieceHolds(stock as never, holds, orderStock as never);
		const ledger = {
			// The books keep one entry per key, as the ledger's own idempotency key does.
			post: async (entry: { idempotencyKey: string }) => {
				if (!books.has(entry.idempotencyKey)) books.set(entry.idempotencyKey, entry);
				return { id: `jv_${entry.idempotencyKey}`, number: 'JV/1' };
			},
			ensureRoleLedger: async () => 'led_role',
			chart: async () => ({ ledgers: [], groups: [] }),
		};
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
			orderStock,
			null,
			null,
			null,
			// Tax invoices are on.
			{ enabled: async () => true },
			...Array<null>(6).fill(null),
			invoices,
			...Array<null>(6).fill(null),
			vouchers,
			notes,
			null,
			null,
			creditNotes,
			pieceHolds,
			accountHold,
		];
		const admin = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(
			...adminArgs,
		);
		const returnsArgs: unknown[] = [
			orders,
			{ listByOrder: async () => shipments },
			invoices,
			{ get: async () => null, listForOrder: async () => [], save: async () => undefined },
			creditNotes,
			{ listForOrder: async () => [] },
			stock,
			layers,
			holds,
			{ listForProduct: async () => [] },
			{ get: async () => ({}) },
			{ list: async () => [] },
			{ list: async () => [] },
			{ append: async () => undefined },
			tx,
			{ issue: async () => `CN/26-27/${String(++numbers).padStart(6, '0')}` },
			ledger,
			payments,
			account,
			vouchers,
			null,
			null,
			null,
			null,
			null,
			null,
			notes,
			admin,
			{ takeBack: async () => undefined, restore: async () => undefined },
		];
		const returns = new (ReturnsService as unknown as new (...parts: unknown[]) => ReturnsService)(...returnsArgs);
		// The s.34 deadline comes from installed rule data; here it is simply a day well ahead.
		vi.spyOn(returns as unknown as { noteDeadline: () => Promise<string> }, 'noteDeadline').mockResolvedValue(
			'2027-11-30',
		);
		const refunds = new RefundVouchersService(
			admin,
			orders,
			payments,
			invoices,
			vouchers,
			{ list: async () => [{ id: 'loc_bar' }] } as never,
			{ inr: null, paypal: null } as never,
			tx,
			{ issue: async () => `RF/26-27/${String(++numbers).padStart(6, '0')}` } as never,
			ledger as never,
			{ append: async () => undefined } as never,
			returns,
		);
		const noteInvoice = new NoteInvoiceService(
			notes,
			orders,
			stock as never,
			tx,
			orderStock as never,
			pieceHolds,
			{ listForOrder: (orderId: string) => invoices.listForOrder(orderId) } as never,
			{ scope: async () => ({ all: true, ids: [] }) } as never,
			admin,
			accountHold,
		);
		return { admin, refunds, returns, noteInvoice, accountHold, tx };
	}

	const stored = async () => (await orders.findById('ord_1')) as Order;
	const allNotes = async () => (await creditNotes.listForOrder('ord_1')) as CreditNote[];
	const accountRows = async () =>
		(await account.forDocument('ord_1')).map((row) => [row.id, row.kind, row.amountINR] as const);

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		await TaxInvoiceModel.collection.dropIndex(INVOICED_LINE_KEY.name).catch(() => undefined);
		books = new Map();
		numbers = 0;
		shipments = [];
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('OS-05: the key lists a line already on two invoices, is built once there is none, and then refuses a second invoice', async () => {
		await invoices.insert(invoice('ti_000001', { a: 2 }, 100));
		await invoices.insert(invoice('ti_000002', { a: 1, b: 1 }, 0));
		const step = invoicedLineKeyStep(() => NOW);
		expect((await step.needed()).needed).toBe(true);
		const waiting = await step.run();
		expect(waiting).toContain('1 order line is on more than one tax invoice');
		expect(waiting).toContain('ST-2612-000071 line a: TI/26-27/000001, TI/26-27/000002');
		// The accountant cancels the extra invoice: the key is built, and stays.
		await TaxInvoiceModel.updateOne({ _id: 'ti_000002' }, { $set: { status: 'cancelled' } });
		expect(await step.run()).toBe('built: no order line is on more than one issued tax invoice');
		expect((await step.needed()).needed).toBe(false);
		// Two copies now invoice line b at the same moment: exactly one invoice is saved.
		const results = await raceAtOnce(2, (index) => invoices.insert(invoice(`ti_00001${index}`, { b: 1 }, 0)));
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const lost = results.find((result) => !result.ok) as { error: Error };
		expect(lost.error.message).toBe('tax_invoice_line_taken');
		expect(await TaxInvoiceModel.countDocuments({ orderId: 'ord_1', status: 'issued', 'lines.lineId': 'b' })).toBe(
			1,
		);
		// A cancelled invoice no longer holds its line: line a's first invoice still stands alone.
		expect(await TaxInvoiceModel.countDocuments({ orderId: 'ord_1', status: 'issued', 'lines.lineId': 'a' })).toBe(
			1,
		);
	});

	it('OS-06: "Close the note: nothing can go" pressed twice at once closes once, holds the piece once, and holds the rule’s money', async () => {
		// Two places: Barasat's two sarees are invoiced (₹4,200 + ₹100 delivery); Madhyamgram's one saree is torn.
		await orders.create(
			makeOrder(
				[line('a', 2, { held: false, unitCostINR: 900 }), line('b', 1, { fromLocationId: 'loc_mad' })],
				100,
			),
			null,
		);
		await payments.save(payment(6_400));
		await invoices.insert(invoice('ti_000001', { a: 2 }, 100));
		await notes.insert(note('loc_mad', [{ rowId: 'b~1', lineId: 'b', variantId: 'v_b' }]));
		const results = await raceAtOnce(2, () =>
			copy().noteInvoice.close('ord_1', 'sn_loc_mad', { revision: 0 }, OWNER, NOW),
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect((await notes.get('sn_loc_mad'))?.status).toBe('closed');
		// The torn saree is held once, as marked (the losing copy's hold was undone with its transaction).
		const held = await StockHoldModel.find({}).lean();
		expect(held.map((hold) => [hold.variantId, hold.quantity, hold.reason, hold.locationId])).toEqual([
			['v_b', 1, 'damaged', 'loc_mad'],
		]);
		const order = await stored();
		expect(order.status).toBe('packed');
		expect(order.lines.find((row) => row.lineId === 'b')?.leftOut).toHaveLength(1);
		// Paid ₹6,400; worth ₹4,300 without the torn saree; ₹2,100 is held for the buyer, by the rule.
		expect(order.moneyLeft).toMatchObject({ amountINR: 2_100, settledAt: null });
		expect(order.balance).toMatchObject({ paidINR: 6_400, leftOutINR: 2_100, heldINR: 2_100, dueINR: 0 });
		// Pressed again afterwards: refused, nothing more is held.
		await expect(copy().noteInvoice.close('ord_1', 'sn_loc_mad', { revision: 1 }, OWNER, NOW)).rejects.toThrow();
		expect(await StockHoldModel.countDocuments({})).toBe(1);
	});

	it('OS-06, OS-09: one place, every piece fails, on account: nothing is held, and the account lets go of the whole order once', async () => {
		await orders.create(
			makeOrder([line('a', 2)], 100, {
				placedWith: 'onAccount',
				paymentStatus: 'on_account',
				buyer: { kind: 'business', businessId: 'biz_1', name: 'Rang Mahal Textiles' },
				balance: {
					goodsINR: 4_200,
					couponINR: 0,
					shippingINR: 100,
					totalINR: 4_300,
					paidINR: 0,
					dueINR: 4_300,
					paidAheadINR: 0,
				},
			}),
			null,
		);
		await account.append(
			LedgerEntry.parse({
				id: 'led_order',
				businessId: 'biz_1',
				side: 'receivable',
				kind: 'orderOnAccount',
				amountINR: 4_300,
				documentType: 'order',
				documentId: 'ord_1',
				documentNumber: 'ST-2612-000071',
				at: '2026-12-20T05:00:00.000Z',
				by: 'adm_1',
			}),
		);
		await notes.insert(
			note('loc_bar', [
				{ rowId: 'a~1', lineId: 'a', variantId: 'v_a' },
				{ rowId: 'a~2', lineId: 'a', variantId: 'v_a', reason: 'missing' },
			]),
		);
		const results = await raceAtOnce(2, () =>
			copy().noteInvoice.close('ord_1', 'sn_loc_bar', { revision: 0 }, OWNER, NOW),
		);
		const won = results.filter((result) => result.ok);
		expect(won).toHaveLength(1);
		expect((won[0] as { value: { nothingToSend: boolean } }).value.nothingToSend).toBe(true);
		const order = await stored();
		// Nothing can go anywhere: the order waits for Cancel and refund, with no money shown as held.
		expect(order.status).toBe('processing');
		expect(order.moneyLeft ?? null).toBeNull();
		// The business owed ₹4,300 for the order; nothing will be invoiced, so the hold is let go of, once.
		expect(await accountRows()).toEqual([
			['led_order', 'orderOnAccount', 4_300],
			['led_hold_rest_ord_1', 'orderHoldRelease', -4_300],
		]);
		expect(await account.balance('biz_1', 'receivable')).toBe(0);
		expect(await StockHoldModel.countDocuments({})).toBe(2);
	});

	it('OS-09: an invoice charges the account once and lets go of the hold once, however often its step runs', async () => {
		const order = makeOrder([line('a', 2), line('b', 1)], 0, {
			placedWith: 'onAccount',
			buyer: { kind: 'business', businessId: 'biz_1', name: 'Rang Mahal Textiles' },
		});
		await account.append(
			LedgerEntry.parse({
				id: 'led_order',
				businessId: 'biz_1',
				side: 'receivable',
				kind: 'orderOnAccount',
				amountINR: 6_300,
				documentType: 'order',
				documentId: 'ord_1',
				documentNumber: 'ST-2612-000071',
				at: '2026-12-20T05:00:00.000Z',
				by: 'adm_1',
			}),
		);
		// The one invoice bills 2 sarees (₹4,200); the third was left out, so every piece is decided.
		const bill = invoice('ti_000001', { a: 2 }, 0);
		const run = () => {
			const { accountHold, tx } = copy();
			return tx.withTransaction((context) =>
				accountHold.invoiced(order, bill, true, 'adm_1', NOW.toISOString(), context),
			);
		};
		const results = await raceAtOnce(2, run);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		// A retry afterwards is refused by the rows' own ids, and changes nothing.
		await expect(run()).rejects.toThrow();
		expect(await accountRows()).toEqual([
			['led_order', 'orderOnAccount', 6_300],
			['led_hold_ti_000001', 'orderHoldRelease', -6_300],
		]);
		const charge = await account.forDocument('ti_000001');
		expect(charge.map((row) => [row.id, row.kind, row.amountINR, row.dueOn])).toEqual([
			['led_inv_ti_000001', 'invoice', 4_200, '2027-01-21'],
		]);
		// The business owes the invoice, ₹4,200: not the order's ₹6,300.
		expect(await account.balance('biz_1', 'receivable')).toBe(4_200);
	});

	it('OS-04: Cancel and refund of an invoiced order pressed twice at once: one cancel, one credit note, the goods back once at cost', async () => {
		await orders.create(
			makeOrder([line('a', 2, { held: false, unitCostINR: 900 })], 100, { status: 'packed' }),
			null,
		);
		await payments.save(payment(4_300));
		await invoices.insert(invoice('ti_000001', { a: 2 }, 100));
		const cancel = () =>
			copy().refunds.cancelAndRefund(
				'ord_1',
				{
					comment: null,
					cancel: { reason: 'customerAsked', note: null },
					revision: 0,
					refund: { how: 'gateway' },
				} as never,
				actor,
				NOW,
			);
		const results = await raceAtOnce(2, cancel);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const order = await stored();
		expect(order.status).toBe('cancelled');
		// One "not sent" credit note for the whole invoice, issued, its refund due.
		const made = await allNotes();
		expect(made.map((n) => [n.kind, n.status, n.totalINR, n.refund?.status, n.invoiceId])).toEqual([
			['not_sent', 'issued', 4_300, 'due', 'ti_000001'],
		]);
		expect(made[0]?.lines.map((l) => [l.lineId, l.quantity, l.totalINR, l.outcome, l.unitCostINR])).toEqual([
			['a', 2, 4_200, 'restock', 900],
			['delivery', 1, 100, null, null],
		]);
		// The two sarees are back in stock once, at the ₹900 the invoice recorded (the losing copy's layer was undone).
		const back = await InventoryCostLayerModel.find({}).lean();
		expect(
			back.map((layer) => [layer.variantId, layer.quantityRemaining, layer.unitCostINR, layer.sourceType]),
		).toEqual([['v_a', 2, 900, 'return_restock']]);
		// All ₹4,300 is on the note, on its way back; no refund voucher is made beside it, and nothing is due.
		expect(await vouchers.listForOrder('ord_1')).toEqual([]);
		expect(order.balance).toMatchObject({ paidINR: 4_300, onItsWayINR: 4_300, dueINR: 0, paidAheadINR: 0 });
		// Pressed again afterwards: refused, and no second note.
		await expect(cancel()).rejects.toThrow();
		expect(await CreditNoteModel.countDocuments({})).toBe(1);
	});

	it('OS-04, OS-09: an invoiced order on credit, nothing paid yet, is cancelled with its credit note and the account ends at nought', async () => {
		await orders.create(
			makeOrder([line('a', 2, { held: false, unitCostINR: 900 })], 100, {
				status: 'packed',
				placedWith: 'onAccount',
				paymentStatus: 'on_account',
				buyer: { kind: 'business', businessId: 'biz_1', name: 'Rang Mahal Textiles' },
				balance: {
					goodsINR: 4_200,
					couponINR: 0,
					shippingINR: 100,
					totalINR: 4_300,
					paidINR: 0,
					dueINR: 4_300,
					paidAheadINR: 0,
				},
			}),
			null,
		);
		const bill = invoice('ti_000001', { a: 2 }, 100);
		await invoices.insert(bill);
		// As the invoice left the account: the order's hold let go of, the invoice charged.
		for (const row of [
			{ id: 'led_order', kind: 'orderOnAccount', amountINR: 4_300, documentType: 'order', documentId: 'ord_1' },
			{
				id: 'led_hold_ti_000001',
				kind: 'orderHoldRelease',
				amountINR: -4_300,
				documentType: 'order',
				documentId: 'ord_1',
			},
			{
				id: 'led_inv_ti_000001',
				kind: 'invoice',
				amountINR: 4_300,
				documentType: 'taxInvoice',
				documentId: 'ti_000001',
			},
		])
			await account.append(
				LedgerEntry.parse({
					...row,
					businessId: 'biz_1',
					side: 'receivable',
					documentNumber: 'x',
					at: '2026-12-22T06:00:00.000Z',
					by: 'adm_1',
				}),
			);
		expect(await account.balance('biz_1', 'receivable')).toBe(4_300);
		const cancel = () =>
			copy().refunds.cancelAndRefund(
				'ord_1',
				{
					comment: null,
					cancel: { reason: 'customerAsked', note: null },
					revision: 0,
					refund: { how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'NEFT-1', paidOn: '2026-12-23' },
				} as never,
				actor,
				NOW,
			);
		const results = await raceAtOnce(2, cancel);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect((await stored()).status).toBe('cancelled');
		// One credit note for the whole invoice, kept on the account: nothing was paid, so nothing is refunded.
		const made = await allNotes();
		expect(made.map((n) => [n.kind, n.status, n.totalINR, n.refund?.status])).toEqual([
			['not_sent', 'issued', 4_300, 'kept'],
		]);
		expect(await vouchers.listForOrder('ord_1')).toEqual([]);
		// The business owed the invoice's ₹4,300; the note takes it off, once.
		expect(await account.balance('biz_1', 'receivable')).toBe(0);
		expect((await stored()).balance).toMatchObject({ paidINR: 0, dueINR: 0, paidAheadINR: 0 });
	});

	it('OS-03: Cancel pieces still waiting, for a piece its invoice sold, pressed twice at once: one credit note, one piece back', async () => {
		// 2 sarees invoiced (₹4,200 + ₹100 delivery); the first left in parcel 1, the second still waits.
		await orders.create(
			makeOrder([line('a', 2, { held: false, unitCostINR: 900 })], 100, { status: 'shipped' }),
			null,
		);
		await payments.save(payment(4_300));
		await invoices.insert(invoice('ti_000001', { a: 2 }, 100, { shipmentId: 'shp_1' }));
		shipments = [
			{
				id: 'shp_1',
				orderId: 'ord_1',
				number: 'ST-2612-000071/P1',
				lineIds: ['a'],
				pieces: [{ lineId: 'a', quantity: 1 }],
				status: 'shipped',
				deliveredOn: null,
				extraDeliveryINR: 0,
				extraBilledBy: null,
				challans: [],
			},
		];
		const cancel = () =>
			copy().refunds.cancelWaitingPieces(
				'ord_1',
				{
					pieces: [{ lineId: 'a', quantity: 1 }],
					cancel: { reason: 'customerAsked', note: null },
					comment: null,
					revision: 0,
					refund: { how: 'gateway' },
				} as never,
				actor,
				NOW,
			);
		const results = await raceAtOnce(2, cancel);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const made = await allNotes();
		expect(made.map((n) => [n.kind, n.status, n.totalINR, n.refund?.status])).toEqual([
			['not_sent', 'issued', 2_100, 'due'],
		]);
		expect(made[0]?.lines.map((l) => [l.lineId, l.quantity, l.piecesCancelled, l.outcome, l.delivery])).toEqual([
			['a', 1, 1, 'restock', false],
		]);
		// One saree back in stock at its recorded cost; Cost of goods sold gives the same ₹900 back in the note's posting.
		const back = await InventoryCostLayerModel.find({}).lean();
		expect(back.map((layer) => [layer.variantId, layer.quantityRemaining, layer.unitCostINR])).toEqual([
			['v_a', 1, 900],
		]);
		const order = await stored();
		expect(order.lines.map((row) => [row.lineId, row.quantity, row.lineTotalINR])).toEqual([['a', 1, 2_100]]);
		// Paid ₹4,300; worth ₹2,200 now (one saree and the delivery); ₹2,100 is on the note; nothing is refunded twice.
		expect(order.balance).toMatchObject({
			paidINR: 4_300,
			totalINR: 2_200,
			onItsWayINR: 2_100,
			dueINR: 0,
			paidAheadINR: 0,
		});
		expect(await vouchers.listForOrder('ord_1')).toEqual([]);
	});
});
