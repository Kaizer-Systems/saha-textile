import {
	CreditNoteModel,
	CustomerWalletModel,
	MongoAdminOrderRepository,
	MongoCreditNoteRepository,
	MongoOrderPaymentRepository,
	MongoPaymentDisputeRepository,
	MongoPaypalRefundRepository,
	MongoRefundVoucherRepository,
	MongoTransactionManager,
	MongoWalletRepository,
	OrderModel,
	PaymentDisputeModel,
	PaymentModel,
	PaypalRefundModel,
	RefundVoucherModel,
	WalletEntryModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import {
	CreditNote,
	Order,
	type OrderPayment,
	OrderSettings,
	PaymentDispute,
	PaypalRefundWrite,
} from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { PaymentDisputesService } from '../src/disputes/payment-disputes.service';
import { PaypalRefundsService } from '../src/returns/paypal-refunds.service';
import { ReturnsService } from '../src/returns/returns.service';
import { WalletService } from '../src/wallet/wallet.service';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_refund_shares';

/**
 * How a credit note's refund is shared over its order's payments (audit R1-14), a refund that went to the wallet first
 * and out through PayPal after (R1-17), and a note a lost dispute took part of (R1-15), on the real replica set: the
 * orders, payments, credit notes, PayPal records, disputes and the wallet are the Mongo repositories with their
 * transactions; the books and the gateway are counted stand-ins.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/refund-shares-replica-set.test.ts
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
const online = (id: string, amountINR: number, gateway: 'ccavenue' | 'paypal' = 'ccavenue') =>
	payment(id, amountINR, {
		method: 'gateway',
		gateway: { id: gateway, attemptId: `att_${id}`, reference: `GW-${id}`, requestId: null },
	});
const inPaypal = PaypalRefundWrite.parse({
	transactionId: '8AB12345CD678901E',
	date: '2026-12-24',
	amount: 46.8,
	rupeesDebitedINR: 4_680,
	takenFrom: 'paypal_balance',
	reason: 'Asked for it in PayPal',
	against: { type: 'creditNote', id: 'cn_1' },
});
const neverLeft = { how: 'never_left', on: null, ledgerId: null, reference: '', reason: 'Pressed by mistake' } as never;

describe.skipIf(!hasMongoEnv())('a credit note’s refund over its payments, on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const vouchers = new MongoRefundVoucherRepository();
	const notes = new MongoCreditNoteRepository();
	const records = new MongoPaypalRefundRepository();
	const cases = new MongoPaymentDisputeRepository();
	const wallets = new MongoWalletRepository();
	const tx = new MongoTransactionManager();
	const models = [
		OrderModel,
		PaymentModel,
		RefundVoucherModel,
		CreditNoteModel,
		PaypalRefundModel,
		PaymentDisputeModel,
		CustomerWalletModel,
		WalletEntryModel,
	] as unknown as Array<{ deleteMany(filter: object): Promise<unknown>; syncIndexes(): Promise<unknown> }>;

	/** The gateway's refunds by our reference, and the books' entries by their key. */
	let refunded: Map<string, number>;
	/** Every refund asked of the gateway, in order, in the payment's own minor units. */
	let asked: number[];
	let books: Set<string>;

	/**
	 * One API copy: its own services on the shared database. `stop`: the save's last line can't be written. `silent`: the
	 * gateway takes a refund and its answer is lost.
	 */
	function copy({ stop = false, silent = false } = {}) {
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
			post: async (entry: { idempotencyKey: string }) => (
				books.add(entry.idempotencyKey),
				{ id: `jv_${entry.idempotencyKey}`, number: 'JV/1' }
			),
			reverseForDocument: async (id: string) => ({ id: `rev_${id}`, number: 'JV/2' }),
			ensureRoleLedger: async (role: string) => `led_${role}`,
			entryHolds: async () => ({ numbers: [], bankMatched: false, cashSheetClosed: false }),
			dayOpenFor: async () => true,
			nameOf: async () => 'Owner',
			chart: async () => ({
				ledgers: [{ id: 'led_bank', groupId: 'g_bank' }],
				groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
			}),
		};
		// The cases and the payments too, as the app wires them: a case closed puts what the others hold right.
		const wallet = new WalletService(wallets, vouchers, notes, cases, payments);
		const gateway = {
			gateway: 'ccavenue',
			refundPayment: async (input: { refundReference: string; amountMinor: number }) => {
				refunded.set(input.refundReference, input.amountMinor);
				asked.push(input.amountMinor);
				if (silent) throw new Error('timeout');
				return { outcome: 'accepted' };
			},
			fetchRefunds: async () => [],
		};
		const returns = new (ReturnsService as unknown as new (...parts: unknown[]) => ReturnsService)(
			orders,
			{ listByOrder: async () => [] },
			{ listForOrder: async () => [], get: async () => null },
			{ get: async () => null, listForOrder: async () => [], save: async () => undefined },
			notes,
			{ listForOrder: async () => [] },
			{},
			{},
			{},
			{},
			{ get: async () => null },
			{ list: async () => [] },
			{ list: async () => [] },
			{ append: async () => undefined },
			tx,
			{},
			ledger,
			payments,
			{ append: async (entry: object) => entry, forDocument: async () => [] },
			vouchers,
			{ inr: gateway, paypal: null },
			wallet,
			null,
			null,
			null,
			null,
			null,
			admin,
		);
		const paypal = new PaypalRefundsService(
			records,
			orders,
			payments,
			notes,
			vouchers,
			{ get: async () => ({ receivedByGateway: null }) } as never,
			{ list: async () => [] } as never,
			tx,
			ledger as never,
			wallet,
			{ append: async () => (stop ? Promise.reject(new Error('stopped')) : undefined) } as never,
			returns,
			{ gatewayClearing: async () => null },
		);
		const disputes = new (PaymentDisputesService as unknown as new (...parts: unknown[]) => PaymentDisputesService)(
			cases,
			orders,
			payments,
			{ listForOrder: async () => [{ status: 'issued' }] },
			notes,
			{ get: async () => ({ receivedByGateway: null, receivedByBank: null }) },
			{ list: async () => [{ id: 'loc_bar', active: true }] },
			tx,
			ledger,
			wallet,
			returns,
			{ append: async () => (stop ? Promise.reject(new Error('stopped')) : undefined) },
			{ gatewayClearing: async () => null },
			{},
			{},
			// The last line of a lost case's save is the order's own summary, by the order money rule.
			stop
				? Object.assign(Object.create(admin), { moneyMoved: () => Promise.reject(new Error('stopped')) })
				: admin,
		);
		return { returns, paypal, wallet, disputes };
	}

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		refunded = new Map();
		asked = [];
		books = new Set();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	describe('shared by what each payment has left (R1-14)', () => {
		const both = {
			how: 'each',
			payments: [
				{ paymentId: 'pay_1', way: { how: 'gateway' } },
				{ paymentId: 'pay_2', way: { how: 'gateway' } },
			],
		} as never;
		/** What went back of the first payment before, for something else. */
		const wentBack = (paise: number) =>
			tx.withTransaction(async (context) => {
				await payments.claimRefund('pay_1', paise, context);
			});
		const claimed = async () =>
			(await payments.listByOrder('ord_1')).map((p) => [p.id, p.refundClaimedINR ?? 0]).sort();

		beforeEach(async () => {
			await orders.create(makeOrder(), null);
			await payments.save(online('pay_1', 7_020));
			await payments.save(online('pay_2', 7_020));
			await notes.insert(noteFor('cn_1', 'a'));
			await notes.insert(noteFor('cn_2', 'b'));
		});

		it('gives back what the first payment has left, and the rest through the second', async () => {
			await wentBack(600_000);
			const done = await copy().returns.refund('cn_1', both, 'adm_1', NOW);
			expect(done.refund?.parts?.map((part) => [part.paymentId, part.amountINR])).toEqual([
				['pay_1', 1_020],
				['pay_2', 3_660],
			]);
			expect([...refunded.values()]).toEqual([102_000, 366_000]);
			expect(await claimed()).toEqual([
				['pay_1', 7_020],
				['pay_2', 3_660],
			]);
		});

		it('two notes refunded at the same moment never take more than a payment has left', async () => {
			// What both payments have left is what the two notes come to: half of the first note from each, and then all
			// of the second from the payment that still has it.
			await wentBack(468_000);
			const pressed = await raceAtOnce(2, (at: number) =>
				copy().returns.refund(at ? 'cn_2' : 'cn_1', both, 'adm_1', NOW),
			);
			const made = pressed.filter((result) => result.ok).length;
			expect(made).toBeGreaterThan(0);
			// One that was refused is offered again, over what the first left.
			for (const id of ['cn_1', 'cn_2'])
				if ((await notes.get(id))?.refund?.status === 'due')
					await copy().returns.refund(
						id,
						{ how: 'each', payments: [{ paymentId: 'pay_2', way: { how: 'gateway' } }] } as never,
						'adm_1',
						NOW,
					);
			expect([...refunded.values()].reduce((sum, paise) => sum + paise, 0)).toBe(936_000);
			expect(await claimed()).toEqual([
				['pay_1', 7_020],
				['pay_2', 7_020],
			]);
		});
	});

	describe('a payment in another currency, given back part by part (FX8)', () => {
		/** An order of these pieces, paid at once with an odd number of cents through a gateway that refunds in dollars. */
		const paidInDollars = async (lineIds: string[], amount: number) => {
			const totalINR = 4_680 * lineIds.length;
			await orders.create(
				makeOrder({
					lines: lineIds.map(line),
					subtotalINR: totalINR,
					subtotalPaid: totalINR,
					totalINR,
					totalPaid: totalINR,
					balance: {
						goodsINR: totalINR,
						couponINR: 0,
						shippingINR: 0,
						totalINR,
						paidINR: totalINR,
						dueINR: 0,
						paidAheadINR: 0,
					},
				}),
				null,
			);
			await payments.save({ ...online('pay_1', totalINR), currency: 'USD', amount });
			for (const lineId of lineIds) await notes.insert(noteFor(`cn_${lineId}`, lineId));
		};
		const refund = (id: string, over?: Parameters<typeof copy>[0]) =>
			copy(over).returns.refund(id, { how: 'gateway' }, 'adm_1', NOW);
		const cameBack = (id: string) =>
			copy().returns.undoRefund(
				id,
				{ how: 'came_back', on: '2026-12-24', ledgerId: 'led_bank', reference: 'N1', reason: 'Card closed' },
				'adm_1',
				NOW,
			);
		const inCents = async (id: string) => Math.round(((await notes.get(id))?.refund?.amount ?? 0) * 100);

		it('gives two and three parts back to the cent, and no more after that', async () => {
			await paidInDollars(['a', 'b', 'c'], 100.01);
			for (const id of ['cn_a', 'cn_b', 'cn_c']) await refund(id);
			expect(asked).toEqual([3_334, 3_334, 3_333]);
			expect((await payments.findById('pay_1'))?.refundClaimedINR).toBe(14_040);
			await expect(refund('cn_c')).rejects.toThrow('credit_note_refund_not_due');
		});

		it('two halves refunded at the same moment are never both the first', async () => {
			await paidInDollars(['a', 'b'], 100.01);
			await raceAtOnce(2, (at: number) => refund(at ? 'cn_b' : 'cn_a'));
			for (const id of ['cn_a', 'cn_b']) if ((await notes.get(id))?.refund?.status === 'due') await refund(id);
			expect([...asked].sort()).toEqual([5_000, 5_001]);
			expect((await inCents('cn_a')) + (await inCents('cn_b'))).toBe(10_001);
		});

		it('a part that came back on the way is given again as what is left', async () => {
			await paidInDollars(['a', 'b', 'c'], 100.01);
			await refund('cn_a');
			await refund('cn_b');
			await cameBack('cn_a');
			await refund('cn_c');
			await refund('cn_a');
			// $33.34 came back; the three that stand are the $100.01 paid.
			expect(asked).toEqual([3_334, 3_334, 3_334, 3_333]);
			expect((await inCents('cn_a')) + (await inCents('cn_b')) + (await inCents('cn_c'))).toBe(10_001);
		});

		it('a refund with no answer is asked again for the same amount, whatever came back meanwhile', async () => {
			await paidInDollars(['a', 'b', 'c'], 100.01);
			await refund('cn_a');
			await refund('cn_b');
			await expect(refund('cn_c', { silent: true })).rejects.toThrow('timeout');
			await cameBack('cn_a');
			await refund('cn_c');
			await refund('cn_a');
			expect(asked).toEqual([3_334, 3_334, 3_333, 3_333, 3_334]);
			expect((await inCents('cn_a')) + (await inCents('cn_b')) + (await inCents('cn_c'))).toBe(10_001);
		});
	});

	describe('a note a lost dispute took part of (R1-15)', () => {
		const lost = { outcome: 'lost', version: 0, on: '2026-12-24', creditNoteId: 'cn_1', note: '' } as const;
		const byGateway = { how: 'each', payments: [{ paymentId: 'pay_1', way: { how: 'gateway' } }] } as never;
		const standing = async () => {
			const [note, paid, one] = await Promise.all([
				notes.get('cn_1'),
				payments.findById('pay_1'),
				cases.get('pdp_1'),
			]);
			return [note?.refund?.status, note?.refund?.gaveBack ?? [], paid?.refundClaimedINR ?? 0, one?.status];
		};

		beforeEach(async () => {
			await orders.create(makeOrder(), null);
			await payments.save(online('pay_1', 14_040));
			await notes.insert(noteFor('cn_1', 'a'));
			await cases.insert(
				PaymentDispute.parse({
					id: 'pdp_1',
					orderId: 'ord_1',
					orderNumber: 'ST-2612-000101',
					paymentId: 'pay_1',
					gateway: 'ccavenue',
					caseId: 'CB-1031',
					kind: 'chargeback',
					source: 'staff',
					status: 'open',
					openedOn: '2026-12-23',
					currency: 'INR',
					amount: 1_000,
					heldINR: 1_000,
					locationId: 'loc_bar',
					createdAt: '2026-12-23T05:00:00.000Z',
					updatedAt: '2026-12-23T05:00:00.000Z',
				}),
			);
		});

		it('pressed twice at once it is lost once, and the note’s rest is then refunded through the gateway', async () => {
			const pressed = await raceAtOnce(2, () => copy().disputes.close('pdp_1', lost, 'adm_1', NOW));
			expect(pressed.filter((result) => result.ok)).toHaveLength(1);
			const taken = { way: 'dispute', amountINR: 1_000 };
			expect(await standing()).toEqual(['due', [taken], 1_000, 'lost']);
			await copy().returns.refund('cn_1', byGateway, 'adm_1', NOW);
			expect([...refunded.values()]).toEqual([368_000]);
			expect(await standing()).toEqual(['paid', [taken, { way: 'gateway', amountINR: 3_680 }], 4_680, 'lost']);
		});

		it('stopped before its last line leaves the note, the payment and the case as they were', async () => {
			await expect(copy({ stop: true }).disputes.close('pdp_1', lost, 'adm_1', NOW)).rejects.toThrow('stopped');
			expect(await standing()).toEqual(['due', [], 0, 'open']);
		});

		it('the note refunded at the same moment: together they never give back more than it', async () => {
			await raceAtOnce(2, (at: number): Promise<unknown> =>
				at
					? copy().returns.refund('cn_1', byGateway, 'adm_1', NOW)
					: copy().disputes.close('pdp_1', lost, 'adm_1', NOW),
			);
			const [status, back, claimed, kept] = (await standing()) as [
				string,
				{ amountINR: number }[],
				number,
				string,
			];
			const gone = back.reduce((sum, one) => sum + one.amountINR, 0);
			expect([gone <= 4_680, claimed]).toEqual([true, gone]);
			expect([status, kept]).toEqual(kept === 'lost' && gone === 1_000 ? ['due', 'lost'] : ['paid', kept]);
		});
	});

	describe('a refund that went to the wallet, then out through PayPal (R1-17)', () => {
		beforeEach(async () => {
			await orders.create(makeOrder(), null);
			await payments.save(online('pay_1', 14_040, 'paypal'));
			await notes.insert(noteFor('cn_1', 'a'));
			// The buyer has ₹9,000 of their own in the wallet, so a second taking back would not run short.
			await copy().wallet.move(
				{
					customerId: 'cus_1',
					kind: 'refund',
					amountINR: 9_000,
					order: { id: 'ord_0', number: 'ST-2612-000001' },
					document: { type: 'creditNote', id: 'cn_0', number: 'CN/0' },
					by: null,
				},
				NOW,
			);
			await copy().returns.refund('cn_1', { how: 'wallet', buyerAsked: null }, 'adm_1', NOW);
			expect(await wallets.balance('cus_1')).toBe(13_680);
		});
		const refundOf = async () => (await notes.get('cn_1'))?.refund;

		it('reads as paid in PayPal, and is not taken back from the wallet again', async () => {
			const record = await copy().paypal.record('ord_1', inPaypal, 'adm_1', NOW);
			expect(await wallets.balance('cus_1')).toBe(9_000);
			expect(await refundOf()).toMatchObject({
				status: 'paid',
				gaveBack: [{ way: 'paypal', amountINR: 4_680 }],
				paidInPaypal: { recordId: record.id, transactionId: '8AB12345CD678901E', on: '2026-12-24' },
			});
			await expect(copy().returns.undoRefund('cn_1', neverLeft, 'adm_1', NOW)).rejects.toThrow('went_out');
			expect(await wallets.balance('cus_1')).toBe(9_000);
		});

		it('recorded and undone at the same moment: the money leaves the wallet once', async () => {
			const pressed = await raceAtOnce(2, (at: number): Promise<unknown> =>
				at
					? copy().returns.undoRefund('cn_1', neverLeft, 'adm_1', NOW)
					: copy().paypal.record('ord_1', inPaypal, 'adm_1', NOW),
			);
			expect(pressed.filter((result) => result.ok)).toHaveLength(1);
			expect(await wallets.balance('cus_1')).toBe(9_000);
			const refund = await refundOf();
			expect(!!refund?.paidInPaypal).toBe((await records.listForOrder('ord_1')).length === 1);
			expect(refund?.status).toBe(refund?.paidInPaypal ? 'paid' : 'due');
		});

		it('recorded twice at once is one record', async () => {
			const pressed = await raceAtOnce(2, () => copy().paypal.record('ord_1', inPaypal, 'adm_1', NOW));
			expect(pressed.filter((result) => result.ok)).toHaveLength(1);
			expect(await records.listForOrder('ord_1')).toHaveLength(1);
			expect(await wallets.balance('cus_1')).toBe(9_000);
		});

		it('stopped before its last line leaves the wallet, the note and the records as they were', async () => {
			const before = await notes.get('cn_1');
			await expect(copy({ stop: true }).paypal.record('ord_1', inPaypal, 'adm_1', NOW)).rejects.toThrow(
				'stopped',
			);
			expect(await notes.get('cn_1')).toEqual(before);
			expect(await records.listForOrder('ord_1')).toEqual([]);
			expect(await wallets.balance('cus_1')).toBe(13_680);
		});
	});
});
