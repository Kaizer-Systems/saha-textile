import {
	CommissionEntryModel,
	MongoCommissionRepository,
	MongoPayrollRunRepository,
	MongoTransactionManager,
	PayrollRunModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { Attendance, CommissionEntry, CreditNote, Employee, Order, TaxInvoice } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CommissionEntriesService } from '../src/commission/commission-entries.service';
import { CommissionPayrollService } from '../src/commission/commission-payroll.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';

/**
 * Sales commission raced on the real replica set (Salesman and commission brief; owner's rule "right with any number of
 * copies"). Each "copy" is its own set of services over the same test database, started together outside any session.
 * The commission entries, the payroll runs and the transactions are the real Mongo repositories with their real
 * indexes; the books and the people are counted stand-ins.
 *
 * A double press, a retry and two API copies each end with the money moved once:
 * - a payroll run approved twice at the same moment: one approval, each entry marked paid once;
 * - two months' runs, both prepared on the same entry, approved at the same moment: the entry is paid by one of them
 *   and the other is refused;
 * - the same counter bill's commission written twice: one set of entries;
 * - the same credit note's take-back run twice: an unpaid entry is cut once; a paid one gets one minus line.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/commission-races-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_commission_races';

// Dropping the database and building its indexes takes longer than the usual limit while other files run beside it.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const SHOP = 'loc_mad';
const at = '2026-11-02T06:30:00.000Z';
/** A payroll step as the screen sends it. */
const stepTo = (to: 'approved' | 'posted', version: number) => ({ to, version, bankLedgerId: null, paidOn: null });
const ca = { userId: 'adm_ca', permissions: ['payroll.approve', 'accounts.lock'] } as never;
const SALESMAN: Employee = {
	id: 'emp_sohini',
	name: 'Sohini Pal',
	code: 'E015',
	designation: '',
	department: '',
	userId: null,
	locationId: SHOP,
	joinedOn: '2025-04-01',
	leftOn: null,
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'new',
	dateOfBirth: null,
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: true,
	esiOn: true,
	structure: { basic: 9_000, da: 0, hra: 0, special: 9_000, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: at,
	updatedAt: at,
	version: 0,
};

const entry = (id: string, amountINR: number, over: Partial<CommissionEntry> = {}): CommissionEntry => ({
	id,
	kind: 'earned',
	key: `earn:sale:ord_1:${id}:each-line`,
	employeeId: SALESMAN.id,
	employeeName: SALESMAN.name,
	employeeCode: SALESMAN.code,
	locationId: SHOP,
	orderId: 'ord_1',
	orderNumber: 'ST-2611-000001',
	invoiceId: 'ti_1',
	invoiceNumber: 'TI/26-27/000381',
	lineId: id,
	stepId: 'each-line',
	itemTitle: 'Cotton saree',
	saleDate: '2026-11-02',
	taxableINR: 3_047.62,
	amountINR,
	earnedINR: amountINR,
	ruleSetId: null,
	ruleSetName: '',
	ruleSetVersion: null,
	trace: null,
	saleFacts: null,
	payDate: '2026-11-09',
	paidMonth: null,
	paidRunId: null,
	cuts: [],
	takesBack: null,
	recovered: [],
	status: 'open',
	writtenOffBy: null,
	createdAt: at,
	createdBy: null,
	version: 0,
	...over,
});

/** The month's sheet, locked: every day paid. */
const sheet = (month: string): Attendance => ({
	month,
	daysInMonth: 30,
	rows: [{ employeeId: SALESMAN.id, paidDays: 30, leaveTaken: 0, note: '' }],
	lockedAt: at,
	lockedBy: 'adm_clerk',
	version: 1,
});

describe.runIf(hasMongoEnv())('sales commission raced on the replica set', () => {
	const tx = new MongoTransactionManager();
	const repo = new MongoCommissionRepository();

	/** One API copy's payroll: its own services over the shared database. */
	const payrollCopy = () =>
		new PayrollService(
			{ list: async () => [SALESMAN], get: async () => SALESMAN } as never,
			{ get: async (month: string) => sheet(month), save: async (saved: Attendance) => saved } as never,
			new MongoPayrollRunRepository(),
			{ chart: async () => ({ groups: [], ledgers: [] }) } as never,
			new MongoTransactionManager(),
			{ append: async () => undefined } as never,
			{
				forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
				usedBy: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
			} as never,
			{ list: async () => [] } as never,
			{ issue: async () => 'PS/26-27/000001' } as never,
			null,
			null,
			new CommissionPayrollService(new MongoCommissionRepository()),
		);

	const ORDER = {
		id: 'ord_1',
		orderNumber: 'ST-2611-000001',
		channel: 'counter',
		shipsFromLocationId: SHOP,
		buyer: { gstin: null },
		revision: 0,
		history: [],
		salesman: { employeeId: SALESMAN.id, name: SALESMAN.name, code: SALESMAN.code, commissionOn: true },
		lines: [{ lineId: 'cotton', productId: 'p_cotton', categoryIds: [], quantity: 2 }],
	} as unknown as Order;
	const INVOICE = {
		id: 'ti_1',
		number: 'TI/26-27/000381',
		date: '2026-11-02',
		locationId: SHOP,
		orderId: 'ord_1',
		status: 'issued',
		lines: [
			{
				lineId: 'cotton',
				title: 'Cotton saree',
				quantity: 2,
				unit: 'PCS',
				unitPriceINR: 1_600,
				taxableINR: 3_047.62,
			},
		],
	} as unknown as TaxInvoice;
	const NOTE = {
		id: 'cn_1',
		number: 'CN/26-27/000012',
		status: 'issued',
		debitNoteId: null,
		kind: 'goods_returned',
		date: '2026-11-05',
		invoiceId: 'ti_1',
		orderId: 'ord_1',
		locationId: SHOP,
		lines: [{ lineId: 'cotton', quantity: 1, delivery: false }],
	} as unknown as CreditNote;

	/** One API copy's commission entries service; `posted` counts the books entries by key. */
	const entriesCopy = (posted: string[]) =>
		new CommissionEntriesService(
			new MongoCommissionRepository(),
			{ get: async () => SALESMAN } as never,
			{ findById: async () => ORDER, update: async (order: Order) => order } as never,
			{ get: async () => INVOICE, listForOrder: async () => [INVOICE] } as never,
			{ listForInvoice: async () => [NOTE] } as never,
			{ get: async () => ({ windowDays: 7 }) } as never,
			{
				chart: async () => ({
					groups: [],
					ledgers: [
						{ id: 'led_exp', roles: ['sales_commission'], active: true },
						{ id: 'led_hold', roles: ['commission_on_hold'], active: true },
					],
				}),
				addLedger: async () => ({ id: 'led_new' }),
				post: async (request: { idempotencyKey: string }) => void posted.push(request.idempotencyKey),
			} as never,
			new MongoTransactionManager(),
			{ append: async () => undefined } as never,
			{ scope: async () => ({ all: true, ids: [], current: null }) } as never,
			{ findById: async () => null } as never,
		);

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await CommissionEntryModel.syncIndexes();
		await PayrollRunModel.syncIndexes();
	});

	beforeEach(async () => {
		await CommissionEntryModel.deleteMany({});
		await PayrollRunModel.deleteMany({});
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('approves a run once when Approve is pressed twice at the same moment, and marks each entry paid once', async () => {
		const cotton = entry('cotton', 45.71);
		await repo.insertEntries([cotton]);
		await payrollCopy().prepare('2026-11');
		const results = await raceAtOnce(2, () => payrollCopy().step('2026-11', stepTo('approved', 0), ca));
		expect(results.filter((r) => r.ok)).toHaveLength(1);
		const [saved] = await repo.entriesForOrder('ord_1');
		// Paid by the one approval: its version moved once, from the entry as written.
		expect(saved).toMatchObject({
			paidMonth: '2026-11',
			paidRunId: (await new MongoPayrollRunRepository().get('2026-11'))?.id,
			version: 1,
		});
		expect((await new MongoPayrollRunRepository().get('2026-11'))?.status).toBe('approved');
	});

	it('lets one of two months’ runs prepared on the same entry pay it, and refuses the other', async () => {
		const cotton = entry('cotton', 45.71);
		await repo.insertEntries([cotton]);
		const runs = new MongoPayrollRunRepository();
		await payrollCopy().prepare('2026-11');
		await payrollCopy().prepare('2026-12');
		const results = await raceAtOnce(2, (index) =>
			payrollCopy().step(index === 0 ? '2026-11' : '2026-12', stepTo('approved', 0), ca),
		);
		expect(results.filter((r) => r.ok)).toHaveLength(1);
		const [saved] = await repo.entriesForOrder('ord_1');
		const statuses = [(await runs.get('2026-11'))?.status, (await runs.get('2026-12'))?.status];
		// One run is approved and the entry names it; the other stays a draft, to be prepared again.
		expect([...statuses].sort()).toEqual(['approved', 'draft']);
		expect(saved?.paidMonth).toBe(statuses[0] === 'approved' ? '2026-11' : '2026-12');
		expect(saved?.version).toBe(1);
	});

	it('writes a counter bill’s commission once when the sale’s commission is written twice at the same moment', async () => {
		const posted: string[] = [];
		const results = await raceAtOnce(2, () =>
			tx.withTransaction((context) =>
				entriesCopy(posted).earn(
					{
						order: ORDER,
						invoice: INVOICE,
						salesman: SALESMAN as never,
						decision: { on: true, ruleSetId: null },
						paidBy: ['cash'],
						at,
						by: 'adm_1',
						ledgers: { expense: 'led_exp', onHold: 'led_hold' },
					},
					context,
				),
			),
		);
		expect(results.filter((r) => r.ok)).toHaveLength(1);
		expect(await CommissionEntryModel.countDocuments({ orderId: 'ord_1' })).toBe(1);
	});

	it('takes a credit note’s commission back once when its take-back runs twice at the same moment', async () => {
		// Not yet paid: the entry is cut once (₹45.71 on two pieces; one comes back, proportional: ₹22.86 left).
		await repo.insertEntries([entry('cotton', 45.71)]);
		const posted: string[] = [];
		const run = () =>
			raceAtOnce(2, () =>
				tx.withTransaction((context) =>
					entriesCopy(posted).takeBack(NOTE, 'adm_1', new Date('2026-11-05T08:00:00.000Z'), context),
				),
			);
		await run();
		const [cut] = await repo.entriesForOrder('ord_1');
		expect(cut).toMatchObject({ amountINR: 22.86, status: 'open' });
		expect(cut?.cuts).toHaveLength(1);

		// Already paid: one minus line for the note, whoever gets there first.
		await CommissionEntryModel.deleteMany({});
		await repo.insertEntries([entry('cotton', 45.71, { paidMonth: '2026-11', paidRunId: 'pay_2026-11' })]);
		await run();
		const after = await repo.entriesForOrder('ord_1');
		expect(after.filter((e) => e.kind === 'takeBack')).toMatchObject([
			{ amountINR: -22.85, key: 'back:cn:cn_1:cotton' },
		]);
		expect(after.find((e) => e.kind === 'earned')).toMatchObject({ amountINR: 45.71, paidMonth: '2026-11' });
	});
});
