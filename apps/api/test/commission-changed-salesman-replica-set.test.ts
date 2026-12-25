import {
	CommissionEntryModel,
	CreditNoteModel,
	MongoAdminOrderRepository,
	MongoCommissionRepository,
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
import {
	CommissionRuleSetBody,
	CreditNote,
	Order,
	OrderSettings,
	TaxInvoice,
	type CommissionEntry,
	type CommissionRuleSetVersion,
	type Employee,
} from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { CommissionEntriesService } from '../src/commission/commission-entries.service';
import { ReturnsService } from '../src/returns/returns.service';

/**
 * A credit note undone on a counter bill whose salesman was changed, on the real replica set: the returns service
 * cancels the note or issues its debit note, and the commission follows in that same transaction. Orders, credit notes,
 * commission entries and transactions are the Mongo repositories; the books and the people are counted stand-ins.
 * Each "copy" is its own set of services over the one test database.
 *
 * Two cotton sarees of ₹1,000 taxable, 5%: ₹50 a saree. Asha Roy sold them; Bijoy Das takes the bill over.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/commission-changed-salesman-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_commission_salesman';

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
const SHOP = 'loc_mad';
const people = new Map(
	(
		[
			['emp_asha', 'Asha Roy'],
			['emp_bijoy', 'Bijoy Das'],
		] as const
	).map(([id, name]) => [
		id as string,
		{ id, name, code: '', designation: '', department: '', locationId: SHOP, joinedOn: '2025-04-01', leftOn: null },
	]),
) as unknown as Map<string, Employee>;
const RULES: CommissionRuleSetVersion = {
	ruleSetId: 'crs_shop',
	version: 1,
	body: CommissionRuleSetBody.parse({
		steps: [
			{
				id: 'each',
				node: {
					kind: 'result',
					id: 'rate',
					result: { kind: 'percent', percent: 5, pay: { after: 'saleMonth' } },
				},
			},
		],
	}),
	activatedAt: '2026-04-01T00:00:00.000Z',
	activatedBy: null,
	acceptedChanges: [],
};

const ORDER = () =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000101',
		currency: 'INR',
		lines: [
			{
				lineId: 'cotton',
				productId: 'p_cotton',
				title: { en: 'Cotton saree' },
				sku: 'COT-1',
				quantity: 2,
				unitPriceINR: 1_050,
				unitPricePaid: 1_050,
				lineTotalINR: 2_100,
				lineTotalPaid: 2_100,
			},
		],
		subtotalINR: 2_100,
		subtotalPaid: 2_100,
		totalINR: 2_100,
		totalPaid: 2_100,
		status: 'delivered',
		paymentStatus: 'paid',
		channel: 'counter',
		buyer: { kind: 'person', name: 'Walk-in' },
		shipsFromLocationId: SHOP,
		salesman: { employeeId: 'emp_asha', name: 'Asha Roy', code: '', commissionOn: true },
		createdAt: '2026-12-02T05:00:00.000Z',
	});
const party = { name: 'Walk-in', gstin: null, address: 'Kolkata', stateCode: '19' };
const goods = (quantity: number) => ({
	lineId: 'cotton',
	sku: 'COT-1',
	title: 'Cotton saree',
	hsn: '5208',
	quantity,
	unitPriceINR: 1_050,
	ratePercent: 5,
	taxableINR: 1_000 * quantity,
	cgstINR: 25 * quantity,
	sgstINR: 25 * quantity,
	totalINR: 1_050 * quantity,
});
const INVOICE = TaxInvoice.parse({
	id: 'ti_1',
	number: 'TI/26-27/000145',
	date: '2026-12-02',
	gstRegistrationId: 'reg_wb',
	gstin: '19DBYPS6736R1ZZ',
	locationId: SHOP,
	orderId: 'ord_1',
	orderNumber: 'ST-2612-000101',
	seller: { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Barasat', stateCode: '19' },
	buyer: party,
	placeOfSupply: '19',
	interState: false,
	lines: [goods(2)],
	shippingINR: 0,
	taxableINR: 2_000,
	cgstINR: 50,
	sgstINR: 50,
	igstINR: 0,
	roundOffINR: 0,
	totalINR: 2_100,
	createdAt: '2026-12-02T05:00:00.000Z',
});
/** An issued credit note for one of the two sarees. */
const noteFor = (id: string) =>
	CreditNote.parse({
		id,
		number: `CN/26-27/${id}`,
		status: 'issued',
		kind: 'goods_returned',
		date: '2026-12-22',
		invoiceId: 'ti_1',
		invoiceNumber: 'TI/26-27/000145',
		invoiceDate: '2026-12-02',
		gstRegistrationId: 'reg_wb',
		gstin: '19DBYPS6736R1ZZ',
		locationId: SHOP,
		orderId: 'ord_1',
		orderNumber: 'ST-2612-000101',
		buyer: party,
		placeOfSupply: '19',
		interState: false,
		reason: 'Changed their mind',
		refundTo: 'original_payment',
		lines: [goods(1)],
		taxableINR: 1_000,
		cgstINR: 25,
		sgstINR: 25,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 1_050,
		deadline: '2027-11-30',
		refund: { status: 'due' },
		createdAt: '2026-12-22T05:00:00.000Z',
		issuedAt: '2026-12-22T05:00:00.000Z',
	});
const owner = { userId: 'adm_owner', permissions: ['order.edit', 'accounts.lock'] } as never;

describe.skipIf(!hasMongoEnv())('commission of a bill that changed hands, on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const notes = new MongoCreditNoteRepository();
	const entries = new MongoCommissionRepository();
	const tx = new MongoTransactionManager();
	const models = [
		OrderModel,
		CreditNoteModel,
		CommissionEntryModel,
		PaymentModel,
		RefundVoucherModel,
	] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;

	/** One API copy; `money: false` leaves the order's own money out, so only the commission writes the order. */
	function copy({ money = true } = {}) {
		const ledger = {
			post: async (request: { idempotencyKey: string }) => ({
				id: `jv_${request.idempotencyKey}`,
				number: 'JV/1',
			}),
			isSuperAdmin: async () => true,
			chart: async () => ({
				groups: [],
				ledgers: [
					{ id: 'led_exp', roles: ['sales_commission'], active: true },
					{ id: 'led_hold', roles: ['commission_on_hold'], active: true },
				],
			}),
		};
		const repo = new MongoCommissionRepository();
		const commission = new CommissionEntriesService(
			Object.assign(repo, {
				versionsOf: async () => [RULES],
				findRuleSet: async () => ({ id: 'crs_shop', name: 'Shop' }),
				listExceptions: async () => [],
				getSettings: async () => ({
					enabled: true,
					shops: [{ locationId: SHOP, enabled: true, ruleSetId: 'crs_shop' }],
				}),
			}) as never,
			{ get: async (id: string) => people.get(id) ?? null },
			orders,
			{ get: async () => INVOICE, listForOrder: async () => [INVOICE] },
			notes,
			{ get: async () => null },
			ledger as never,
			tx,
			{ append: async () => undefined } as never,
			{ scope: async () => ({ all: true, ids: [], current: null }) } as never,
			{ findById: async () => null } as never,
		);
		const payments = new MongoOrderPaymentRepository();
		const vouchers = new MongoRefundVoucherRepository();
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
		const returns = new (ReturnsService as unknown as new (...parts: unknown[]) => ReturnsService)(
			orders,
			{ listByOrder: async () => [] },
			{ listForOrder: async () => [INVOICE], get: async () => INVOICE },
			{ get: async () => null, listForOrder: async () => [], save: async () => undefined },
			notes,
			{ insert: async () => undefined, listForOrder: async () => [] },
			{ move: async () => ({ ledgerId: 'l' }), consumeLayer: async () => undefined },
			{ createLayer: async (layer: object) => layer },
			{ save: async () => undefined, findById: async () => null },
			{ listForProduct: async () => [{ id: 'v', isBaseVariant: true }] },
			{ get: async () => null },
			{ list: async () => [] },
			{ list: async () => [] },
			{ append: async () => undefined },
			tx,
			{ issue: async () => 'DN/26-27/000001' },
			ledger,
			payments,
			{ append: async (entry: object) => entry, forDocument: async () => [] },
			vouchers,
			...Array<null>(7).fill(null),
			money ? admin : null,
			commission,
		);
		return { commission, returns };
	}

	/** The bill as sold, and a credit note issued on it. Asha's ₹100 was paid in December's first run when asked. */
	async function start(options: { paid?: boolean; notes?: string[] } = {}) {
		await Promise.all(models.map((model) => model.deleteMany({})));
		await orders.create(ORDER(), null);
		const { commission } = copy();
		const salesman = people.get('emp_asha') as Employee;
		await tx.withTransaction(async (context) =>
			commission.earn(
				{
					order: (await orders.findById('ord_1')) as Order,
					invoice: INVOICE,
					salesman,
					decision: { on: true, ruleSetId: 'crs_shop' },
					paidBy: ['cash'],
					at: '2026-12-02T05:00:00.000Z',
					by: null,
					ledgers: null,
				},
				context,
			),
		);
		if (options.paid) {
			const [sold] = (await entries.entriesForOrder('ord_1')) as [CommissionEntry];
			await entries.saveEntry({ ...sold, paidMonth: '2026-12', paidRunId: 'pay_1' }, sold.version);
		}
		for (const id of options.notes ?? ['cn_1'])
			await tx.withTransaction(async (context) => {
				await notes.insert(noteFor(id), context);
				await commission.takeBack(noteFor(id), 'adm_1', new Date('2026-12-22T05:00:00.000Z'), context);
			});
	}
	/** What each salesman has of the bill: everything earned or paid, less every minus line. */
	const earns = async () => {
		const all = await entries.entriesForOrder('ord_1');
		const of = (id: string) =>
			all
				.filter((e) => e.employeeId === id && !(e.kind === 'takeBack' && e.status === 'cancelled'))
				.reduce((sum, e) => sum + e.amountINR, 0);
		return { asha: of('emp_asha'), bijoy: of('emp_bijoy') };
	};
	const toBijoy = (one: ReturnType<typeof copy>) =>
		one.commission.changeSalesman('ord_1', { employeeId: 'emp_bijoy', reason: 'Wrong name' }, owner, NOW);
	const cancel = (one: ReturnType<typeof copy>, id = 'cn_1') =>
		one.returns.cancel(id, { reason: 'Issued by mistake' }, owner, NOW);
	const why = (error: unknown) =>
		(error as { response?: { message?: string } }).response?.message ?? (error as Error).message;

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await start();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('gives the piece back to the present salesman when the note is cancelled, and when a debit note undoes it', async () => {
		await toBijoy(copy());
		expect(await earns()).toEqual({ asha: 0, bijoy: 50 });
		await cancel(copy());
		expect(await earns()).toEqual({ asha: 0, bijoy: 100 });
		expect((await notes.get('cn_1'))?.status).toBe('cancelled');

		await start({ paid: true });
		await toBijoy(copy());
		await copy().returns.debitNote('cn_1', { reason: 'The buyer kept the piece' }, 'adm_1', NOW);
		expect(await earns()).toEqual({ asha: 0, bijoy: 100 });
		expect((await notes.get('cn_1'))?.debitNoteId).toBeTruthy();
	});

	it.each([
		['not yet paid', false],
		['already paid', true],
	])(
		'never leaves both with the piece when the note is cancelled while the salesman changes, %s',
		async (_, paid) => {
			for (let round = 0; round < 8; round += 1) {
				await start({ paid });
				const [cancelled, changed] = await raceAtOnce<unknown>(2, (index) =>
					index === 0 ? cancel(copy({ money: false })) : toBijoy(copy({ money: false })),
				);
				expect(cancelled?.ok, cancelled?.ok === false ? why(cancelled.error) : '').toBe(true);
				// The change is either made, before or after the cancel, or refused because the bill moved under it.
				if (changed?.ok === false) expect(why(changed.error)).toBe('order_changed');
				expect(await earns()).toEqual(changed?.ok ? { asha: 0, bijoy: 100 } : { asha: 100, bijoy: 0 });
			}
		},
	);

	it('counts every piece once when two credit notes on the bill are cancelled at the same moment', async () => {
		for (let round = 0; round < 4; round += 1) {
			await start({ notes: ['cn_1', 'cn_2'] });
			await toBijoy(copy());
			expect(await earns()).toEqual({ asha: 0, bijoy: 0 });
			const results = await raceAtOnce(2, (index) => cancel(copy({ money: false }), `cn_${index + 1}`));
			expect(results.map((result) => result.ok)).toEqual([true, true]);
			expect(await earns()).toEqual({ asha: 0, bijoy: 100 });
		}
	});

	it('gives the piece back once when the same cancel is pressed twice at the same moment', async () => {
		await toBijoy(copy());
		const results = await raceAtOnce(2, () => cancel(copy()));
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(await earns()).toEqual({ asha: 0, bijoy: 100 });
	});

	it('takes a piece back from the right salesman when it is returned while the salesman changes', async () => {
		for (let round = 0; round < 8; round += 1) {
			await start({ paid: true, notes: [] });
			const [returned, changed] = await raceAtOnce<unknown>(2, (index) => {
				const one = copy();
				if (index === 1) return toBijoy(one);
				return tx.withTransaction(async (context) => {
					if (!(await notes.get('cn_1', context))) await notes.insert(noteFor('cn_1'), context);
					await one.commission.takeBack(noteFor('cn_1'), 'adm_1', NOW, context);
				});
			});
			expect(returned?.ok, returned?.ok === false ? why(returned.error) : '').toBe(true);
			if (changed?.ok === false) expect(why(changed.error)).toBe('order_changed');
			expect(await earns()).toEqual(changed?.ok ? { asha: 0, bijoy: 50 } : { asha: 50, bijoy: 0 });
		}
	});
});
