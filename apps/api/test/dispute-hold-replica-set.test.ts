import {
	MongoAdminOrderRepository,
	MongoOrderPaymentRepository,
	MongoPaymentDisputeRepository,
	MongoStockOutNoteRepository,
	MongoTransactionManager,
	OrderModel,
	PaymentDisputeModel,
	PaymentModel,
	StockOutNoteModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	OPEN_DISPUTE_KEY,
} from '@saha-textile/adapters-db-mongo';
import {
	Order,
	type OrderPayment,
	OrderSettings,
	type PaymentDispute,
	type StockOutNote,
} from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { PaymentDisputesService } from '../src/disputes/payment-disputes.service';
import { NoteInvoiceService } from '../src/stock-out-notes/note-invoice.service';
import { StockOutNotesService } from '../src/stock-out-notes/stock-out-notes.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_dispute_hold';

/**
 * Audit A-46 on the real replica set: a chargeback holds its order. Orders, payments, disputes and stock-out notes are
 * the Mongo repositories with their transactions; the books, the wallet and the stock are stand-ins that count.
 *
 * One order of one saree at ₹2,100, paid through a rupee gateway: the hold is the same for every gateway.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/dispute-hold-replica-set.test.ts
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

const NOW = new Date('2026-12-24T07:00:00.000Z');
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
const makeOrder = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000301',
		currency: 'INR',
		lines: [
			{
				lineId: 'a',
				productId: 'p_a',
				variationId: 'v_a',
				title: { en: 'Cream Kalamkari Print Saree' },
				sku: 'ST-a',
				quantity: 1,
				unitPriceINR: 2_100,
				unitPricePaid: 2_100,
				lineTotalINR: 2_100,
				lineTotalPaid: 2_100,
				held: true,
			},
		],
		subtotalINR: 2_100,
		subtotalPaid: 2_100,
		totalINR: 2_100,
		totalPaid: 2_100,
		status: 'processing',
		paymentStatus: 'paid',
		channel: 'shop',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
		addresses: { billing: address, delivery: address },
		shipsFromLocationId: 'loc_bar',
		balance: {
			goodsINR: 2_100,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 2_100,
			paidINR: 2_100,
			dueINR: 0,
			paidAheadINR: 0,
		},
		createdAt: '2026-12-20T05:00:00.000Z',
		...over,
	});
const PAYMENT = {
	id: 'pay_gw',
	orderId: 'ord_1',
	method: 'gateway',
	state: 'received',
	amountINR: 2_100,
	currency: 'INR',
	amount: 2_100,
	reference: '110000001027',
	gateway: { id: 'ccavenue', attemptId: 'att_1', reference: '110000001027', requestId: null },
	paypal: null,
	collector: null,
	collectedBy: null,
	receivedOn: '2026-12-20',
	receiptNumber: 'RC/26-27/000301',
	note: null,
	proofMediaId: null,
	recordedBy: null,
	recordedAt: '2026-12-20T05:00:00.000Z',
} as OrderPayment;
const NOTE = {
	id: 'sn_1',
	number: 'SN/26-27/000001',
	orderId: 'ord_1',
	orderNumber: 'ST-2612-000301',
	locationId: 'loc_bar',
	status: 'open',
	rows: [
		{
			rowId: 'a~1',
			lineId: 'a',
			variantId: 'v_a',
			quantity: 1,
			check: 'good',
			reason: null,
			comment: '',
			photoAssetIds: [],
			outcome: null,
			checkedBy: 'adm_1',
			checkedAt: '2026-12-23T06:30:00.000Z',
		},
	],
	printedAt: null,
	printedBy: null,
	invoiceId: null,
	createdAt: '2026-12-23T06:00:00.000Z',
	createdBy: 'adm_1',
	updatedAt: '2026-12-23T06:30:00.000Z',
	revision: 0,
} as StockOutNote;
const CHARGEBACK = {
	gateway: 'ccavenue',
	caseId: 'CB-1027',
	paymentReference: '110000001027',
	amount: 2_100,
	currency: 'INR',
	reason: 'Card holder does not know the charge',
	kind: 'chargeback' as const,
	source: 'webhook' as const,
	openedOn: '2026-12-24',
};
const FIGURES = {
	version: 0,
	heldINR: 2_100,
	feeINR: 0,
	feeGstINR: 0,
	gstInvoice: false,
	moneyFrom: 'gateway_balance' as const,
	bankLedgerId: null,
	note: '',
};

describe.skipIf(!hasMongoEnv())('an order under a chargeback, on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const disputes = new MongoPaymentDisputeRepository();
	const notes = new MongoStockOutNoteRepository();
	const models = [OrderModel, PaymentModel, PaymentDisputeModel, StockOutNoteModel] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;
	let invoiced: unknown[];

	/** One API copy: its own services on the shared database. */
	function copy() {
		const tx = new MongoTransactionManager();
		const taxInvoices = { listForOrder: async () => [] };
		const adminArgs: unknown[] = [
			orders,
			payments,
			{ listByOrder: async () => [] },
			{ listByOrder: async () => [], courierNames: async () => [] },
			{ get: async () => OrderSettings.parse({}) },
			{ findById: async () => null },
			{ balance: async () => 0 },
			NOT_CONNECTED_EINVOICE,
			NOT_CONNECTED_EWAYBILL,
			{},
			{ check: async (input: object) => input },
			tx,
			{ release: async () => undefined },
		];
		const admin = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(
			...adminArgs,
		);
		// The order's disputes are read by the order money rule, as the app wires them.
		Object.assign(admin, { disputes, taxInvoices });
		const locations = { scope: async () => ({ all: true, ids: [] }) };
		const noteInvoice = new NoteInvoiceService(
			notes,
			orders,
			{ locationStock: async () => [] } as never,
			tx,
			{ sell: async () => new Map([['a', 900]]) } as never,
			{ settle: async () => undefined } as never,
			{
				issueFromNote: async () => {
					invoiced.push('ti_1');
					return { id: 'ti_1', number: 'TI/26-27/000301', status: 'issued', totalINR: 2_100 };
				},
				listForOrder: async () => [],
			} as never,
			locations as never,
			admin,
			{ letGo: async () => undefined } as never,
		);
		const check = new (StockOutNotesService as unknown as new (...parts: unknown[]) => StockOutNotesService)(
			notes,
			orders,
			{ locationStock: async () => [] },
			{ list: async () => [] },
			{ findById: async () => null },
			tx,
			{},
			{},
			locations,
			{},
			admin,
			taxInvoices,
		);
		const service = new (PaymentDisputesService as unknown as new (...parts: unknown[]) => PaymentDisputesService)(
			disputes,
			orders,
			payments,
			taxInvoices,
			{ get: async () => null },
			{ get: async () => ({ receivedByGateway: null, receivedByBank: null }) },
			{ list: async () => [{ id: 'loc_bar', active: true }] },
			tx,
			{ post: async (entry: { idempotencyKey?: string }) => ({ id: `jv_${entry.idempotencyKey ?? '1'}` }) },
			{
				listForOrder: async () => [],
				holdFor: async () => 0,
				heldFor: async () => 0,
				settleHolds: async () => undefined,
				release: async () => undefined,
			},
			{},
			{ append: async () => undefined },
			{ gatewayClearing: async () => null },
			{},
			{},
			admin,
		);
		return { admin, noteInvoice, check, disputes: service };
	}
	const stored = async () => (await orders.findById('ord_1')) as Order;
	const said = (work: Promise<unknown>) =>
		work.then(
			() => 'done',
			(error: { getResponse?: () => unknown; message: string }) =>
				JSON.stringify(error.getResponse?.() ?? error.message),
		);

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);
	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		invoiced = [];
		await payments.save(PAYMENT);
	});
	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('is not checked, invoiced or shipped while the case is open; let go with a reason, it goes on', async () => {
		await orders.create(makeOrder(), null);
		await notes.insert(NOTE);
		const api = copy();
		const draft = await api.disputes.draft(CHARGEBACK, NOW);
		expect((await stored()).disputeHolds).toMatchObject([{ disputeId: draft?.id, state: 'open' }]);
		const mark = {
			revision: 0,
			check: 'good' as const,
			reason: null,
			comment: '',
			photoAssetIds: [],
			outcome: null,
		};
		expect(await said(api.check.check('ord_1', 'sn_1', 'a~1', mark, OWNER, NOW))).toContain(
			'order_held_by_dispute',
		);
		const invoice = () => api.noteInvoice.invoice('ord_1', 'sn_1', { revision: 0, moneyLeft: 'hold' }, OWNER, NOW);
		expect(await said(invoice())).toContain('order_held_by_dispute');
		expect(invoiced).toEqual([]);
		// Two presses of "Let the order go on": one does it, and the History has the reason once.
		const presses = await raceAtOnce(2, () =>
			copy().disputes.letGo(draft?.id as string, { reason: 'The buyer is closing the case' }, 'adm_1', NOW),
		);
		expect(presses.filter((press) => press.ok)).toHaveLength(1);
		expect((await stored()).history.filter((entry) => entry.to === 'letGo')).toHaveLength(1);
		expect(await said(invoice())).toBe('done');
		expect(invoiced).toEqual(['ti_1']);
	});

	describe('one case to decide for each payment (audit A-44)', () => {
		const byHand = (caseId: string) => ({
			...FIGURES,
			paymentId: 'pay_gw',
			caseId,
			kind: 'chargeback' as const,
			gatewayReason: '',
			openedOn: '2026-12-24',
			amount: 2_100,
		});
		const cases = async () =>
			(await disputes.listForOrder('ord_1')).map((one) => [one.status, one.otherCases?.length ?? 0]);

		beforeEach(async () => {
			const { key, name, partialFilterExpression } = OPEN_DISPUTE_KEY;
			await PaymentDisputeModel.collection.createIndex(key, { name, unique: true, partialFilterExpression });
			await orders.create(makeOrder(), null);
		});
		afterEach(() => PaymentDisputeModel.collection.dropIndex(OPEN_DISPUTE_KEY.name));

		it('two people record two cases of one payment at the same moment: one is open, and the money is taken once', async () => {
			const pressed = await raceAtOnce(2, (at: number) =>
				copy().disputes.open('ord_1', byHand(`CB-${at}`), 'adm_1', NOW),
			);
			expect(pressed.filter((press) => press.ok)).toHaveLength(1);
			expect(await cases()).toEqual([['open', 0]]);
			expect(await said(copy().disputes.open('ord_1', byHand('CB-9'), 'adm_1', NOW))).toContain(
				'payment_dispute_payment_open',
			);
		});

		it('the two notices of one chargeback at the same moment end as one draft, once the gateway tells them again', async () => {
			const notices = [CHARGEBACK, { ...CHARGEBACK, caseId: 'REV-1027' }];
			await raceAtOnce(2, (at: number) => copy().disputes.draft(notices[at] as typeof CHARGEBACK, NOW));
			// A notice that failed beside the other is sent again by its gateway.
			for (const notice of notices) await copy().disputes.draft(notice, NOW);
			expect(await cases()).toEqual([['draft', 1]]);
		});

		it('the key itself refuses a second one, whatever was read before it, and lets a decided one be', async () => {
			const first = (await copy().disputes.draft(CHARGEBACK, NOW)) as PaymentDispute;
			const second = { ...first, id: 'pdp_2', caseId: 'CB-2' };
			await expect(disputes.insert(second)).rejects.toThrow('duplicate_payment_dispute');
			await disputes.save({ ...first, status: 'won' }, first.version);
			expect((await disputes.insert(second)).id).toBe('pdp_2');
		});

		describe('a case about another part waits for the one before it', () => {
			const won = {
				outcome: 'won' as const,
				version: 2,
				on: '2026-12-24',
				backINR: 700,
				feeBackINR: 0,
				feeGstBackINR: 0,
				note: '',
			};
			const part = (caseId: string, amount: number) => ({ ...CHARGEBACK, caseId, amount });
			const holding = async () => (await stored()).disputeHolds?.map((hold) => [hold.caseId, hold.state]);
			const later = new Date(NOW.getTime() + 60_000);
			let id: string;

			beforeEach(async () => {
				const api = copy().disputes;
				id = (await api.draft(part('CB-1', 700), NOW))?.id as string;
				await api.draft(part('CB-2', 1_400), NOW);
				await api.confirm(id, { ...FIGURES, version: 1, heldINR: 700 }, 'adm_1', NOW);
			});

			it('the first pressed won twice at once gives it its turn once, and the order is held for it', async () => {
				const pressed = await raceAtOnce(2, () => copy().disputes.close(id, won, 'adm_1', later));
				expect(pressed.filter((press) => press.ok)).toHaveLength(1);
				expect(await cases()).toEqual([
					['won', 1],
					['draft', 0],
				]);
				expect(await holding()).toEqual([['CB-2', 'open']]);
			});

			it('stopped while its draft is made, the first is still open and nothing is made', async () => {
				const api = copy();
				Object.assign(api.disputes, { log: { append: () => Promise.reject(new Error('stopped')) } });
				expect(await said(api.disputes.close(id, won, 'adm_1', later))).toContain('stopped');
				expect(await cases()).toEqual([['open', 1]]);
				expect(await holding()).toEqual([['CB-1', 'open']]);
				expect(await said(copy().disputes.close(id, won, 'adm_1', later))).toBe('done');
				expect(await cases()).toHaveLength(2);
			});

			it('a third notice at the same moment is kept once, and one case stands', async () => {
				await raceAtOnce(2, (at: number): Promise<unknown> =>
					at ? copy().disputes.draft(part('CB-3', 100), NOW) : copy().disputes.close(id, won, 'adm_1', later),
				);
				// Whoever was refused beside the other asks again: the gateway its notice, the person their press.
				await copy().disputes.draft(part('CB-3', 100), NOW);
				const first = (await disputes.get(id)) as PaymentDispute;
				if (first.status === 'open')
					await copy().disputes.close(id, { ...won, version: first.version }, 'adm_1', later);
				const all = await disputes.listForOrder('ord_1');
				expect(all.map((one) => [one.caseId, one.status])).toEqual([
					['CB-1', 'won'],
					['CB-2', 'draft'],
				]);
				expect(all[1]?.otherCases?.map(({ caseId }) => caseId)).toEqual(['CB-3']);
			});
		});

		describe('a draft that is no dispute of ours is discarded', () => {
			const write = { version: 0, reason: 'The bank closed the case before it took money' };
			const later = new Date(NOW.getTime() + 60_000);
			const discard = (id: string, over = {}) =>
				copy().disputes.discard(id, { ...write, ...over }, 'adm_1', later);
			const told = async (to: string) => (await stored()).history.filter((entry) => entry.to === to).length;
			const draftOf = async () => (await copy().disputes.draft(CHARGEBACK, NOW)) as PaymentDispute;

			it('pressed twice at once it is discarded once, and its order goes on', async () => {
				const { id } = await draftOf();
				const pressed = await raceAtOnce(2, () => discard(id));
				expect(pressed.map((press) => press.ok)).toEqual([true, true]);
				expect(await cases()).toEqual([['discarded', 0]]);
				expect((await disputes.get(id))?.discards).toHaveLength(1);
				expect([(await stored()).disputeHolds ?? [], await told('discarded')]).toEqual([[], 1]);
				await notes.insert(NOTE);
				const invoice = { revision: 0, moneyLeft: 'hold' as const };
				expect(await said(copy().noteInvoice.invoice('ord_1', 'sn_1', invoice, OWNER, NOW))).toBe('done');
			});

			it('stopped between its writes, the draft still holds its order; pressed again, it goes', async () => {
				const { id } = await draftOf();
				const api = copy();
				Object.assign(api.disputes, { log: { append: () => Promise.reject(new Error('stopped')) } });
				expect(await said(api.disputes.discard(id, write, 'adm_1', later))).toContain('stopped');
				expect(await cases()).toEqual([['draft', 0]]);
				expect([(await stored()).disputeHolds?.length, await told('discarded')]).toEqual([1, 0]);
				expect(await said(discard(id))).toBe('done');
				expect(await cases()).toEqual([['discarded', 0]]);
			});

			it('somebody else confirms it at the same moment: one of the two holds, never both', async () => {
				const { id } = await draftOf();
				const pressed = await raceAtOnce(2, (at: number): Promise<unknown> =>
					at ? copy().disputes.confirm(id, FIGURES, 'adm_2', later) : discard(id),
				);
				expect(pressed.filter((press) => press.ok)).toHaveLength(1);
				const gone = (await disputes.get(id))?.status === 'discarded';
				expect(await cases()).toEqual([[gone ? 'discarded' : 'open', 0]]);
				expect((await stored()).disputeHolds?.length ?? 0).toBe(gone ? 0 : 1);
				expect([await told('open'), await told('discarded')]).toEqual(gone ? [0, 1] : [1, 0]);
			});

			it('told again it stays away; news told by two copies at once brings it back once, on its own record', async () => {
				const { id } = await draftOf();
				await discard(id);
				await raceAtOnce(2, () => copy().disputes.draft(CHARGEBACK, later));
				expect(await cases()).toEqual([['discarded', 0]]);
				const news = { ...CHARGEBACK, amount: 1_400 };
				await raceAtOnce(2, () => copy().disputes.draft(news, later));
				// A notice that failed beside the other is sent again by its gateway.
				await copy().disputes.draft(news, later);
				expect(await disputes.listForOrder('ord_1')).toMatchObject([
					{ id, status: 'draft', amount: 1_400, discards: [{ amount: 2_100 }] },
				]);
				expect([(await stored()).disputeHolds?.length, await told('draft')]).toEqual([1, 2]);
			});

			it('a case about another part that waited has its turn in the same step', async () => {
				const api = copy().disputes;
				const first = await api.draft({ ...CHARGEBACK, amount: 700 }, NOW);
				const second = await api.draft({ ...CHARGEBACK, caseId: 'CB-2', amount: 1_400 }, NOW);
				const pressed = await raceAtOnce(2, () =>
					discard(first?.id as string, { version: second?.version as number }),
				);
				expect(pressed.map((press) => press.ok)).toEqual([true, true]);
				expect(await cases()).toEqual([
					['discarded', 1],
					['draft', 0],
				]);
				expect((await stored()).disputeHolds?.map((hold) => hold.caseId)).toEqual(['CB-2']);
			});
		});

		it('stopped before its entry, a case leaves nothing behind, and can be recorded again', async () => {
			const api = copy();
			Object.assign(api.disputes, { log: { append: () => Promise.reject(new Error('stopped')) } });
			expect(await said(api.disputes.open('ord_1', byHand('CB-1'), 'adm_1', NOW))).toContain('stopped');
			expect(await cases()).toEqual([]);
			expect((await stored()).disputeHolds ?? []).toEqual([]);
			expect(await said(copy().disputes.open('ord_1', byHand('CB-1'), 'adm_1', NOW))).toBe('done');
		});
	});

	it('does not ship a packed order, and reads as not paid once the case is lost, until it is paid again', async () => {
		await orders.create(makeOrder({ status: 'packed' }), null);
		const api = copy();
		const draft = await api.disputes.draft(CHARGEBACK, NOW);
		const id = draft?.id as string;
		// The step without its courier: an order that may ship is asked for the courier, a held one says why not.
		const ship = async () => {
			const { revision } = await stored();
			return said(
				api.admin.changeStatus('ord_1', { to: 'shipped', revision, comment: null } as never, actor, NOW),
			);
		};
		expect(await ship()).toContain('disputeOpen');
		const open = await api.disputes.confirm(id, FIGURES, 'adm_1', NOW);
		await api.disputes.close(
			id,
			{ outcome: 'lost', version: open.version, on: '2026-12-24', creditNoteId: null, note: '' },
			'adm_1',
			NOW,
		);
		const after = await stored();
		expect(after.paymentStatus).toBe('unpaid');
		expect(after.balance).toMatchObject({ dueINR: 2_100, refundedINR: 2_100 });
		expect(after.disputeHolds).toMatchObject([{ disputeId: id, state: 'lost' }]);
		expect(await ship()).toContain('disputeLost');
		await payments.save({ ...PAYMENT, id: 'pay_2', method: 'upi', gateway: null, reference: 'UPI-2' });
		await api.admin.moneyMoved('ord_1', {} as never, NOW);
		// Paid again: nothing is due, and the ₹2,100 the gateway took back shows as refunded.
		expect(await stored()).toMatchObject({ paymentStatus: 'part_refunded', balance: { dueINR: 0 } });
		expect(await ship()).toContain('courier_needed');
	});

	it('is either invoiced before the chargeback or held by it when both come at the same moment, never both missed', async () => {
		for (let round = 0; round < 6; round += 1) {
			await Promise.all(models.map((model) => model.deleteMany({})));
			invoiced = [];
			await payments.save(PAYMENT);
			await orders.create(makeOrder(), null);
			await notes.insert(NOTE);
			const [invoice, notice] = await raceAtOnce<unknown>(2, (index) =>
				index === 0
					? copy().noteInvoice.invoice('ord_1', 'sn_1', { revision: 0, moneyLeft: 'hold' }, OWNER, NOW)
					: copy().disputes.draft(CHARGEBACK, NOW),
			);
			const order = await stored();
			// The chargeback that lost the save comes again (the gateway repeats its notice): the order is held then.
			if (!notice?.ok) await copy().disputes.draft(CHARGEBACK, NOW);
			expect((await stored()).disputeHolds).toHaveLength(1);
			// Invoiced only when the invoice was saved first; its order is Packed and may not leave.
			expect(order.status).toBe(invoice?.ok ? 'packed' : 'processing');
			const { revision } = await stored();
			if (invoice?.ok)
				expect(
					await said(
						copy().admin.changeStatus(
							'ord_1',
							{ to: 'shipped', revision, comment: null } as never,
							actor,
							NOW,
						),
					),
				).toContain('disputeOpen');
		}
	});
});
