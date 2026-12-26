import {
	CreditNoteModel,
	MongoAdminOrderRepository,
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
import { CreditNote, Order, type OrderPayment, OrderSettings, TaxInvoice } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL, StockMovementRefusedError } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { ReturnsService } from '../src/returns/returns.service';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_credit_note_money';

/**
 * What credit notes really gave back, on the real replica set: the orders, payments and credit notes are the Mongo
 * repositories with their transactions, the order money rule is the service's own, and the books, the business account
 * and the wallet are counted stand-ins, so every rupee that moves is seen.
 *
 * One order of ₹14,040 (three pieces of ₹4,680) of which ₹12,040 was received.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/credit-note-money-replica-set.test.ts
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-24T05:00:00.000Z');
const address = {
	fullName: 'Ananya Das',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
};
const line = (lineId: string) => ({
	lineId,
	productId: `p_${lineId}`,
	title: { en: 'Banarasi Silk Saree' },
	sku: `BAN-${lineId}`,
	quantity: 1,
	unitPriceINR: 4_680,
	unitPricePaid: 4_680,
	lineTotalINR: 4_680,
	lineTotalPaid: 4_680,
});
const makeOrder = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000101',
		currency: 'INR',
		lines: [line('a'), line('b'), line('c')],
		subtotalINR: 14_040,
		subtotalPaid: 14_040,
		totalINR: 14_040,
		totalPaid: 14_040,
		status: 'delivered',
		paymentStatus: 'part_paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
		addresses: { billing: address, delivery: address },
		shipsFromLocationId: 'loc_bar',
		balance: {
			goodsINR: 14_040,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 14_040,
			paidINR: 12_040,
			dueINR: 2_000,
			paidAheadINR: 0,
		},
		createdAt: '2026-12-20T05:00:00.000Z',
		...over,
	});
const payment = (id: string, amountINR: number, over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id,
		orderId: 'ord_1',
		method: 'bankTransfer',
		state: 'received',
		amountINR,
		currency: 'INR',
		amount: amountINR,
		reference: `REF-${id}`,
		gateway: null,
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
const INVOICE = TaxInvoice.parse({
	id: 'ti_1',
	number: 'TI/26-27/000145',
	date: '2026-12-21',
	gstRegistrationId: 'reg_wb',
	gstin: '19DBYPS6736R1ZZ',
	locationId: 'loc_bar',
	orderId: 'ord_1',
	orderNumber: 'ST-2612-000101',
	shipmentId: 'shp_1',
	seller: { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Barasat', stateCode: '19' },
	buyer: { name: 'Ananya Das', gstin: null, address: 'Kolkata', stateCode: '19' },
	placeOfSupply: '19',
	interState: false,
	lines: ['a', 'b', 'c'].map((lineId) => ({
		lineId,
		sku: `BAN-${lineId}`,
		title: 'Banarasi Silk Saree',
		hsn: '5007',
		quantity: 1,
		unitPriceINR: 4_680,
		ratePercent: 5,
		taxableINR: 4_457.14,
		cgstINR: 111.43,
		sgstINR: 111.43,
		totalINR: 4_680,
	})),
	shippingINR: 0,
	taxableINR: 13_371.42,
	cgstINR: 334.29,
	sgstINR: 334.29,
	igstINR: 0,
	roundOffINR: 0,
	totalINR: 14_040,
	createdAt: '2026-12-21T10:00:00.000Z',
});
/** An issued credit note for one piece, its refund due. */
const noteFor = (id: string, lineId: string, over: Record<string, unknown> = {}) =>
	CreditNote.parse({
		id,
		number: `CN/26-27/${id}`,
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
		orderNumber: 'ST-2612-000101',
		buyer: { name: 'Ananya Das', gstin: null, address: 'Kolkata', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		reason: 'Damaged on arrival',
		refundTo: 'original_payment',
		lines: [
			{
				lineId,
				sku: `BAN-${lineId}`,
				title: 'Banarasi Silk Saree',
				hsn: '5007',
				quantity: 1,
				unitPriceINR: 4_680,
				ratePercent: 5,
				taxableINR: 4_457.14,
				cgstINR: 111.43,
				sgstINR: 111.43,
				totalINR: 4_680,
			},
		],
		taxableINR: 4_457.14,
		cgstINR: 111.43,
		sgstINR: 111.43,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 4_680,
		deadline: '2027-11-30',
		refund: { status: 'due' },
		createdAt: '2026-12-23T05:00:00.000Z',
		issuedAt: '2026-12-23T05:00:00.000Z',
		...over,
	});
const byHand = (reference: string) =>
	({ how: 'by_hand', method: 'bank_transfer', ledgerId: 'led_hdfc', reference }) as const;

type Line = { ledger: { role?: string; id?: string }; debitPaise?: number; creditPaise?: number };
type Entry = { idempotencyKey: string; lines: Line[]; source: { type: string } };

describe.skipIf(!hasMongoEnv())('credit notes: what they really gave back, on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const vouchers = new MongoRefundVoucherRepository();
	const notes = new MongoCreditNoteRepository();
	const tx = new MongoTransactionManager();
	const models = [OrderModel, PaymentModel, RefundVoucherModel, CreditNoteModel] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;

	let books: Map<string, Entry>;
	let account: { kind: string; amountINR: number; documentType: string; documentId: string; businessId: string }[];
	let numbers: number;

	/** One API copy: its own services on the shared database; the payment gateway and the set-off only where a test asks. */
	function copy(
		with_: { gateways?: unknown; setOff?: unknown; stock?: unknown; posting?: () => Promise<void> } = {},
	) {
		const admin = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(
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
		);
		const ledger = {
			// The books keep one entry per key, as the ledger's own idempotency key does.
			post: async (entry: Entry) => {
				await with_.posting?.();
				if (!books.has(entry.idempotencyKey)) books.set(entry.idempotencyKey, entry);
				return { id: `jv_${entry.idempotencyKey}`, number: 'JV/1' };
			},
			reverseForDocument: async (id: string) => ({ id: `rev_${id}`, number: 'JV/2' }),
			ensureRoleLedger: async (role: string) => `led_${role}`,
			entryHolds: async (ids: string[]) => ({
				numbers: ids.map(() => 'JV/1'),
				bankMatched: false,
				cashSheetClosed: false,
			}),
			dayOpenFor: async () => true,
			nameOf: async () => 'Owner',
			isSuperAdmin: async () => true,
			chart: async () => ({
				ledgers: [{ id: 'led_hdfc', groupId: 'g_bank' }],
				groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
			}),
		};
		const returns = new (ReturnsService as unknown as new (...parts: unknown[]) => ReturnsService)(
			orders,
			{ listByOrder: async () => [] },
			{ listForOrder: async () => [INVOICE], get: async () => INVOICE },
			{ get: async () => null, listForOrder: async () => [], save: async () => undefined },
			notes,
			{ insert: async () => undefined, listForOrder: async () => [] },
			with_.stock ?? { move: async () => ({ ledgerId: 'l' }), consumeLayer: async () => undefined },
			{ createLayer: async (layer: object) => layer },
			{ save: async () => undefined, findById: async () => null },
			{ listForProduct: async () => [{ id: 'v', isBaseVariant: true }] },
			{ get: async () => null },
			{ list: async () => [] },
			{ list: async () => [] },
			{ append: async () => undefined },
			tx,
			{ issue: async () => `CN/26-27/${++numbers}` },
			ledger,
			payments,
			{
				append: async (entry: (typeof account)[number]) => (account.push(entry), entry),
				forDocument: async (id: string) => account.filter((entry) => entry.documentId === id),
			},
			vouchers,
			with_.gateways ?? null,
			null,
			with_.setOff ?? null,
			null,
			null,
			null,
			null,
			admin,
		);
		return { admin, returns };
	}

	/** The same order bought by a business: paid as any other order, or charged to its account. */
	const ofBusiness = async (placedWith?: 'onAccount') => {
		await OrderModel.deleteMany({});
		const buyer = { kind: 'business', businessId: 'biz_1', name: 'Das Sarees' };
		await orders.create(makeOrder({ buyer, ...(placedWith ? { placedWith } : {}) }), null);
	};
	const refundOf = async (id: string) => (await notes.get(id))?.refund;
	const balance = async () => (await orders.findById('ord_1'))?.balance;
	/** What an entry moved out of the customers' ledger (its debit there), in rupees. */
	const settled = (key: string) =>
		(books.get(key)?.lines.find((l) => l.ledger.role === 'debtors_control')?.debitPaise ?? 0) / 100;

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		books = new Map();
		account = [];
		numbers = 0;
		await orders.create(makeOrder(), null);
		await payments.save(payment('pay_1', 12_040));
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('a second return gives back its whole note: the first gave back only what was over', async () => {
		await notes.insert(noteFor('cn_1', 'a'));
		// The note's page names what its refund may give back, then what it gave back, never the note's ₹4,680.
		expect(await copy().returns.creditNoteView('cn_1')).toMatchObject({ refundableINR: 2_680, refundedINR: 0 });
		await copy().returns.refund('cn_1', byHand('UTR-0001'), 'adm_1', NOW);
		expect(await copy().returns.creditNoteView('cn_1')).toMatchObject({ refundableINR: 0, refundedINR: 2_680 });
		expect(settled('creditNoteRefund:cn_1')).toBe(2_680);
		expect(await refundOf('cn_1')).toMatchObject({
			status: 'paid',
			gaveBack: [{ way: 'bank_transfer', amountINR: 2_680 }],
		});
		expect(await balance()).toMatchObject({ refundedINR: 2_680, dueINR: 0, paidAheadINR: 0 });

		await notes.insert(noteFor('cn_2', 'b'));
		await copy().returns.refund('cn_2', byHand('UTR-0002'), 'adm_1', NOW);
		expect(settled('creditNoteRefund:cn_2')).toBe(4_680);
		expect(await balance()).toMatchObject({ creditedINR: 9_360, refundedINR: 7_360, dueINR: 0, paidAheadINR: 0 });
	});

	it('Refund now pressed twice at once gives one refund, and the note says it once', async () => {
		await notes.insert(noteFor('cn_1', 'a'));
		const pressed = await raceAtOnce(2, () => copy().returns.refund('cn_1', byHand('UTR-0001'), 'adm_1', NOW));
		expect(pressed.filter((result) => result.ok)).toHaveLength(1);
		expect(books.size).toBe(1);
		expect((await refundOf('cn_1'))?.gaveBack).toEqual([{ way: 'bank_transfer', amountINR: 2_680 }]);
	});

	it('"The buyer returned the money" records what went out, and the same amount is due again', async () => {
		await ofBusiness('onAccount');
		await notes.insert(noteFor('cn_1', 'a'));
		const { returns } = copy();
		await returns.refund('cn_1', byHand('UTR-0001'), 'adm_1', NOW);
		expect(await returns.refundUndoChecks('cn_1', '2026-12-24', NOW)).toMatchObject({
			amountINR: 2_680,
			offered: ['never_left', 'came_back'],
		});
		await returns.undoRefund(
			'cn_1',
			{
				how: 'came_back',
				on: '2026-12-24',
				ledgerId: 'led_hdfc',
				reference: 'UTR-0003',
				reason: 'Wrong account',
			},
			'adm_1',
			NOW,
		);
		const back = books.get('creditNoteRefund:cn_1:back~1');
		expect(back?.lines).toEqual([
			expect.objectContaining({ ledger: { id: 'led_hdfc' }, debitPaise: 268_000 }),
			expect.objectContaining({ ledger: { role: 'debtors_control' }, creditPaise: 268_000 }),
		]);
		expect(await refundOf('cn_1')).toMatchObject({
			status: 'due',
			gaveBack: [],
			undone: [{ how: 'came_back', amountINR: 2_680 }],
		});
		// The business account ends where it began, and the same ₹2,680 can go back again.
		expect(account.map((entry) => entry.amountINR)).toEqual([2_680, -2_680]);
		expect(await balance()).toMatchObject({ refundedINR: 0, onItsWayINR: 2_680 });
		await returns.refund('cn_1', byHand('UTR-0004'), 'adm_1', NOW);
		expect(settled('creditNoteRefund:cn_1~1')).toBe(2_680);
	});

	it('while a refund is being sent the note is not cancelled, undone or set off: that refund is finished first', async () => {
		// Two online payments, and one refund over both: the gateway takes the first part and refuses the second.
		await PaymentModel.deleteMany({});
		const online = (id: string, amountINR: number) =>
			payment(id, amountINR, {
				method: 'gateway',
				gateway: { id: 'ccavenue', attemptId: `att_${id}`, reference: `CC-${id}` },
			} as never);
		await payments.save(online('pay_1', 7_000));
		await payments.save(online('pay_2', 7_040));
		await notes.insert(noteFor('cn_1', 'a'));
		const asked: string[] = [];
		let second: 'refused' | 'accepted' = 'refused';
		const gateways = {
			inr: {
				gateway: 'ccavenue',
				refundPayment: async (input: { gatewayReference: string; refundReference: string }) => {
					asked.push(input.refundReference);
					return input.gatewayReference === 'CC-pay_1' || second === 'accepted'
						? { outcome: 'accepted', refundReference: input.refundReference, refusalCode: null }
						: { outcome: 'refused', refundReference: null, refusalCode: 'daily_limit' };
				},
				fetchRefunds: async () => ({ refunds: [] }),
			},
		};
		const setOffs: unknown[] = [];
		const setOff = {
			view: async () => ({ owedINR: 9_000 }),
			apply: async (...args: unknown[]) => (setOffs.push(args), 4_680),
		};
		const { returns } = copy({ gateways, setOff });
		const owner = { userId: 'adm_1', permissions: ['accounts.lock'] } as never;
		const each = {
			how: 'each',
			payments: ['pay_1', 'pay_2'].map((paymentId) => ({ paymentId, way: { how: 'gateway' } })),
		} as never;
		const code = (work: Promise<unknown>) =>
			work.then(
				() => 'done',
				(error: { message: string }) => error.message,
			);
		expect(await code(returns.refund('cn_1', each, 'adm_1', NOW))).toBe('credit_note_refund_refused:daily_limit');
		expect((await refundOf('cn_1'))?.sending).toBeTruthy();

		const before = await notes.get('cn_1');
		expect(await returns.cancelChecks('cn_1', owner)).toMatchObject({ refundSending: true, allowed: false });
		expect(
			await Promise.all([
				code(returns.cancel('cn_1', { reason: 'Wrong piece' }, owner, NOW)),
				code(returns.debitNote('cn_1', { reason: 'Wrong piece' }, 'adm_1', NOW)),
				code(returns.refund('cn_1', { how: 'set_off', rest: null }, 'adm_1', NOW)),
			]),
		).toEqual(Array(3).fill('credit_note_refund_being_sent'));
		expect(await notes.get('cn_1')).toEqual(before);
		expect([books.size, setOffs.length]).toEqual([0, 0]);

		// The same refund again finishes it: each part keeps its own reference, so the first is not paid twice.
		second = 'accepted';
		await returns.refund('cn_1', each, 'adm_1', NOW);
		expect(new Set(asked).size).toBe(2);
		expect(await refundOf('cn_1')).toMatchObject({
			status: 'paid',
			gaveBack: [{ way: 'gateway', amountINR: 4_680 }],
		});
		expect((await refundOf('cn_1'))?.sending ?? null).toBeNull();
	});

	/** Unpaid invoices of the buyer's account coming to `owedINR`; what each set-off took of them. */
	const unpaidInvoices = (owedINR: number) => {
		const taken: number[] = [];
		return {
			taken,
			setOff: {
				view: async () => ({ owedINR }),
				apply: async (_orderId: string, amountINR: number) => {
					const share = Math.min(owedINR, amountINR);
					taken.push(share);
					return share;
				},
			},
		};
	};
	const said = (work: Promise<unknown>) =>
		work.then(
			() => 'done',
			(error: { message: string }) => error.message,
		);

	it('a note on an order nobody paid has nothing to set off, and says so', async () => {
		await PaymentModel.deleteMany({});
		await notes.insert(noteFor('cn_1', 'a'));
		const { setOff, taken } = unpaidInvoices(9_000);
		const { returns } = copy({ setOff });
		expect(await returns.creditNoteView('cn_1')).toMatchObject({ refundableINR: 0, refundedINR: 0 });
		expect(await said(returns.refund('cn_1', { how: 'set_off', rest: null }, 'adm_1', NOW))).toBe(
			'credit_note_refund_nothing_received',
		);
		expect(taken).toEqual([]);
		expect((await refundOf('cn_1'))?.status).toBe('due');
	});

	it('a set-off takes what the note may give back, and a second one what is left', async () => {
		await notes.insert(noteFor('cn_1', 'a'));
		const some = unpaidInvoices(1_000);
		const each = {
			how: 'set_off',
			rest: { how: 'gateway' },
		} as const;
		// ₹2,680 can go back: ₹1,000 is set off, and the rest has no gateway payment to go back to, so it stays due.
		expect(await said(copy({ setOff: some.setOff }).returns.refund('cn_1', each, 'adm_1', NOW))).toBe(
			'credit_note_refund_no_gateway_payment',
		);
		expect(await refundOf('cn_1')).toMatchObject({ status: 'due', setOffINR: 1_000 });
		const all = unpaidInvoices(9_000);
		await copy({ setOff: all.setOff }).returns.refund('cn_1', { how: 'set_off', rest: null }, 'adm_1', NOW);
		expect([some.taken, all.taken]).toEqual([[1_000], [1_680]]);
		expect(await refundOf('cn_1')).toMatchObject({
			status: 'kept',
			setOffINR: 2_680,
			gaveBack: [{ way: 'set_off', amountINR: 2_680 }],
		});
	});

	it('two notes of one order refunded at the same moment never give back the same rupees', async () => {
		// ₹12,040 paid, ₹2,000 owed; both notes were offered ₹7,360 between them, ₹4,680 and what is left.
		await notes.insert(noteFor('cn_1', 'a'));
		await notes.insert(noteFor('cn_2', 'b'));
		const { setOff, taken } = unpaidInvoices(20_000);
		const press = (id: string) => copy({ setOff }).returns.refund(id, { how: 'set_off', rest: null }, 'adm_1', NOW);
		await raceAtOnce(4, (index) => press(index % 2 ? 'cn_1' : 'cn_2'));
		const back = await Promise.all(['cn_1', 'cn_2'].map(async (id) => (await refundOf(id))?.gaveBack ?? []));
		expect(back.flat().reduce((sum, one) => sum + one.amountINR, 0)).toBe(7_360);
		expect(await balance()).toMatchObject({ refundedINR: 7_360, dueINR: 0, paidAheadINR: 0 });
		expect(taken.length).toBeGreaterThanOrEqual(2);
	});

	it('a debit note after the refund leaves the order owing what was given back', async () => {
		await notes.insert(noteFor('cn_1', 'a'));
		const { returns } = copy();
		await returns.refund('cn_1', byHand('UTR-0001'), 'adm_1', NOW);
		await returns.debitNote('cn_1', { reason: 'The buyer kept the piece' }, 'adm_1', NOW);
		// ₹2,000 was owed before the return, and the ₹2,680 given back is owed again.
		expect(await balance()).toMatchObject({ dueINR: 4_680, refundedINR: 2_680 });
		expect((await orders.findById('ord_1'))?.paymentStatus).toBe('part_paid');
		expect(await said(returns.refund('cn_1', byHand('UTR-0002'), 'adm_1', NOW))).toBe('credit_note_refund_not_due');
	});

	it('a debit note is refused when the pieces it takes back are no longer there', async () => {
		const goods = noteFor('cn_1', 'a');
		await notes.insert(
			CreditNote.parse({
				...goods,
				lines: goods.lines.map((l) => ({ ...l, outcome: 'restock', layerId: 'lay_1' })),
			}),
		);
		const moves: { guardLocation?: boolean; locationId?: string }[] = [];
		const { returns } = copy({
			stock: {
				move: async (input: (typeof moves)[number]) => {
					moves.push(input);
					throw new StockMovementRefusedError('v');
				},
			},
		});
		expect(await said(returns.debitNote('cn_1', { reason: 'The buyer kept the piece' }, 'adm_1', NOW))).toBe(
			'credit_note_pieces_gone:BAN-a',
		);
		expect(moves).toMatchObject([{ guardLocation: true, locationId: 'loc_bar' }]);
		expect((await notes.get('cn_1'))?.debitNoteId ?? null).toBeNull();
	});

	it('a note kept on a business account says what stood there, and nothing on an order nobody paid', async () => {
		const kept = async (id: string) => {
			await notes.insert(
				noteFor(id, 'a', {
					status: 'draft',
					number: null,
					refund: null,
					issuedAt: null,
					refundTo: 'customer_account',
				}),
			);
			return copy().returns.issue(id, 0, 'adm_1', NOW);
		};
		await ofBusiness();
		expect((await kept('cn_1')).refund).toMatchObject({
			status: 'kept',
			gaveBack: [{ way: 'account', amountINR: 2_680 }],
		});
		expect(await balance()).toMatchObject({ refundedINR: 2_680, dueINR: 0 });
		await CreditNoteModel.deleteMany({});
		await PaymentModel.deleteMany({});
		expect((await kept('cn_2')).refund).toMatchObject({ status: 'kept', gaveBack: [] });
		// Money that comes in afterwards is the buyer's, never taken for the note's.
		await payments.save(payment('pay_1', 14_040));
		await tx.withTransaction((context) => copy().admin.moneyMoved('ord_1', context, NOW));
		expect(await balance()).toMatchObject({ refundedINR: 0, paidAheadINR: 4_680 });
	});

	it('one note by the gateway and one by hand at the same moment never give back the same rupees', async () => {
		// ₹7,360 can go back for both notes: ₹4,680 and what is left.
		const online = { id: 'ccavenue', attemptId: 'att_1', reference: 'CC-pay_1' };
		const byGateway = { how: 'gateway' } as const;
		const round = async (first: 'by hand' | 'either') => {
			await Promise.all(models.map((model) => model.deleteMany({})));
			await orders.create(makeOrder(), null);
			await payments.save(payment('pay_1', 12_040, { method: 'gateway', gateway: online } as never));
			await notes.insert(noteFor('cn_1', 'a'));
			await notes.insert(noteFor('cn_2', 'b'));
			let asked: () => void = () => undefined;
			const gatewayAsked = new Promise<void>((resolve) => (asked = resolve));
			let over: () => void = () => undefined;
			const handOver = new Promise<void>((resolve) => (over = resolve));
			const gateways = {
				inr: {
					gateway: 'ccavenue',
					refundPayment: async (input: { refundReference: string }) => {
						asked();
						// The gateway takes its time: the refund by hand is over, saved or refused, before it answers.
						if (first === 'by hand') await handOver;
						return { outcome: 'accepted', refundReference: input.refundReference, refusalCode: null };
					},
					fetchRefunds: async () => ({ refunds: [] }),
				},
			};
			let checked: () => void = () => undefined;
			const handChecked = new Promise<void>((resolve) => (checked = resolve));
			// "By hand" has asked what is left and waits, unsaved, until the other refund's start is saved.
			const held = async () => {
				checked();
				await gatewayAsked;
			};
			const pressed = await raceAtOnce<unknown>(2, async (index) => {
				if (index) {
					const hand = copy(first === 'by hand' ? { posting: held } : {});
					return hand.returns.refund('cn_2', byHand('UTR-0002'), 'adm_1', NOW).finally(over);
				}
				if (first === 'by hand') await handChecked;
				return copy({ gateways }).returns.refund('cn_1', byGateway, 'adm_1', NOW);
			});
			const back = await Promise.all(['cn_1', 'cn_2'].map(async (id) => (await refundOf(id))?.gaveBack ?? []));
			return { pressed, given: back.flat().reduce((sum, one) => sum + one.amountINR, 0) };
		};
		const { pressed, given } = await round('by hand');
		expect(given).toBe(4_680);
		expect(pressed.map((result) => (result.ok ? 'done' : (result.error as Error).message))).toEqual([
			'done',
			'credit_note_refund_money_moved',
		]);
		// What is left goes back when it is asked again.
		await copy().returns.refund('cn_2', byHand('UTR-0002'), 'adm_1', NOW);
		expect((await refundOf('cn_2'))?.gaveBack).toEqual([{ way: 'bank_transfer', amountINR: 2_680 }]);
		// Pressed at once with nobody waiting: whichever is first, never more than ₹7,360.
		for (let time = 0; time < 6; time++) expect((await round('either')).given).toBeLessThanOrEqual(7_360);
	});

	describe('a business buyer’s account', () => {
		const draft = (id: string, over: Record<string, unknown> = {}) =>
			noteFor(id, 'a', { status: 'draft', number: null, refund: null, issuedAt: null, ...over });
		const onAccount = () => account.reduce((sum, entry) => sum + entry.amountINR, 0);
		const owner = { userId: 'adm_1', permissions: ['accounts.lock'] } as never;

		it('takes the whole note off an order charged to it, and puts back what was refunded', async () => {
			await ofBusiness('onAccount');
			await notes.insert(draft('cn_1'));
			await copy().returns.issue('cn_1', 0, 'adm_1', NOW);
			await copy().returns.refund('cn_1', byHand('UTR-0001'), 'adm_1', NOW);
			expect(account.map((entry) => [entry.kind, entry.amountINR])).toEqual([
				['creditNote', -4_680],
				['refund', 2_680],
			]);
		});

		it('hears nothing of a note on an order never charged to it, whatever of the note was refunded', async () => {
			await ofBusiness();
			await notes.insert(draft('cn_1'));
			const { returns } = copy();
			await returns.issue('cn_1', 0, 'adm_1', NOW);
			await returns.refund('cn_1', byHand('UTR-0001'), 'adm_1', NOW);
			await returns.debitNote('cn_1', { reason: 'The buyer kept the piece' }, 'adm_1', NOW);
			expect(account).toEqual([]);
		});

		it('takes only what is set off or kept there, once, and gives the kept part back with its note', async () => {
			await ofBusiness();
			await notes.insert(draft('cn_1'));
			const { returns } = copy({ setOff: unpaidInvoices(1_000).setOff });
			await returns.issue('cn_1', 0, 'adm_1', NOW);
			// ₹1,000 pays the business's own unpaid invoice, and ₹1,680 goes back by hand.
			await returns.refund('cn_1', { how: 'set_off', rest: byHand('UTR-0001') }, 'adm_1', NOW);
			expect(account).toMatchObject([
				{ kind: 'creditNote', amountINR: -1_000, documentType: 'creditNote', documentId: 'cn_1' },
			]);
			// Undone by a debit note, that invoice stays paid; the ₹1,000 is owed on this order again.
			await returns.debitNote('cn_1', { reason: 'The buyer kept the piece' }, 'adm_1', NOW);
			expect(onAccount()).toBe(-1_000);

			await Promise.all([CreditNoteModel.deleteMany({}), ofBusiness()]);
			account = [];
			await notes.insert(draft('cn_2', { refundTo: 'customer_account' }));
			await returns.issue('cn_2', 0, 'adm_1', NOW);
			expect(onAccount()).toBe(-2_680);
			await returns.cancel('cn_2', { reason: 'Wrong piece' }, owner, NOW);
			expect(account.map((entry) => [entry.kind, entry.amountINR])).toEqual([
				['creditNote', -2_680],
				['reversal', 2_680],
			]);
		});

		it('is put right by the next step of a note whose whole total was written there before', async () => {
			await ofBusiness();
			await notes.insert(noteFor('cn_1', 'a'));
			account = [
				{
					kind: 'creditNote',
					amountINR: -4_680,
					documentType: 'creditNote',
					documentId: 'cn_1',
					businessId: 'biz_1',
				},
			];
			await copy().returns.refund('cn_1', byHand('UTR-0001'), 'adm_1', NOW);
			expect(onAccount()).toBe(0);
		});
	});
});
