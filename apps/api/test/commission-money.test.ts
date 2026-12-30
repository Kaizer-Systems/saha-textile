import type {
	Attendance,
	CommissionEntry,
	CommissionException,
	CommissionRuleSetVersion,
	CommissionSettings,
	CreditNote,
	Employee,
	Order,
	PayrollRun,
	TaxInvoice,
} from '@saha-textile/contracts';
import { PREMADE_COMMISSION_RULE_SETS, addDays, monthEnd } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { CommissionEntriesService } from '../src/commission/commission-entries.service';
import { CommissionPayrollService } from '../src/commission/commission-payroll.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';

/**
 * Sales commission's money, end to end (Salesman and commission brief; decisions S6, S7, S8, S9, R3-5): what a counter
 * bill earns, what a return takes back before and after payout, what a cancelled credit note gives back, what a payroll
 * run pays and deducts, and what each step leaves on the two ledgers. A truth table of amounts, ledgers and states,
 * with the rule that an earning reaches payroll once.
 *
 * The bill: one silk saree at a taxable value of ₹59,047.62 and two cotton sarees at ₹1,523.81 each (₹3,047.62), sold
 * on 2 Nov 2026 by Sohini Pal, under the pre-made set "By the line's value": 1.5% under ₹10,000 paid in the sale's
 * month, 2% to ₹50,000 after 60 days, 2.5% above after 90 days, at most ₹5,000 a bill. Return window: 7 days.
 */

const SHOP = 'loc_mad';
const SALE = '2026-11-02';
const at = '2026-11-02T06:30:00.000Z';
const RULES = PREMADE_COMMISSION_RULE_SETS.find((set) => set.key === 'by-line-value') as {
	body: CommissionRuleSetVersion['body'];
};
const VERSION: CommissionRuleSetVersion = {
	ruleSetId: 'crs_shop',
	version: 1,
	body: RULES.body,
	activatedAt: '2026-04-01T00:00:00.000Z',
	activatedBy: null,
	acceptedChanges: [],
};
const SETTINGS = (enabled: boolean, shopOn = true): CommissionSettings => ({
	enabled,
	switchedAt: null,
	switchedBy: null,
	shops: [{ locationId: SHOP, enabled: shopOn, ruleSetId: 'crs_shop', since: null, updatedBy: null }],
	revision: 1,
	updatedBy: null,
});

const employee = (over: Partial<Employee> = {}): Employee => ({
	name: 'Sohini Pal',
	code: 'E015',
	designation: 'Sales',
	department: 'Shop floor',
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
	id: 'emp_sohini',
	createdAt: at,
	updatedAt: at,
	version: 0,
	...over,
});

const ORDER = {
	id: 'ord_1',
	orderNumber: 'ST-2611-000001',
	channel: 'counter',
	shipsFromLocationId: SHOP,
	buyer: { gstin: null },
	revision: 0,
	history: [],
	createdAt: at,
	salesman: { employeeId: 'emp_sohini', name: 'Sohini Pal', code: 'E015', commissionOn: true },
	lines: [
		{ lineId: 'silk', productId: 'p_silk', categoryIds: ['cat_silk'], mainCategoryId: 'cat_silk', quantity: 1 },
		{ lineId: 'cotton', productId: 'p_cotton', categoryIds: [], mainCategoryId: null, quantity: 2 },
	],
} as unknown as Order;
const INVOICE = {
	id: 'ti_1',
	number: 'TI/26-27/000381',
	date: SALE,
	locationId: SHOP,
	orderId: 'ord_1',
	status: 'issued',
	lines: [
		{
			lineId: 'silk',
			title: 'Pure silk Jamdani saree',
			quantity: 1,
			unit: 'PCS',
			unitPriceINR: 62_000,
			taxableINR: 59_047.62,
		},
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
const creditNote = (id: string, date: string, lines: Array<[string, number]>, over: Partial<CreditNote> = {}) =>
	({
		id,
		number: `CN/26-27/0000${id.slice(-1)}`,
		status: 'issued',
		debitNoteId: null,
		kind: 'goods_returned',
		date,
		invoiceId: 'ti_1',
		orderId: 'ord_1',
		locationId: SHOP,
		lines: lines.map(([lineId, quantity]) => ({ lineId, quantity, delivery: false })),
		...over,
	}) as unknown as CreditNote;

/** The books' two commission ledgers and everything posted, with each ledger's balance (debit less credit) in paise. */
function books() {
	const chart = {
		groups: [
			{ id: 'g_ind', systemKey: 'indirect_expenses' },
			{ id: 'g_prov', systemKey: 'provisions' },
			{ id: 'g_dt', systemKey: 'duties_and_taxes' },
			{ id: 'g_cl', systemKey: 'current_liabilities' },
		],
		ledgers: [
			{ id: 'led_tds', groupId: 'g_cl', name: 'TDS payable', roles: ['tds_payable'], active: true },
			{ id: 'led_advance', groupId: 'g_cl', name: 'Staff advances', roles: ['staff_advance'], active: true },
		] as Array<{ id: string; groupId: string; name: string; roles: string[]; active: boolean }>,
	};
	const posted: Array<{
		idempotencyKey: string;
		date: string;
		lines: Array<{ ledger: { id: string }; locationId: string; debitPaise?: number; creditPaise?: number }>;
	}> = [];
	const ledger = {
		chart: async () => chart,
		addLedger: async (
			write: { name: string; groupId: string },
			_by: string | null,
			roles: readonly string[] = [],
		) => {
			const made = {
				id: `led_${chart.ledgers.length}`,
				groupId: write.groupId,
				name: write.name,
				roles: [...roles],
				active: true,
			};
			chart.ledgers.push(made);
			return made;
		},
		saveLedger: async () => undefined,
		voucherByKey: async () => null,
		post: async (request: (typeof posted)[number]) => {
			// The same key posts once, as the real books do.
			if (!posted.some((p) => p.idempotencyKey === request.idempotencyKey)) posted.push(request);
			return { id: `jv_${request.idempotencyKey}` };
		},
	};
	const balance = (name: string): number => {
		const id = chart.ledgers.find((l) => l.name === name)?.id;
		return posted
			.flatMap((p) => p.lines)
			.filter((l) => l.ledger.id === id)
			.reduce((sum, l) => sum + (l.debitPaise ?? 0) - (l.creditPaise ?? 0), 0);
	};
	const balanced = (key: string): boolean => {
		const lines = posted.find((p) => p.idempotencyKey === key)?.lines ?? [];
		return lines.length > 0 && lines.reduce((s, l) => s + (l.debitPaise ?? 0) - (l.creditPaise ?? 0), 0) === 0;
	};
	return { ledger, posted, balance, balanced, chart };
}

/** The commission store in memory, with the two rules the real one keeps: one entry per key, a save over the version read. */
function store(settings: CommissionSettings, exceptions: CommissionException[] = []) {
	const entries = new Map<string, CommissionEntry>();
	const repo = {
		getSettings: async () => settings,
		listExceptions: async () => exceptions,
		versionsOf: async () => [VERSION],
		findRuleSet: async () => ({ id: 'crs_shop', name: 'Madhyamgram — sales staff' }),
		salesBetween: async () => 0,
		insertEntries: async (rows: readonly CommissionEntry[]) => {
			const keys = new Set([...entries.values()].map((e) => e.key));
			if (rows.some((row) => keys.has(row.key))) throw new Error('commission_entry_exists');
			for (const row of rows) entries.set(row.id, row);
		},
		saveEntry: async (entry: CommissionEntry, expectedVersion: number) => {
			if (entries.get(entry.id)?.version !== expectedVersion) return false;
			entries.set(entry.id, { ...entry, version: expectedVersion + 1 });
			return true;
		},
		entriesForOrder: async (orderId: string) => [...entries.values()].filter((e) => e.orderId === orderId),
		entriesFor: async (ids: readonly string[] | null) =>
			[...entries.values()].filter((e) => !ids || ids.includes(e.employeeId)),
	};
	return { repo, entries };
}

function setup(options: { settings?: CommissionSettings; staff?: Employee[] } = {}) {
	const staff = new Map((options.staff ?? [employee()]).map((e) => [e.id, e] as const));
	const { repo, entries } = store(options.settings ?? SETTINGS(true));
	const account = books();
	const notes: CreditNote[] = [];
	let order = ORDER;
	const tx = { withTransaction: async <T>(work: (context: object) => Promise<T>) => work({}) };
	const service = new CommissionEntriesService(
		repo as never,
		{ get: async (id: string) => staff.get(id) ?? null } as never,
		{
			findById: async () => order,
			update: async (next: Order) => (order = { ...next, revision: next.revision + 1 }),
		} as never,
		{ get: async () => INVOICE, listForOrder: async () => [INVOICE] } as never,
		{ listForInvoice: async () => notes } as never,
		{ get: async () => ({ windowDays: 7 }) } as never,
		account.ledger as never,
		tx as never,
		{ append: async () => undefined } as never,
		{ scope: async () => ({ all: true, ids: [], current: null }) } as never,
		{ findById: async () => ({ categoryIds: [] }) } as never,
	);
	const sell = async () => {
		const salesman = staff.get('emp_sohini') as Employee;
		const decision = await service.decide(salesman, SHOP, {});
		await service.earn(
			{
				order,
				invoice: INVOICE,
				salesman,
				decision,
				paidBy: ['cash'],
				at,
				by: 'adm_1',
				ledgers: await service.ready('adm_1'),
			},
			{},
		);
		return decision;
	};
	/** A credit note issued: saved first, as the returns service does, then the take-back in the same transaction. */
	const giveBack = async (note: CreditNote, now: string) => {
		notes.push(note);
		await service.takeBack(note, 'adm_1', new Date(now), {});
	};
	const line = (lineId: string, kind: CommissionEntry['kind'] = 'earned') =>
		[...entries.values()].filter((e) => e.lineId === lineId && e.kind === kind);
	return { service, repo, entries, account, notes, sell, giveBack, line, staff, tx, order: () => order };
}

describe('a counter bill’s commission (S6, S9): earned on the bill, on hold until its pay date', () => {
	it('earns each line by its band, each with its pay date, and books the expense with the on-hold liability', async () => {
		const { sell, line, account } = setup();
		expect(await sell()).toEqual({ on: true, ruleSetId: 'crs_shop' });
		// ₹59,047.62 × 2.5% = ₹1,476.19, paid 90 days after the sale; ₹3,047.62 × 1.5% = ₹45.71, paid when the 7-day
		// return window has ended.
		expect(line('silk')).toMatchObject([
			{ amountINR: 1_476.19, earnedINR: 1_476.19, payDate: '2027-01-31', status: 'open' },
		]);
		expect(line('cotton')).toMatchObject([{ amountINR: 45.71, payDate: '2026-11-09', ruleSetVersion: 1 }]);
		expect(line('silk')[0]).toMatchObject({
			key: 'earn:sale:ord_1:silk:each-line',
			employeeName: 'Sohini Pal',
			employeeCode: 'E015',
			invoiceNumber: 'TI/26-27/000381',
			saleFacts: { returnWindowDays: 7, designation: 'Sales', paidBy: ['cash'] },
		});
		expect(account.balance('Sales commission')).toBe(152_190);
		expect(account.balance('Commission payable — on hold')).toBe(-152_190);
		expect(account.posted[0]).toMatchObject({ idempotencyKey: 'commissionEarn:ord_1', date: SALE });
		expect(account.balanced('commissionEarn:ord_1')).toBe(true);
	});

	it.each([
		['the business switch is off', SETTINGS(false)],
		['the shop’s own switch is off', SETTINGS(true, false)],
	])('writes nothing and books nothing while %s', async (_why, settings) => {
		const { sell, entries, account } = setup({ settings });
		expect((await sell()).on).toBe(false);
		expect(entries.size).toBe(0);
		expect(account.posted).toEqual([]);
	});

	it('refuses a second write of the same bill: the once-per key keeps one set of entries', async () => {
		const { sell, entries, account } = setup();
		await sell();
		await expect(sell()).rejects.toMatchObject({ response: { message: 'commission_entry_exists' } });
		expect(entries.size).toBe(2);
		expect(account.balance('Sales commission')).toBe(152_190);
	});

	it('takes only the shop’s own staff on the payroll that day as a bill’s salesman', async () => {
		const { service } = setup({
			staff: [
				employee(),
				employee({ id: 'emp_other', locationId: 'loc_hp' }),
				employee({ id: 'emp_left', leftOn: '2026-10-31' }),
				employee({ id: 'emp_new', joinedOn: '2026-11-10' }),
			],
		});
		await expect(service.salesmanAt('emp_sohini', SHOP, SALE)).resolves.toMatchObject({ id: 'emp_sohini' });
		const refused = (id: string | undefined, code: string) =>
			expect(service.salesmanAt(id, SHOP, SALE)).rejects.toMatchObject({ response: { message: code } });
		await refused(undefined, 'counter_salesman_needed');
		await refused('emp_other', 'counter_salesman_not_here');
		await refused('emp_left', 'counter_salesman_not_here');
		await refused('emp_new', 'counter_salesman_not_here');
		await refused('emp_nobody', 'counter_salesman_not_here');
	});
});

describe('a return takes commission back (S7): never more than the bill earned', () => {
	it('cuts an entry not yet paid, by what the smaller bill earns, and cancels it at nothing', async () => {
		const { sell, giveBack, line, account } = setup();
		await sell();
		// One of the two cotton sarees comes back: the line now earns ₹1,523.81 × 1.5% = ₹22.86, so ₹22.85 is cut.
		await giveBack(creditNote('cn_1', '2026-11-05', [['cotton', 1]]), '2026-11-05T08:00:00.000Z');
		expect(line('cotton')).toMatchObject([
			{
				amountINR: 22.86,
				earnedINR: 45.71,
				status: 'open',
				cuts: [{ amountINR: 22.85, creditNoteId: 'cn_1', reason: 'return' }],
			},
		]);
		expect(line('cotton', 'takeBack')).toEqual([]);
		expect(account.balance('Sales commission')).toBe(152_190 - 2_285);
		expect(account.balance('Commission payable — on hold')).toBe(-(152_190 - 2_285));
		// The other one comes back too: the line earns nothing, the entry is cancelled, and never goes below nothing.
		await giveBack(creditNote('cn_2', '2026-11-06', [['cotton', 1]]), '2026-11-06T08:00:00.000Z');
		expect(line('cotton')).toMatchObject([{ amountINR: 0, status: 'cancelled' }]);
		expect(line('silk')).toMatchObject([{ amountINR: 1_476.19, status: 'open', cuts: [] }]);
		expect(account.balance('Commission payable — on hold')).toBe(-147_619);
		expect(account.balanced('commissionTakeBack:cn_2')).toBe(true);
	});

	it('changes nothing for a credit note that takes no pieces back (a price adjustment)', async () => {
		const { sell, giveBack, line, account } = setup();
		await sell();
		await giveBack(
			creditNote('cn_1', '2026-11-05', [['cotton', 1]], { kind: 'price_adjustment' }),
			'2026-11-05T08:00:00.000Z',
		);
		expect(line('cotton')).toMatchObject([{ amountINR: 45.71, cuts: [] }]);
		expect(account.posted).toHaveLength(1);
	});

	it('writes a minus line for an entry already paid, once per credit note, written off when the person had left', async () => {
		const made = setup();
		await made.sell();
		const [cotton] = made.line('cotton') as [CommissionEntry];
		// Payroll paid the cotton line in November.
		await made.repo.saveEntry({ ...cotton, paidMonth: '2026-11', paidRunId: 'pay_nov' }, cotton.version);
		const note = creditNote('cn_1', '2026-12-05', [['cotton', 1]]);
		await made.giveBack(note, '2026-12-05T08:00:00.000Z');
		expect(made.line('cotton')).toMatchObject([{ amountINR: 45.71, paidMonth: '2026-11', cuts: [] }]);
		expect(made.line('cotton', 'takeBack')).toMatchObject([
			{
				key: `back:cn:cn_1:${cotton.id}`,
				amountINR: -22.85,
				payDate: '2026-12-05',
				status: 'open',
				takesBack: { entryId: cotton.id, creditNoteNumber: 'CN/26-27/00001', paidMonth: '2026-11' },
			},
		]);
		expect(made.account.balance('Commission payable — on hold')).toBe(-(152_190 - 2_285));
		// The same note a second time: the bill already earns what is left, so nothing is taken twice.
		await expect(
			made.service.takeBack(note, 'adm_1', new Date('2026-12-05T08:01:00.000Z'), {}),
		).resolves.toBeUndefined();
		expect(made.line('cotton', 'takeBack')).toHaveLength(1);

		// Someone who left before the return: the minus line is written off at once and the books keep the expense (S8).
		const gone = setup({ staff: [employee({ leftOn: '2026-11-30' })] });
		await gone.sell();
		const [paid] = gone.line('cotton') as [CommissionEntry];
		await gone.repo.saveEntry({ ...paid, paidMonth: '2026-11', paidRunId: 'pay_nov' }, paid.version);
		await gone.giveBack(creditNote('cn_1', '2026-12-05', [['cotton', 1]]), '2026-12-05T08:00:00.000Z');
		expect(gone.line('cotton', 'takeBack')).toMatchObject([{ amountINR: -22.85, status: 'writtenOff' }]);
		expect(gone.account.balance('Sales commission')).toBe(152_190);
	});

	it('gives back what a cancelled credit note took: a cut undone, a recovered minus line paid again', async () => {
		const made = setup();
		await made.sell();
		const note = creditNote('cn_1', '2026-11-05', [['cotton', 1]]);
		await made.giveBack(note, '2026-11-05T08:00:00.000Z');
		// The note is cancelled: it is no longer in force, and its cut is undone on the entry.
		made.notes.length = 0;
		await made.service.restore(note, 'adm_1', new Date('2026-11-07T08:00:00.000Z'), {});
		expect(made.line('cotton')).toMatchObject([{ amountINR: 45.71, status: 'open', cuts: [] }]);
		expect(made.account.balance('Sales commission')).toBe(152_190);
		expect(made.account.balance('Commission payable — on hold')).toBe(-152_190);

		// After payout, with ₹10 of the ₹22.85 already recovered by payroll: that ₹10 comes back as a new entry due on
		// the day the note was undone, the rest of the minus line is dropped, and the books owe the ₹10 again.
		const paid = setup();
		await paid.sell();
		const [cotton] = paid.line('cotton') as [CommissionEntry];
		await paid.repo.saveEntry({ ...cotton, paidMonth: '2026-11', paidRunId: 'pay_nov' }, cotton.version);
		const late = creditNote('cn_2', '2026-12-05', [['cotton', 1]]);
		await paid.giveBack(late, '2026-12-05T08:00:00.000Z');
		const [minus] = paid.line('cotton', 'takeBack') as [CommissionEntry];
		await paid.repo.saveEntry(
			{ ...minus, recovered: [{ month: '2026-12', amountINR: 10, runId: 'pay_dec' }] },
			minus.version,
		);
		paid.notes.length = 0;
		await paid.service.restore(late, 'adm_1', new Date('2027-01-04T08:00:00.000Z'), {});
		expect(paid.line('cotton', 'takeBack')).toMatchObject([{ amountINR: -10, status: 'open' }]);
		expect(paid.line('cotton').find((e) => e.key === `earn:restore:cn_2:${minus.id}`)).toMatchObject({
			amountINR: 10,
			payDate: '2027-01-04',
			paidMonth: null,
			status: 'open',
		});
		// Earned 1,521.90; taken back 22.85; given back 22.85: the expense is whole again.
		expect(paid.account.balance('Sales commission')).toBe(152_190);
	});
});

describe('a bill’s salesman changed (S13): the old one’s commission is taken back, the new one earns', () => {
	it('moves the bill’s commission to the new salesman in one step, and keeps the reason in the order’s history', async () => {
		const made = setup({ staff: [employee(), employee({ id: 'emp_sourav', name: 'Sourav Ghosh', code: 'E002' })] });
		await made.sell();
		const saved = await made.service.changeSalesman(
			'ord_1',
			{ employeeId: 'emp_sourav', reason: 'Billed under the wrong name' },
			{ userId: 'adm_1', permissions: ['order.edit'] } as never,
			new Date('2026-11-03T06:00:00.000Z'),
		);
		expect(saved.salesman).toEqual({
			employeeId: 'emp_sourav',
			name: 'Sourav Ghosh',
			code: 'E002',
			commissionOn: true,
		});
		expect(saved.history.at(-1)).toMatchObject({
			kind: 'salesman',
			from: 'Sohini Pal',
			to: 'Sourav Ghosh',
			comment: 'Billed under the wrong name',
		});
		const of = (id: string) => [...made.entries.values()].filter((e) => e.employeeId === id);
		expect(of('emp_sohini').map((e) => [e.amountINR, e.status])).toEqual([
			[0, 'cancelled'],
			[0, 'cancelled'],
		]);
		expect(
			of('emp_sourav')
				.map((e) => e.amountINR)
				.sort(),
		).toEqual([1_476.19, 45.71].sort());
		expect(of('emp_sourav').every((e) => e.key.startsWith('earn:change:sc_'))).toBe(true);
		// Taken back and earned again: the books hold the same expense and the same liability.
		expect(made.account.balance('Sales commission')).toBe(152_190);
		expect(made.account.balance('Commission payable — on hold')).toBe(-152_190);
		// The same person again is refused: nothing to change.
		await expect(
			made.service.changeSalesman('ord_1', { employeeId: 'emp_sourav', reason: 'Twice' }, undefined),
		).rejects.toMatchObject({ response: { message: 'order_salesman_same' } });
	});
});

/* ------------------------------------------------------------------------------------------------ payroll */

const lockedMonth = (month: string, days: number): Attendance => ({
	month,
	daysInMonth: days,
	rows: [{ employeeId: 'emp_sohini', paidDays: days, leaveTaken: 0, note: '' }],
	lockedAt: at,
	lockedBy: 'adm_1',
	version: 1,
});
/** Noon in India on a month's last day, or some days before it. */
const endOf = (month: string, before = 0) => new Date(`${addDays(monthEnd(month), -before)}T06:30:00.000Z`);
/** A payroll step as the screen sends it. */
const stepTo = (to: 'approved' | 'posted', version: number) => ({ to, version, bankLedgerId: null, paidOn: null });
const ca = { userId: 'adm_ca', permissions: ['payroll.approve', 'payroll.post'] } as never;

/** Payroll over the same commission store and books as the counter, for the months asked. */
function payroll(made: ReturnType<typeof setup>, months: Attendance[], withCommission = true) {
	const sheets = new Map(months.map((a) => [a.month, a] as const));
	const runStore = new Map<string, PayrollRun>();
	const commission = new CommissionPayrollService(made.repo as never);
	const service = new PayrollService(
		{
			list: async () => [...made.staff.values()],
			get: async (id: string) => made.staff.get(id) ?? null,
			save: async (e: Employee) => e,
		} as never,
		{
			get: async (month: string) => sheets.get(month) ?? null,
			save: async (sheet: Attendance, expectedVersion: number) => {
				const saved = { ...sheet, version: expectedVersion + 1 };
				sheets.set(sheet.month, saved);
				return saved;
			},
		} as never,
		{
			list: async () => [...runStore.values()],
			get: async (month: string) => runStore.get(month) ?? null,
			save: async (run: PayrollRun, expectedVersion: number | null) => {
				const stored = runStore.get(run.month);
				if (stored && stored.version !== expectedVersion) throw new Error('payroll_run_changed');
				const saved = { ...run, version: expectedVersion === null ? 0 : expectedVersion + 1 };
				runStore.set(run.month, saved);
				return saved;
			},
		} as never,
		made.account.ledger as never,
		made.tx as never,
		{ append: async () => undefined } as never,
		{
			forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
			usedBy: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
		} as never,
		{ list: async () => [{ id: SHOP, stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
		null,
		null,
		withCommission ? commission : null,
	);
	const row = (run: PayrollRun) => run.rows[0] as PayrollRun['rows'][number];
	return { service, commission, runStore, row };
}

describe('payroll pays commission in the month its pay date falls in (d3, S6), once', () => {
	it('adds the month’s commission to the gross and the net, not to salaries, and clears it from on hold', async () => {
		const made = setup();
		await made.sell();
		const plain = payroll(made, [lockedMonth('2026-11', 30)], false);
		const paid = payroll(made, [lockedMonth('2026-11', 30)]);
		const without = plain.row(await plain.service.prepare('2026-11'));
		const run = await paid.service.prepare('2026-11');
		const row = paid.row(run);
		// November takes the cotton line (pay date 9 Nov): ₹45.71. The silk line (31 Jan 2027) stays on hold.
		expect(row.commission).toMatchObject({
			earnedPaise: 4_571,
			duePaise: 4_571,
			takenBackPaise: 0,
			deductionPaise: 0,
			onHold: [{ month: '2027-01', paise: 147_619 }],
			finalSettlement: false,
		});
		expect(row.grossPaise - without.grossPaise).toBe(4_571);
		// Commission is not PF wages itself (the rules' reading), but wages are never under half of all the pay: basic
		// is ₹9,000 of ₹18,000, so with ₹45.71 more pay the PF wages rise to ₹9,023 and PF by ₹3. Nothing else moves.
		expect(row.pfWagesPaise - without.pfWagesPaise).toBe(2_300);
		expect(row.commission?.pfWagesPaise).toBe(2_300);
		expect(row.pfEmployeePaise - without.pfEmployeePaise).toBe(300);
		expect([row.esiEmployeePaise, row.ptPaise, row.tdsPaise]).toEqual([
			without.esiEmployeePaise,
			without.ptPaise,
			without.tdsPaise,
		]);
		expect(row.netPaise - without.netPaise).toBe(4_571 - 300);
		// Not bonus wages; the salary heads are as they were.
		expect(row.bonusWagesPaise).toBe(without.bonusWagesPaise);
		expect(row.headsPaise).toEqual(without.headsPaise);

		const approved = await paid.service.step('2026-11', stepTo('approved', run.version), ca);
		expect(made.line('cotton')).toMatchObject([{ paidMonth: '2026-11', paidRunId: run.id }]);
		expect(made.line('silk')).toMatchObject([{ paidMonth: null }]);
		await paid.service.step('2026-11', stepTo('posted', approved.version), ca);
		const journal = made.account.posted.find((p) => p.idempotencyKey === 'payroll:2026-11');
		const of = (name: string) =>
			(journal?.lines ?? [])
				.filter((l) => l.ledger.id === made.account.chart.ledgers.find((x) => x.name === name)?.id)
				.reduce((s, l) => s + (l.debitPaise ?? 0) - (l.creditPaise ?? 0), 0);
		// Salaries take the gross without the commission (its expense was booked on the sale day); on hold is cleared
		// by what was paid; the journal balances.
		expect(of('Salaries and wages')).toBe(without.grossPaise);
		expect(of('Commission payable — on hold')).toBe(4_571);
		expect(of('Salary payable')).toBe(-row.netPaise);
		expect(made.account.balanced('payroll:2026-11')).toBe(true);
		expect(made.account.balance('Commission payable — on hold')).toBe(-147_619);
		expect(made.account.balance('Sales commission')).toBe(152_190);
	});

	it('pays an entry once: another month’s run prepared on the same entry is refused on approval', async () => {
		const made = setup();
		await made.sell();
		const pay = payroll(made, [lockedMonth('2026-11', 30), lockedMonth('2026-12', 31)]);
		const november = await pay.service.prepare('2026-11');
		// December is prepared while November is still a draft: both hold the cotton line.
		const december = await pay.service.prepare('2026-12');
		expect(pay.row(december).commission?.duePaise).toBe(4_571);
		await pay.service.step('2026-11', stepTo('approved', november.version), ca);
		await expect(pay.service.step('2026-12', stepTo('approved', december.version), ca)).rejects.toMatchObject({
			response: { message: 'payroll_prepare_again', issues: [{ params: { names: 'Sohini Pal' } }] },
		});
		expect(pay.runStore.get('2026-12')?.status).toBe('draft');
		expect(made.line('cotton')).toMatchObject([{ paidMonth: '2026-11' }]);
		// Prepared again, December no longer holds it; approving it pays nothing twice.
		const again = await pay.service.prepare('2026-12');
		expect(pay.row(again).commission).toMatchObject({ earnedPaise: 0, duePaise: 0, entries: [] });
		await expect(pay.service.step('2026-12', stepTo('approved', again.version), ca)).resolves.toMatchObject({
			status: 'approved',
		});
	});

	it('refuses an approval when a return cut an entry after the run was prepared', async () => {
		const made = setup();
		await made.sell();
		const pay = payroll(made, [lockedMonth('2026-11', 30)]);
		const run = await pay.service.prepare('2026-11');
		await made.giveBack(creditNote('cn_1', '2026-11-28', [['cotton', 1]]), '2026-11-28T08:00:00.000Z');
		await expect(pay.service.step('2026-11', stepTo('approved', run.version), ca)).rejects.toMatchObject({
			response: { message: 'payroll_prepare_again', issues: [{ params: { names: 'Sohini Pal' } }] },
		});
		expect(made.line('cotton')).toMatchObject([{ amountINR: 22.86, paidMonth: null }]);
		// Prepared again it pays what the smaller bill earns.
		const again = await pay.service.prepare('2026-11');
		expect(pay.row(again).commission?.earnedPaise).toBe(2_286);
	});

	it('recovers a take-back after payout from the next commission, else from the salary, and books it', async () => {
		const made = setup();
		await made.sell();
		const pay = payroll(made, [lockedMonth('2026-11', 30), lockedMonth('2026-12', 31), lockedMonth('2027-01', 31)]);
		// Each month's payroll is prepared, approved and posted at its own time: on the month's last day.
		const november = await pay.service.prepare('2026-11', endOf('2026-11'));
		const paid = await pay.service.step('2026-11', stepTo('approved', november.version), ca, endOf('2026-11'));
		await pay.service.step('2026-11', stepTo('posted', paid.version), ca, endOf('2026-11'));
		// 5 Dec: one cotton saree comes back after its commission was paid: a minus line of ₹22.85.
		await made.giveBack(creditNote('cn_1', '2026-12-05', [['cotton', 1]]), '2026-12-05T08:00:00.000Z');
		const plain = payroll(made, [lockedMonth('2026-12', 31)], false);
		const without = plain.row(await plain.service.prepare('2026-12', endOf('2026-12')));
		const dayBeforeTheLast = endOf('2026-12', 1);
		const december = await pay.service.prepare('2026-12', dayBeforeTheLast);
		const row = pay.row(december);
		// No commission falls due in December, so the ₹22.85 comes off the salary, within the limit on deductions.
		expect(row.commission).toMatchObject({
			earnedPaise: 0,
			duePaise: 0,
			takenBackPaise: 0,
			deductionPaise: 2_285,
			carriedPaise: 0,
			writtenOffPaise: 0,
		});
		expect(row.grossPaise).toBe(without.grossPaise);
		expect(row.netPaise).toBe(without.netPaise - 2_285);
		const approved = await pay.service.step('2026-12', stepTo('approved', december.version), ca, dayBeforeTheLast);
		const recovered = [{ recovered: [{ month: '2026-12', amountINR: 22.85, runId: december.id }], status: 'open' }];
		expect(made.line('cotton', 'takeBack')).toMatchObject(recovered);
		// Its entry carries 31 Dec, so it waits for that day: nothing is booked meanwhile, and the recovery stays claimed.
		const post = (now: Date) => pay.service.step('2026-12', stepTo('posted', approved.version), ca, now);
		const before = made.account.balance('Commission payable — on hold');
		await expect(post(dayBeforeTheLast)).rejects.toMatchObject({
			response: { issues: [{ code: 'payroll_month_not_over', params: { month: '2026-12' } }] },
		});
		expect(made.account.balance('Commission payable — on hold')).toBe(before);
		await post(endOf('2026-12'));
		expect(made.line('cotton', 'takeBack')).toMatchObject(recovered);
		expect(made.account.balanced('payroll:2026-12')).toBe(true);
		// On hold: 1,521.90 earned, 45.71 paid, 22.85 taken back and recovered: the silk line's 1,476.19 is left.
		expect(made.account.balance('Commission payable — on hold')).toBe(-147_619);
		expect(made.account.balance('Sales commission')).toBe(152_190 - 2_285);

		// January takes the silk line; nothing is left on hold and nothing is recovered twice.
		const january = await pay.service.prepare('2027-01', endOf('2027-01'));
		expect(pay.row(january).commission).toMatchObject({
			earnedPaise: 147_619,
			deductionPaise: 0,
			takeBacks: [],
			onHold: [],
		});
		const last = await pay.service.step('2027-01', stepTo('approved', january.version), ca, endOf('2027-01'));
		await pay.service.step('2027-01', stepTo('posted', last.version), ca, endOf('2027-01'));
		expect(made.account.balance('Commission payable — on hold')).toBe(0);
		expect(made.account.balanced('payroll:2027-01')).toBe(true);
	});

	it('pays everything on hold in the leaving month, and writes off a take-back it cannot recover (S8)', async () => {
		const made = setup({ staff: [employee({ leftOn: '2026-11-30' })] });
		await made.sell();
		const pay = payroll(made, [lockedMonth('2026-11', 30)]);
		const run = await pay.service.prepare('2026-11');
		// Both lines are paid now, the silk line's 90 days included.
		expect(pay.row(run).commission).toMatchObject({ earnedPaise: 152_190, finalSettlement: true, onHold: [] });
		const approved = await pay.service.step('2026-11', stepTo('approved', run.version), ca);
		await pay.service.step('2026-11', stepTo('posted', approved.version), ca);
		expect(made.account.balance('Commission payable — on hold')).toBe(0);
		expect([...made.entries.values()].every((e) => e.paidMonth === '2026-11')).toBe(true);
	});

	it('still pays commission earned before Sales commission was switched off (R3-5)', async () => {
		const settings = SETTINGS(true);
		const made = setup({ settings });
		await made.sell();
		settings.enabled = false;
		const pay = payroll(made, [lockedMonth('2026-11', 30)]);
		expect(pay.row(await pay.service.prepare('2026-11')).commission?.earnedPaise).toBe(4_571);
	});
});
