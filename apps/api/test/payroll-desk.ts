import type { Attendance, Employee, PayrollRun } from '@saha-textile/contracts';
import type {
	AttendanceRepository,
	EmployeeRepository,
	PayrollRunRepository,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

import { BUILT_IN_PAYROLL_RULES, rulesOf, type PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { dateRulesOver } from './date-rules-memory';

/** A payroll with its people, sheets, runs and a counted set of books: the set-up of the run's own money tests. */

export const AT = '2026-12-01T06:00:00.000Z';
export const NOW = new Date('2027-04-05T06:00:00.000Z');
/** Someone who approves, posts, pays and undoes payroll, and puts attendance right. */
export const HEAD = {
	userId: 'adm_head',
	permissions: [
		'payroll.approve',
		'payroll.post',
		'payroll.edit',
		'attendance.edit',
		'accounts.post',
		'accounts.lock',
	],
} as never;

export const person = (id: string, over: Partial<Employee> = {}): Employee => ({
	id,
	name: id,
	code: '',
	designation: '',
	department: '',
	userId: null,
	locationId: 'loc_bar',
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
	pfOn: false,
	esiOn: false,
	structure: { basic: 10_000, da: 0, hra: 0, special: 10_000, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: AT,
	updatedAt: AT,
	version: 0,
	...over,
});

export const daysIn = (month: string) =>
	new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/** A month's locked sheet, everyone paid every day unless said. */
export const sheetOf = (month: string, people: readonly Employee[], paid: Record<string, number> = {}): Attendance => ({
	month,
	daysInMonth: daysIn(month),
	rows: people.map((e) => ({ employeeId: e.id, paidDays: paid[e.id] ?? daysIn(month), leaveTaken: 0, note: '' })),
	lockedAt: AT,
	lockedBy: 'adm_clerk',
	version: 0,
});

/** Kept in memory, each save refused over a version that has moved on, as the database refuses it. */
export function memoryStores(people: readonly Employee[], sheets: readonly Attendance[]) {
	const employees = new Map(people.map((e) => [e.id, e]));
	const months = new Map(sheets.map((s) => [s.month, s]));
	const runs = new Map<string, PayrollRun>();
	return {
		employees: {
			list: async () => [...employees.values()],
			get: async (id: string) => employees.get(id) ?? null,
			insert: async (e: Employee) => void employees.set(e.id, e),
			save: async (e: Employee, expected: number) => {
				if (employees.get(e.id)?.version !== expected) throw new Error('employee_changed');
				const saved = { ...e, version: expected + 1 };
				employees.set(e.id, saved);
				return saved;
			},
		} satisfies EmployeeRepository,
		attendance: {
			get: async (month: string) => months.get(month) ?? null,
			lockedMonths: async () => [...months.values()].flatMap((m) => (m.lockedAt ? [m.month] : [])).sort(),
			save: async (sheet: Attendance, expected: number | null) => {
				if ((months.get(sheet.month)?.version ?? null) !== expected) throw new Error('attendance_changed');
				const saved = { ...sheet, version: expected === null ? 0 : expected + 1 };
				months.set(sheet.month, saved);
				return saved;
			},
		} satisfies AttendanceRepository,
		runs: {
			list: async () => [...runs.values()],
			months: async () => [...runs.keys()],
			get: async (month: string) => runs.get(month) ?? null,
			save: async (run: PayrollRun, expected: number | null) => {
				if ((runs.get(run.month)?.version ?? null) !== expected) throw new Error('payroll_run_changed');
				const saved = { ...run, version: expected === null ? 0 : expected + 1 };
				runs.set(run.month, saved);
				return saved;
			},
		} satisfies PayrollRunRepository,
	};
}

export interface Entry {
	idempotencyKey: string;
	date: string;
	lines: { ledger: { id: string }; locationId: string; debitPaise?: number; creditPaise?: number }[];
}

/** The books: every entry by its key, once; undone by key. */
export function countedBooks(extra: { id: string; groupId: string; name: string; roles?: string[] }[] = []) {
	const chart = {
		groups: [
			{ id: 'g_ind', systemKey: 'indirect_expenses', parentId: null },
			{ id: 'g_cl', systemKey: 'current_liabilities', parentId: null },
			{ id: 'g_ca', systemKey: 'current_assets', parentId: null },
			{ id: 'g_dt', systemKey: 'duties_and_taxes', parentId: null },
			{ id: 'g_prov', systemKey: 'provisions', parentId: null },
			{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
			{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
		],
		ledgers: [
			{ id: 'led_bank', groupId: 'g_bank', name: 'Bank', roles: [] as string[], active: true },
			{ id: 'led_box', groupId: 'g_cash', name: 'Cash in hand', roles: [], active: true },
			{ id: 'led_tds', groupId: 'g_dt', name: 'TDS payable', roles: ['tds_payable'], active: true },
			{ id: 'led_advance', groupId: 'g_ca', name: 'Staff advances', roles: ['staff_advance'], active: true },
			...extra.map((l) => ({ roles: [] as string[], active: true, ...l })),
		],
	};
	const entries = new Map<string, Entry & { id: string }>();
	const undone: string[] = [];
	return {
		entries,
		undone,
		ledger: {
			chart: async () => chart,
			addLedger: async (write: { name: string; groupId: string }, _by: string | null, roles: string[] = []) => {
				const made = {
					...write,
					id: `led_${write.name.toLowerCase().replace(/\W+/g, '_')}`,
					roles,
					active: true,
				};
				chart.ledgers.push(made);
				return made;
			},
			post: async (request: Entry) => {
				const kept = entries.get(request.idempotencyKey);
				if (kept) return kept;
				const voucher = {
					...request,
					id: `jv_${entries.size + 1}`,
					number: `JV/${entries.size + 1}`,
					// As the books keep a line: its ledger by id, and both sides.
					lines: request.lines.map((l) => ({
						...l,
						ledgerId: l.ledger.id,
						debitPaise: l.debitPaise ?? 0,
						creditPaise: l.creditPaise ?? 0,
					})),
				};
				entries.set(request.idempotencyKey, voucher);
				return voucher;
			},
			voucher: async (id: string) => [...entries.values()].find((v) => v.id === id),
			voucherByKey: async (key: string) => (undone.includes(key) ? null : (entries.get(key) ?? null)),
			/** Every month is open unless a test shuts one: why the books would take no entry for a day. */
			postingHold: async (_day: string, _source: string, _mayPost?: boolean, _today?: string) =>
				null as string | null,
			undoHold: async () => null,
			undoByKeys: async (keys: string[]) => {
				undone.push(...keys);
				return { id: `rev_${undone.length}` };
			},
		},
		/** What a ledger stands at: debits less credits of every entry not undone (paise). */
		balance: (ledgerId: string) =>
			[...entries.values()]
				.filter((e) => !undone.includes(e.idempotencyKey))
				.flatMap((e) => e.lines)
				.filter((l) => l.ledger.id === ledgerId)
				.reduce((sum, l) => sum + (l.debitPaise ?? 0) - (l.creditPaise ?? 0), 0),
	};
}

export interface DeskOptions {
	stores:
		| ReturnType<typeof memoryStores>
		| {
				employees: EmployeeRepository;
				attendance: AttendanceRepository;
				runs: PayrollRunRepository;
		  };
	books: ReturnType<typeof countedBooks>;
	transactions?: TransactionManagerPort;
	/** The services beside the first nine, in the constructor's order. */
	more?: unknown[];
	/** One set of rules for every month, */
	rules?: ReturnType<typeof rulesOf>;
	/** or the dated versions themselves. */
	versions?: Pick<PayrollRulesService, 'forMonth' | 'usedBy'>;
}

/** One API copy's payroll over the stores and the books. */
export function payrollDesk({ stores, books, transactions, more = [], rules, versions }: DeskOptions): PayrollService {
	const inOrder = { withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) };
	const always = rules ?? rulesOf(BUILT_IN_PAYROLL_RULES);
	// Last of all, the date rules: every desk judges a day as the app does.
	const rest = [null, null, null, null, null, null, null, null, dateRulesOver()];
	return new PayrollService(
		...([
			stores.employees,
			stores.attendance,
			stores.runs,
			books.ledger,
			transactions ?? inOrder,
			{ append: async () => undefined },
			versions ?? { forMonth: async () => always, usedBy: async () => always },
			{
				list: async () => [
					{ id: 'loc_bar', name: 'Barasat warehouse', stateCode: '19' },
					{ id: 'loc_shop', name: 'Gariahat shop', stateCode: '19' },
				],
			},
			{ issue: async (_kind: string, request: { holder: { id: string } }) => `PS/${request.holder.id}` },
			...more,
			...rest.slice(more.length),
		] as unknown as ConstructorParameters<typeof PayrollService>),
	);
}

/** A step over the run's version as it stands now. */
export async function step(
	desk: PayrollService,
	month: string,
	to: 'approved' | 'posted' | 'paid',
	over: { bankLedgerId?: string; paidOn?: string; now?: Date } = {},
): Promise<PayrollRun> {
	const run = await desk.getRun(month);
	const paid = { bankLedgerId: over.bankLedgerId ?? 'led_bank', paidOn: over.paidOn ?? '2027-04-02' };
	return desk.step(
		month,
		{ to, version: run?.version ?? 0, ...(to === 'paid' ? paid : { bankLedgerId: null, paidOn: null }) },
		HEAD,
		over.now ?? NOW,
	);
}
