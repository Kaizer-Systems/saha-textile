import {
	CashBoxModel,
	CashMoveRequestModel,
	CashSheetLineModel,
	CashSheetModel,
	CashTurnModel,
	JournalLineModel,
	JournalVoucherModel,
	MongoCashMoveRepository,
	MongoCashRepository,
	MongoGeneralLedgerRepository,
	MongoOrderPaymentRepository,
	MongoSupplierPaymentRepository,
	MongoTransactionManager,
	OrderModel,
	PaymentModel,
	PettyExpenseModel,
	SupplierModel,
	SupplierPaymentModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import {
	CashBox,
	CashMoveRequest,
	JournalVoucher,
	OrderPayment,
	SupplierPayment,
	type CashSheet,
} from '@saha-textile/contracts';
import { CASH_EXCEPTIONS, entriesInForce, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CashMovesService } from '../src/cash/cash-moves.service';
import { CashPayments } from '../src/cash/cash-payments';
import { CashReceiptLimit } from '../src/cash/cash-receipt-limit';
import { CashService } from '../src/cash/cash.service';
import { LateCashEntries } from '../src/cash/late-cash-entries';
import { PettyService } from '../src/cash/petty.service';
import { runWithRequest } from '../src/common/request-context';
import type { LedgerService } from '../src/ledger/ledger.service';

import { cashChart } from './cash-memory';

/**
 * Cash paid and taken at the same moment by two people or two API copies, on the real replica set. Each copy is its
 * own services over the same test database, let go together outside any session; the cash, move, voucher and payment
 * stores and the transactions are the real ones, so what a losing copy wrote is really undone.
 *
 * - two deposits that each fit a box and together do not: one is approved, the other is told what the box holds;
 * - one deposit approved twice (a double press): one voucher, the other told it was answered;
 * - two refunds out of one till that together pass what it holds: one is posted;
 * - two bills paid out of Cash, a ledger with no box, that together pass what it holds: one is posted;
 * - two petty payments to one person, from two boxes, that together pass the day's limit: one is paid, the other asked
 *   about; so are a petty payment and a supplier's bill paid to them at once;
 * - two tills taking cash from one buyer that together reach the income-tax limit: one takes it;
 * - two payments entered late for one closed sheet, that each fit what it was short and together do not: one is taken, and
 *   what a manager had written off is turned back once.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_cash_once_test -- pnpm --filter @saha-textile/api exec vitest run test/cash-once-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_cash_once_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2031-05-20T06:00:00.000Z');
const TODAY = '2031-05-20';
const manager = {
	userId: 'adm_meera',
	sessionId: 's1',
	audience: 'admin' as const,
	role: null,
	permissions: ['cash.count', 'cash.manage'],
};
const box = (id: string, name: string): CashBox =>
	CashBox.parse({
		id,
		name,
		locationId: 'loc_gar',
		kind: 'day_sheet',
		floatPaise: 0,
		countedBy: 'cashier',
		reviewedBy: 'location_manager',
		active: true,
		ledgerId: `led_${id}`,
		createdAt: NOW.toISOString(),
		updatedAt: NOW.toISOString(),
	});
const TILL = box('till', 'Counter till');
const SECOND = box('second', 'Second till');

type Line = {
	ledger: { id: string } | { role: string };
	locationId: string;
	debitPaise?: number;
	creditPaise?: number;
};
interface Posting {
	kind?: string;
	date: string;
	narration: string;
	lines: readonly Line[];
	source: { type: string; id: string; number?: string | null };
	idempotencyKey: string;
	/** The document's own day, when the books took its entry on a later one. */
	ownDate?: string;
}

/** The person paid, as a supplier; petty cash knows them by the name typed. */
const RIDER = { id: 'sup_rider', legalName: 'Bike Courier Rider', gstin: null, pan: 'ABCPR1234K' };

type Listener = Parameters<LedgerService['onPosted']>[0];
const CASH = 'led_cash';

let numbered = 0;

/** The part of the books cash posts through: one voucher per key in the real store, and its listeners told inside it. */
class Books {
	private readonly store = new MongoGeneralLedgerRepository();
	private listener: Listener = async () => undefined;
	onPosted(listener: Listener) {
		this.listener = listener;
	}
	async chart() {
		const chart = cashChart();
		// "Cash", the ledger a bill is paid from when no box is named.
		return {
			...chart,
			ledgers: [...chart.ledgers, { ...chart.ledgers[0]!, id: CASH, name: 'Cash', groupId: 'g_cash' }],
		};
	}
	async isSuperAdmin() {
		return false;
	}
	async post(request: Posting, context: TransactionContext, by: string | null = null): Promise<JournalVoucher> {
		const existing = await this.store.findVoucherByKey(request.idempotencyKey, context);
		if (existing) return existing;
		const n = (numbered += 1);
		const voucher = JournalVoucher.parse({
			id: `jv_${n}`,
			number: `JV/${n}`,
			kind: request.kind ?? 'document',
			date: request.date,
			...(request.ownDate ? { ownDate: request.ownDate } : {}),
			narration: request.narration,
			lines: request.lines.map((line) => ({
				ledgerId: 'id' in line.ledger ? line.ledger.id : `role_${line.ledger.role}`,
				locationId: line.locationId,
				debitPaise: line.debitPaise ?? 0,
				creditPaise: line.creditPaise ?? 0,
			})),
			source: { number: null, ...request.source },
			idempotencyKey: request.idempotencyKey,
			totalPaise: request.lines.reduce((sum, line) => sum + (line.debitPaise ?? 0), 0),
			createdBy: by,
			createdAt: NOW.toISOString(),
		});
		await this.store.insertVoucher(voucher, context);
		await this.listener(voucher, context, undefined);
		return voucher;
	}
}

/** One API copy: its own services over the shared database. */
function copy() {
	const tx = new MongoTransactionManager();
	const repo = new MongoCashRepository();
	const store = new MongoCashMoveRepository();
	const books = new Books();
	const log = { append: async () => undefined };
	const places = { list: async () => [{ id: 'loc_gar', name: 'Gariahat store', active: true }] };
	const templates = {
		limitOn: async (key: string) => (key === 'cash_receipt_one_person' ? 200_000 : 10_000),
		ruleSetEntries: async () => [],
		rulesOn: async (setCode: string, day: string) =>
			entriesInForce(CASH_EXCEPTIONS.entries, day).map((entry) => ({ entry, ref: { setCode, version: 1 } })),
	};
	const cash = new CashService(
		repo,
		tx,
		{ findById: async () => null, list: async () => ({ items: [], meta: { total: 0 } }) } as never,
		places as never,
		new MongoGeneralLedgerRepository(),
		books as never,
		{ scope: async () => ({ all: true, ids: [] }) } as never,
		log as never,
		{
			list: async () =>
				[
					{ id: 'bank', ledgerId: 'led_hdfc', shortName: 'HDFC', active: true, locationIds: ['loc_gar'] },
				] as never,
		},
		store,
		null,
		null,
		null,
		null,
		new LateCashEntries(
			repo,
			new MongoGeneralLedgerRepository(),
			books as never,
			{ holdersOf: async () => [] },
			{ findById: async () => null },
			log,
		),
	);
	cash.onModuleInit();
	const moves = new CashMovesService(store, repo, places as never, tx, cash, books as never, log as never);
	const payments = new CashPayments(
		repo,
		{ findById: async () => RIDER } as never,
		templates as never,
		books as never,
		cash,
	);
	const petty = new PettyService(
		repo,
		tx,
		places as never,
		{ getRegistration: async () => null } as never,
		cash,
		books as never,
		templates as never,
		{ issue: async () => `PC/${(numbered += 1)}` } as never,
		log as never,
		{
			photoKeys: async (id: string | null) => (id ? [`photo:${id}`] : []),
			paperKeys: async () => [],
			refuseIfSeen: async () => undefined,
			hold: async () => undefined,
			rethrow: () => (error: unknown) => Promise.reject(error),
		} as never,
		payments,
	);
	return { tx, repo, store, books, moves, petty, payments, limit: new CashReceiptLimit(repo, templates as never) };
}

const code = (error: unknown): string => {
	const response = (error as { response?: { message?: string } }).response;
	return response?.message ?? String(error);
};
/** What the losing copies said, and how many won. */
async function race(count: number, call: (index: number) => Promise<unknown>) {
	const results = await raceAtOnce(count, call);
	return {
		won: results.filter((result) => result.ok).length,
		lost: results.flatMap((result) => (result.ok ? [] : [code(result.error)])),
	};
}

describe.skipIf(!hasMongoEnv())('cash paid and taken at the same moment, on the replica set', () => {
	const first = copy();
	const balance = async (ledgerId: string) => {
		const { booked } = await first.repo.ledgerDays(ledgerId, '');
		return booked.days.reduce((sum, day) => sum + day.paise, booked.beforePaise);
	};
	const cashIn = (into: CashBox, paise: number) =>
		first.tx.withTransaction((context) =>
			first.books.post(
				{
					kind: 'receipt',
					date: TODAY,
					narration: 'Counter sale',
					lines: [
						{ ledger: { id: into.ledgerId }, locationId: 'loc_gar', debitPaise: paise },
						{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', creditPaise: paise },
					],
					source: { type: 'counterSale', id: `sale_${into.id}` },
					idempotencyKey: `sale:${into.id}`,
				},
				context,
			),
		);
	const deposit = (id: string, amountPaise: number) =>
		first.store.insert(
			CashMoveRequest.parse({
				id,
				kind: 'bank_deposit',
				boxId: TILL.id,
				boxName: TILL.name,
				locationId: 'loc_gar',
				toId: 'led_hdfc',
				toName: 'HDFC',
				amountPaise,
				status: 'waiting',
				madeBy: 'adm_priya',
				madeByName: 'Priya Sen',
				makerRank: 0,
				madeAt: NOW.toISOString(),
			}),
		);

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		if (getMongoose().connection.name !== 'saha_textile_cash_once_test') throw new Error('not the test database');
		await Promise.all(
			[
				CashBoxModel,
				CashMoveRequestModel,
				CashSheetModel,
				CashSheetLineModel,
				CashTurnModel,
				JournalLineModel,
				JournalVoucherModel,
				PaymentModel,
				PettyExpenseModel,
				OrderModel,
				SupplierModel,
				SupplierPaymentModel,
			].map(async (model) => {
				await model.createCollection();
				await model.createIndexes();
			}),
		);
	});
	beforeEach(async () => {
		await getMongoose().connection.db?.command({ ping: 1 });
		await Promise.all(
			[
				CashBoxModel,
				CashMoveRequestModel,
				CashSheetModel,
				CashSheetLineModel,
				CashTurnModel,
				JournalLineModel,
				JournalVoucherModel,
				PaymentModel,
				PettyExpenseModel,
				OrderModel,
				SupplierModel,
				SupplierPaymentModel,
			].map((model) => model.collection.deleteMany({})),
		);
		await first.repo.saveBox(TILL);
		await first.repo.saveBox(SECOND);
	});
	afterAll(async () => {
		await disconnectMongo();
	});

	it('approves one of two deposits that together pass what the box holds', async () => {
		await cashIn(TILL, 100_000);
		await deposit('cmv_1', 60_000);
		await deposit('cmv_2', 60_000);
		const { won, lost } = await race(2, (index) => copy().moves.decide(`cmv_${index + 1}`, true, '', manager, NOW));
		expect([won, lost]).toEqual([1, ['cash_box_short_by']]);
		expect(await balance(TILL.ledgerId)).toBe(40_000);
		expect((await first.store.list({ statuses: ['waiting'] })).length).toBe(1);
	});

	it('posts one deposit approved twice at once a single time', async () => {
		await cashIn(TILL, 100_000);
		await deposit('cmv_1', 60_000);
		const { won, lost } = await race(3, () => copy().moves.decide('cmv_1', true, '', manager, NOW));
		expect(won).toBe(1);
		expect(new Set(lost)).toEqual(new Set(['cash_move_changed']));
		expect(await balance(TILL.ledgerId)).toBe(40_000);
	});

	it('posts one of two refunds that together pass what the till holds', async () => {
		await cashIn(TILL, 100_000);
		const { won, lost } = await race(2, async (index) => {
			const mine = copy();
			return mine.tx.withTransaction((context) =>
				mine.books.post(
					{
						kind: 'payment',
						date: TODAY,
						narration: 'Refund',
						lines: [
							{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', debitPaise: 60_000 },
							{ ledger: { id: TILL.ledgerId }, locationId: 'loc_gar', creditPaise: 60_000 },
						],
						source: { type: 'creditNoteRefund', id: `cn${index}` },
						idempotencyKey: `refund:${index}`,
					},
					context,
				),
			);
		});
		expect([won, lost]).toEqual([1, ['cash_box_below_zero']]);
		expect(await balance(TILL.ledgerId)).toBe(40_000);
	});

	/** One entry on Cash of an API copy of its own: cash in when `paise` is above nothing, out when below. */
	const onCash = (id: string, paise: number, days: { date: string; ownDate?: string } = { date: TODAY }) => {
		const mine = copy();
		return mine.tx.withTransaction((context) =>
			mine.books.post(
				{
					kind: paise > 0 ? 'receipt' : 'payment',
					...days,
					narration: id,
					lines: [
						{
							ledger: { id: CASH },
							locationId: 'loc_gar',
							...(paise > 0 ? { debitPaise: paise } : { creditPaise: -paise }),
						},
						{
							ledger: { id: 'led_debtors' },
							locationId: 'loc_gar',
							...(paise > 0 ? { creditPaise: paise } : { debitPaise: -paise }),
						},
					],
					source: { type: 'paymentVoucher', id },
					idempotencyKey: `on-cash:${id}`,
				},
				context,
			),
		);
	};

	it('posts one of two bills that together pass what Cash holds, a ledger with no box', async () => {
		await onCash('in', 100_000);
		const { won, lost } = await race(2, (index) => onCash(`bill_${index}`, -60_000));
		expect([won, lost]).toEqual([1, ['cash_box_below_zero']]);
		expect(await balance(CASH)).toBe(40_000);
	});

	it('judges a payment typed late by its own day, though the books take it on a later one', async () => {
		// ₹1,000 came in on the 20th; a payment of the 10th, booked on the 20th because its month was shut.
		await onCash('in', 100_000);
		await expect(onCash('late', -60_000, { date: TODAY, ownDate: '2031-04-10' })).rejects.toMatchObject({
			response: {
				message: 'cash_box_below_zero',
				issues: [{ params: { box: 'Cash', day: '2031-04-10', shortINR: 600 } }],
			},
		});
		expect(await balance(CASH)).toBe(100_000);
	});

	/** Both boxes with ₹20,000 and their sheet open. */
	const openBoxes = async () => {
		await cashIn(TILL, 2_000_000);
		await cashIn(SECOND, 2_000_000);
		for (const [id, of] of [
			['sh_1', TILL],
			['sh_2', SECOND],
		] as const)
			await first.repo.insertSheet({
				id,
				boxId: of.id,
				locationId: 'loc_gar',
				date: TODAY,
				status: 'open',
				openedAt: NOW.toISOString(),
				openedBy: 'adm_priya',
				opening: { rows: [], totalPaise: 0, at: NOW.toISOString(), by: 'adm_priya' },
				openingExpectedPaise: 0,
				carried: [],
				counts: [],
				closedAt: null,
				closedBy: null,
				closedLate: false,
				expectedAtClosePaise: null,
				differencePaise: null,
				settlement: null,
				version: 0,
				updatedAt: NOW.toISOString(),
			});
	};
	const petty = (index: number, more: { cashOverLimit?: string; amountPaise?: number } = {}) =>
		copy().petty.pay(
			{
				boxId: index ? SECOND.id : TILL.id,
				headLedgerId: 'led_conv',
				amountPaise: 600_000,
				// The same person, typed two ways.
				paidTo: index ? 'bike  courier rider' : 'Bike Courier Rider',
				whatFor: 'Deliveries',
				billMediaId: 'med_bill',
				gst: null,
				...more,
			},
			manager,
			NOW,
		);
	/** A bill of the same person paid in cash, as the pay steps do it: judged first, then saved, in one transaction. */
	const bill = (id: string, amountINR: number, pick: string | null = null) => {
		const mine = copy();
		return mine.tx.withTransaction(async (context) => {
			const cashOverLimit = await mine.payments.answerFor(
				{
					day: TODAY,
					to: { supplierId: RIDER.id, name: 'As typed on the bill' },
					cashINR: amountINR,
					pick,
					by: 'adm_meera',
					at: NOW.toISOString(),
				},
				context,
			);
			await new MongoSupplierPaymentRepository().save(
				SupplierPayment.parse({
					id,
					supplierId: RIDER.id,
					purchaseEntryId: 'pe_1',
					amountINR,
					paidOn: TODAY,
					mode: 'cash',
					reference: null,
					proofAssetId: null,
					createdBy: 'adm_meera',
					createdAt: NOW.toISOString(),
					reversedAt: null,
					reversedBy: null,
					reverseReason: null,
					cashOverLimit,
				}),
				context,
			);
			return cashOverLimit;
		});
	};

	it('pays one of two petty payments to one person that together pass the day’s limit, from two boxes', async () => {
		await openBoxes();
		const { won, lost } = await race(2, (index) => petty(index));
		expect([won, lost]).toEqual([1, ['cash_payment_over_limit']]);
		const paid = await first.repo.cashPaid(TODAY, TODAY);
		expect(paid.map((row) => [row.paise, row.answer])).toEqual([[600_000, null]]);
	});

	it('asks about one of a bill and a petty payment to one person at once, and keeps the answer given', async () => {
		await openBoxes();
		await SupplierModel.collection.insertOne({
			_id: RIDER.id as never,
			legalName: RIDER.legalName,
			pan: RIDER.pan,
		});
		const { won, lost } = await race(2, (index) => (index ? petty(0) : bill('pay_1', 6_000)));
		expect([won, lost]).toEqual([1, ['cash_payment_over_limit']]);
		// Sent again with the answer: kept with the limit, what was paid before it, who and when.
		await expect(bill('pay_2', 5_000, 'not_deductible')).resolves.toEqual({
			exception: null,
			limitINR: 10_000,
			paidBeforeINR: 6_000,
			at: NOW.toISOString(),
			by: 'adm_meera',
		});
		await expect(petty(1, { cashOverLimit: 'cottage_producer', amountPaise: 550_000 })).resolves.toMatchObject({
			cashOverLimit: {
				exception: { key: 'cottage_producer', ruleSet: 'RS-CASH-EXCEPTIONS' },
				paidBeforeINR: 11_000,
			},
		});
		// An exception with a limit of its own is not offered above it, and an unknown one never.
		await expect(bill('pay_3', 19_000, 'goods_transporter')).rejects.toMatchObject({
			response: { message: 'cash_exception_not_offered' },
		});
		const paid = await first.repo.cashPaid(TODAY, TODAY);
		expect(paid.reduce((sum, row) => sum + row.paise, 0)).toBe(1_650_000);
	});

	it('takes one of two cash sales to one buyer that together reach the income-tax limit, from two tills', async () => {
		const payments = new MongoOrderPaymentRepository();
		// One buyer known by a mobile at one till and by the same mobile with its country code at the other.
		const mobiles = ['9830012345', '+91 98300 12345'];
		const take = async (index: number, cashINR: number) => {
			const mine = copy();
			const buyer = { customerId: null, businessId: null, gstin: null, mobile: mobiles[index % 2] as string };
			return mine.tx.withTransaction(async (context) => {
				await mine.limit.refuseOver({ day: TODAY, buyer, cashINR }, context);
				const orderId = `ord_${index}_${cashINR}`;
				await OrderModel.collection.insertOne(
					{ _id: orderId as never, orderNumber: orderId, buyer, status: 'delivered' },
					{ session: (context as { session?: never }).session },
				);
				await payments.save(
					OrderPayment.parse({
						id: `pay_${orderId}`,
						orderId,
						method: 'cash',
						state: 'received',
						amountINR: cashINR,
						currency: 'INR',
						amount: cashINR,
						reference: null,
						receivedOn: TODAY,
						recordedBy: 'adm_priya',
						recordedAt: NOW.toISOString(),
					}),
					context,
				);
				return orderId;
			});
		};
		const { won, lost } = await race(2, (index) => take(index, 120_000));
		expect([won, lost]).toEqual([1, ['cash_receipt_over_limit']]);
		const taken = await first.repo.cashReceivedOn(TODAY);
		expect(taken.reduce((sum, row) => sum + row.paise, 0)).toBe(12_000_000);
		// The limit itself is refused, and a rupee under it is taken.
		await expect(take(0, 80_000)).rejects.toMatchObject({
			response: { issues: [{ params: { limitINR: 200_000, takenINR: 120_000 } }] },
		});
		await expect(take(0, 79_999)).resolves.toBeTruthy();
	});

	/** ₹1,000 came into the till on 17 May. */
	const saleBefore = () =>
		first.tx.withTransaction((context) =>
			first.books.post(
				{
					kind: 'receipt',
					date: '2031-05-17',
					narration: 'Counter sale',
					lines: [
						{ ledger: { id: TILL.ledgerId }, locationId: 'loc_gar', debitPaise: 100_000 },
						{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', creditPaise: 100_000 },
					],
					source: { type: 'counterSale', id: 'sale_17' },
					idempotencyKey: 'counterSale:17',
				},
				context,
			),
		);
	/** The till's sheet of 18 May, counted at ₹700 where ₹1,000 should have been, and closed. */
	const closedShort = (more: Partial<CashSheet> = {}) =>
		first.repo.insertSheet({
			id: 'sh_18',
			boxId: TILL.id,
			locationId: 'loc_gar',
			date: '2031-05-18',
			status: 'difference',
			openedAt: '2031-05-18T05:00:00.000Z',
			openedBy: 'adm_priya',
			opening: { rows: [], totalPaise: 100_000, at: '2031-05-18T05:00:00.000Z', by: 'adm_priya' },
			openingExpectedPaise: 100_000,
			carried: [],
			counts: [{ rows: [], totalPaise: 70_000, at: '2031-05-18T15:00:00.000Z', by: 'adm_priya' }],
			closedAt: '2031-05-18T15:00:00.000Z',
			closedBy: 'adm_priya',
			closedLate: false,
			expectedAtClosePaise: 100_000,
			differencePaise: -30_000,
			settlement: null,
			version: 0,
			updatedAt: '2031-05-18T15:00:00.000Z',
			...more,
		});
	/** Two people at the counter enter a payment of 18 May at the same moment. */
	const twoLatePayments = (paise: number) =>
		race(2, (index) => {
			const mine = copy();
			const cashier = { ...manager, userId: `adm_${index}`, permissions: ['cash.count'] };
			return runWithRequest({ id: `req_${index}`, principal: cashier, headers: {} } as never, () =>
				mine.tx.withTransaction((context) =>
					mine.books.post(
						{
							kind: 'payment',
							date: '2031-05-18',
							narration: 'Paid a supplier',
							lines: [
								{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', debitPaise: paise },
								{ ledger: { id: TILL.ledgerId }, locationId: 'loc_gar', creditPaise: paise },
							],
							source: { type: 'supplierPayment', id: `late_${index}` },
							idempotencyKey: `latePayment:${index}`,
						},
						context,
						cashier.userId,
					),
				),
			);
		});

	it('takes one of two late payments that together pass what the closed sheet was short', async () => {
		await saleBefore();
		await closedShort();
		const { won, lost } = await twoLatePayments(20_000);
		// The second is judged on the ₹100 the first left, not on the ₹300 the count found.
		expect([won, lost]).toEqual([1, ['cash_sheet_shut_ask']]);
		const sheet = await first.repo.sheet('sh_18');
		expect(sheet).toMatchObject({ status: 'difference', differencePaise: -30_000, version: 1 });
		expect(sheet?.explained?.map((row) => [row.outPaise, row.enteredOn])).toEqual([[20_000, TODAY]]);
		expect((await first.repo.linesOf('sh_18')).map((row) => [row.outPaise, row.enteredOn])).toEqual([
			[20_000, TODAY],
		]);
		expect(await balance(TILL.ledgerId)).toBe(80_000);
	});

	it('turns back what was written off once, for the late payment that explains it', async () => {
		await saleBefore();
		const written = await first.tx.withTransaction((context) =>
			first.books.post(
				{
					date: '2031-05-19',
					narration: 'Cash short settled',
					lines: [
						{ ledger: { role: 'cash_short_over' }, locationId: 'loc_gar', debitPaise: 30_000 },
						{ ledger: { id: TILL.ledgerId }, locationId: 'loc_gar', creditPaise: 30_000 },
					],
					source: { type: 'cashSettlement', id: 'sh_18' },
					idempotencyKey: 'cashSettlement:sh_18',
				},
				context,
			),
		);
		await closedShort({
			status: 'settled',
			settlement: {
				how: 'write_off',
				note: '',
				at: '2031-05-19T05:00:00.000Z',
				by: 'adm_meera',
				voucherId: written.id,
				recount: null,
				ledgerId: null,
				bankLedgerId: null,
				depositSlip: null,
				depositDate: null,
				staffUserId: null,
				staffName: null,
				repayBy: null,
				policeReport: null,
				insured: false,
				noteDetails: null,
				suspenseUntil: null,
				releaseVoucherId: null,
			},
		});
		const { won, lost } = await twoLatePayments(30_000);
		expect([won, lost]).toEqual([1, ['cash_sheet_shut_ask']]);
		expect(await first.repo.sheet('sh_18')).toMatchObject({ status: 'settled', settlement: null });
		// ₹1,000, less the ₹300 written off, back again once, less the ₹300 paid.
		const { booked } = await first.repo.ledgerDays('role_cash_short_over', '');
		expect(booked.days.reduce((sum, day) => sum + day.paise, booked.beforePaise)).toBe(0);
		expect(await balance(TILL.ledgerId)).toBe(70_000);
	});
});
