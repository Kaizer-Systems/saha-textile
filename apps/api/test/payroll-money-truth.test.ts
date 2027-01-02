import type { Attendance, Employee, PayrollAdvance, PayrollRow, PayrollRun } from '@saha-textile/contracts';
import { PayslipEditsInput } from '@saha-textile/contracts';
import { incomeTaxDeducted, salaryTdsDeductions } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollService, yearToDate } from '../src/payroll/payroll.service';
import { PayslipEditsService } from '../src/payroll/payslip-edits';
import { dateRulesOver, refusedDay } from './date-rules-memory';
import { editsAsRead } from './edit-as-read';

/**
 * Payroll money, amount by amount: what a payslip edited on a draft deducts against what the run deducts for the same
 * person, under each Feature switch and under a State that taxes a period's actual pay.
 */
const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
const edits = (over: Record<string, unknown>) => PayslipEditsInput.parse(over);

/** West Bengal's monthly slabs as the rule data holds them: ₹110 up to ₹15,000, ₹150 above. */
const MONTHLY = {
	stateCode: '19',
	ptFrequency: 'monthly' as const,
	ptSlabs: [
		{ upToPaise: 1_500_000, taxPaise: 11_000 },
		{ upToPaise: null, taxPaise: 15_000 },
	],
	ptMonths: [],
	ptDueDay: 21,
	lwfEmployeePaise: 0,
	lwfEmployerPaise: 0,
	lwfMonths: [],
	lwfDueDay: 15,
};
/** A State taxed twice a year on the half-year's actual pay: ₹500 up to ₹1,00,000 paid in it, ₹1,250 above. */
const HALF_YEARLY_ACTUAL = {
	...MONTHLY,
	ptFrequency: 'half_yearly' as const,
	ptBasis: 'actual' as const,
	ptSlabs: [
		{ upToPaise: 10_000_000, taxPaise: 50_000 },
		{ upToPaise: null, taxPaise: 125_000 },
	],
	ptMonths: [9, 3],
};

const PRIYA: Employee = {
	id: 'emp_priya',
	name: 'Priya',
	code: '',
	designation: '',
	department: '',
	userId: null,
	locationId: 'loc_kolkata',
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
	// ₹17,400 a month.
	structure: { basic: 8_700, da: 0, hra: 3_480, special: 5_220, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: at,
	updatedAt: at,
	version: 0,
};

/** A month already posted that paid Priya a gross, nothing deducted. */
const postedRun = (month: string, grossPaise: number): PayrollRun => ({
	id: `pay_${month}`,
	month,
	status: 'posted',
	rows: [
		{
			employeeId: PRIYA.id,
			name: PRIYA.name,
			locationId: PRIYA.locationId,
			stateCode: '19',
			paidDays: 30,
			grossPaise,
			pfWagesPaise: 0,
			pfEmployeePaise: 0,
			pfEmployerPaise: 0,
			epsPaise: 0,
			esiEmployeePaise: 0,
			esiEmployerPaise: 0,
			ptPaise: 0,
			tdsPaise: 0,
			advancePaise: 0,
			netPaise: grossPaise,
		},
	],
	rulesFrom: '2025-04-01',
	voucherId: `jv_${month}`,
	payVoucherId: null,
	approvedBy: 'adm_ca',
	approvedAt: at,
	createdAt: at,
	updatedAt: at,
	version: 2,
});

function build(options: { state: object; switches?: Record<string, boolean>; earlier?: PayrollRun[] }) {
	const rules = rulesOf({ ...BUILT_IN_PAYROLL_RULES, states: [options.state] } as never);
	const store = new Map<string, PayrollRun>((options.earlier ?? []).map((r) => [r.month, r]));
	const runs = {
		list: async () => [...store.values()],
		get: async (m: string) => store.get(m) ?? null,
		save: vi.fn(async (r: PayrollRun, expected: number | null) => {
			const saved = { ...r, version: expected === null ? 0 : expected + 1 };
			store.set(r.month, saved);
			return saved;
		}),
	};
	const attendance = (month: string): Attendance => ({
		month,
		daysInMonth: 30,
		rows: [{ employeeId: PRIYA.id, paidDays: 30, leaveTaken: 0, note: '' }],
		lockedAt: at,
		lockedBy: 'adm_clerk',
		version: 1,
	});
	const people = { list: async () => [PRIYA], get: async () => PRIYA, save: async (e: Employee) => e };
	// Settings › Features: a scheme is on only when its switch is.
	const company = {
		getFeatures: async () => ({
			on: { pf: true, esi: true, bonus: true, gratuity: true, lwf: true, ...options.switches },
		}),
	};
	const payroll = new PayrollService(
		people as never,
		{ get: async (m: string) => attendance(m) } as never,
		runs as never,
		{ chart: async () => ({ groups: [], ledgers: [] }) } as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}) } as never,
		{ append: async () => undefined } as never,
		{ forMonth: async () => rules, usedBy: async () => rules } as never,
		{ list: async () => [{ id: 'loc_kolkata', stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
		company as never,
	);
	const editor = new PayslipEditsService(
		runs as never,
		people as never,
		{ forMonth: async () => rules, usedBy: async () => rules } as never,
		{ append: async () => undefined } as never,
		{ accept: async () => ({}) } as never,
		company as never,
	);
	return { payroll, editor: editsAsRead(editor, runs), store, company };
}

const figures = (row: PayrollRow) => ({
	gross: row.grossPaise,
	pf: row.pfEmployeePaise,
	employerPf: row.pfEmployerPaise,
	pension: row.epsPaise,
	esi: row.esiEmployeePaise,
	employerEsi: row.esiEmployerPaise,
	pt: row.ptPaise,
	net: row.netPaise,
});
const rowOf = (run: PayrollRun) => run.rows[0] as PayrollRow;

describe('a payslip edited on a draft takes PF and ESI only while their Feature switches are on', () => {
	// Basic typed up from ₹8,700 to ₹9,000: gross ₹17,700; PF wages ₹9,000 (above half the pay); PF 12% = ₹1,080,
	// pension 8.33% = ₹750; ESI 0.75% of ₹17,700 = ₹132.75, rounded up to ₹133, the employer's 3.25% = ₹575.25, up
	// to ₹576; professional tax ₹150.
	const RAISE = edits({ heads: { basic: 900_000 }, reasons: { basic: 'Paid for a day marked absent in error' } });
	type Shares = { pf: number; employerPf: number; pension: number; esi: number; employerEsi: number };
	const cases: { name: string; switches: Record<string, boolean>; run: Shares; edited: Shares }[] = [
		{
			name: 'both on',
			switches: {},
			run: { pf: 104_400, employerPf: 104_400, pension: 72_500, esi: 13_100, employerEsi: 56_600 },
			edited: { pf: 108_000, employerPf: 108_000, pension: 75_000, esi: 13_300, employerEsi: 57_600 },
		},
		{
			name: 'Provident fund off',
			switches: { pf: false },
			run: { pf: 0, employerPf: 0, pension: 0, esi: 13_100, employerEsi: 56_600 },
			edited: { pf: 0, employerPf: 0, pension: 0, esi: 13_300, employerEsi: 57_600 },
		},
		{
			name: 'ESI off',
			switches: { esi: false },
			run: { pf: 104_400, employerPf: 104_400, pension: 72_500, esi: 0, employerEsi: 0 },
			edited: { pf: 108_000, employerPf: 108_000, pension: 75_000, esi: 0, employerEsi: 0 },
		},
		{
			name: 'both off',
			switches: { pf: false, esi: false },
			run: { pf: 0, employerPf: 0, pension: 0, esi: 0, employerEsi: 0 },
			edited: { pf: 0, employerPf: 0, pension: 0, esi: 0, employerEsi: 0 },
		},
	];
	for (const c of cases)
		it(`${c.name}: the run, the payslip edited, and the draft prepared again agree`, async () => {
			const { payroll, editor } = build({ state: MONTHLY, switches: c.switches });
			const prepared = await payroll.prepare('2026-11', now);
			expect(figures(rowOf(prepared))).toEqual({
				gross: 1_740_000,
				...c.run,
				pt: 15_000,
				net: 1_740_000 - c.run.pf - c.run.esi - 15_000,
			});
			const edited = rowOf(await editor.edit('2026-11', PRIYA.id, RAISE, undefined, now));
			const want = {
				gross: 1_770_000,
				...c.edited,
				pt: 15_000,
				net: 1_770_000 - c.edited.pf - c.edited.esi - 15_000,
			};
			expect(figures(edited)).toEqual(want);
			// Nothing asks for a deduction the switch took away.
			expect(edited.checks).toEqual([]);
			// Prepare pressed again: the edit is kept and worked the same way.
			expect(figures(rowOf(await payroll.prepare('2026-11', now)))).toEqual(want);
		});

	it('follows the switches as Prepare read them until the draft is prepared again', async () => {
		const { payroll, editor, company } = build({ state: MONTHLY, switches: { pf: false } });
		const prepared = await payroll.prepare('2026-11', now);
		expect(prepared.switchedOff).toEqual(['pf']);
		// Provident fund is switched on after the draft was prepared: this payslip stays like the others of the draft.
		company.getFeatures = async () => ({ on: { pf: true, esi: true, bonus: true, gratuity: true, lwf: true } });
		expect(rowOf(await editor.edit('2026-11', PRIYA.id, RAISE, undefined, now)).pfEmployeePaise).toBe(0);
		const again = await payroll.prepare('2026-11', now);
		expect(again.switchedOff).toEqual([]);
		expect(rowOf(again).pfEmployeePaise).toBe(108_000);
	});
});

describe('a payslip edited in a State taxed on the period’s actual pay is taxed on that pay, as the run taxes it', () => {
	// April to August paid ₹10,000 a month: ₹50,000 before September, the half-year's deduction month.
	const earlier = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08'].map((m) => postedRun(m, 1_000_000));
	// A taxable line of ₹1,000: gross ₹18,400.
	const LINE = edits({ added: [{ id: 'l1', kind: 'taxable', name: 'Shop incentive', paise: 100_000 }] });

	it('₹50,000 + ₹18,400 = ₹68,400 stays in the ₹500 slab (six times ₹18,400 would not)', async () => {
		const { payroll, editor } = build({ state: HALF_YEARLY_ACTUAL, earlier });
		const prepared = rowOf(await payroll.prepare('2026-09', now));
		// The run: ₹50,000 + ₹17,400 = ₹67,400.
		expect(prepared).toMatchObject({ grossPaise: 1_740_000, ptPaise: 50_000, ptPeriodBeforePaise: 5_000_000 });
		const edited = rowOf(await editor.edit('2026-09', PRIYA.id, LINE, undefined, now));
		expect(edited).toMatchObject({ grossPaise: 1_840_000, ptPaise: 50_000 });
		expect(edited.checks).toEqual([]);
	});

	it('an edit that takes the period’s pay past the slab pays the higher tax', async () => {
		const { payroll, editor } = build({ state: HALF_YEARLY_ACTUAL, earlier });
		await payroll.prepare('2026-09', now);
		// ₹35,000 more: ₹50,000 + ₹52,400 = ₹1,02,400.
		const more = edits({ added: [{ id: 'l1', kind: 'taxable', name: 'Festival pay', paise: 3_500_000 }] });
		expect(rowOf(await editor.edit('2026-09', PRIYA.id, more, undefined, now))).toMatchObject({
			grossPaise: 5_240_000,
			ptPaise: 125_000,
		});
	});

	it('outside the deduction months nothing is taken, edited or not', async () => {
		const { payroll, editor } = build({ state: HALF_YEARLY_ACTUAL, earlier: earlier.slice(0, 4) });
		expect(rowOf(await payroll.prepare('2026-08', now)).ptPaise).toBe(0);
		expect(rowOf(await editor.edit('2026-08', PRIYA.id, LINE, undefined, now)).ptPaise).toBe(0);
	});
});

/** A chart with the payroll ledgers, a bank account, a cash box, and one ledger that holds no money. */
const chartWithMoney = () => ({
	groups: [
		{ id: 'g_ind', systemKey: 'indirect_expenses' },
		{ id: 'g_dt', systemKey: 'duties_and_taxes' },
		{ id: 'g_prov', systemKey: 'provisions' },
		{ id: 'g_bank', systemKey: 'bank_accounts' },
		{ id: 'g_cash', systemKey: 'cash_in_hand' },
		{ id: 'g_debtors', systemKey: 'sundry_debtors' },
	],
	ledgers: [
		{ id: 'led_salaries', groupId: 'g_ind', name: 'Salaries and wages', roles: [], active: true },
		{ id: 'led_payable', groupId: 'g_prov', name: 'Salary payable', roles: [], active: true },
		{ id: 'led_tds', groupId: 'g_dt', name: 'TDS payable', roles: ['tds_payable'], active: true },
		{ id: 'led_advance', groupId: 'g_debtors', name: 'Staff advances', roles: ['staff_advance'], active: true },
		{ id: 'led_bank', groupId: 'g_bank', name: 'HDFC current account', roles: [], active: true },
		{ id: 'led_cash', groupId: 'g_cash', name: 'Shop cash', roles: [], active: true },
		{ id: 'led_customer', groupId: 'g_debtors', name: 'A customer', roles: [], active: true },
	],
});

interface Line {
	ledger: { id: string };
	locationId: string;
	debitPaise?: number;
	creditPaise?: number;
}
interface Posted {
	kind: string;
	date: string;
	idempotencyKey: string;
	lines: Line[];
}

/** A ledger's balance at each location over some vouchers: debits less credits. */
function balanceAt(vouchers: Posted[], ledgerId: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const line of vouchers.flatMap((v) => v.lines).filter((l) => l.ledger.id === ledgerId))
		out[line.locationId] = (out[line.locationId] ?? 0) + (line.debitPaise ?? 0) - (line.creditPaise ?? 0);
	return out;
}

describe('Mark paid clears Salary payable at each location by what Post credited there', () => {
	const at3 = (id: string, locationId: string, basic: number): Employee => ({
		...PRIYA,
		id,
		name: id,
		locationId,
		pfOn: false,
		esiOn: false,
		structure: { basic, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
	});
	// Two people at the Barasat shop (₹20,000 and ₹10,000) and one at the Kolkata shop (₹14,000); professional tax
	// ₹150, ₹110 and ₹110, nothing else deducted: net ₹19,850 + ₹9,890 = ₹29,740 and ₹13,890.
	const STAFF = [
		at3('emp_a', 'loc_barasat', 20_000),
		at3('emp_b', 'loc_barasat', 10_000),
		at3('emp_c', 'loc_kolkata', 14_000),
	];

	function shop() {
		const rules = rulesOf({ ...BUILT_IN_PAYROLL_RULES, states: [MONTHLY] } as never);
		const store = new Map<string, PayrollRun>();
		const runs = {
			list: async () => [...store.values()],
			get: async (m: string) => store.get(m) ?? null,
			save: async (r: PayrollRun, expected: number | null) => {
				if (expected !== null && store.get(r.month)?.version !== expected)
					throw new Error('payroll_run_changed');
				const saved = { ...r, version: expected === null ? 0 : expected + 1 };
				store.set(r.month, saved);
				return saved;
			},
		};
		const posted: Posted[] = [];
		const chart = chartWithMoney();
		const ledger = {
			chart: async () => chart,
			// A payroll ledger the chart lacks is made at first use, in its group.
			addLedger: async (write: { name: string; groupId: string }) => {
				const made = {
					id: `led_${write.name.toLowerCase().replace(/\W+/g, '_')}`,
					groupId: write.groupId,
					name: write.name,
					roles: [],
					active: true,
				};
				chart.ledgers.push(made);
				return made;
			},
			// As the books do: a key already posted returns its voucher and posts nothing.
			post: vi.fn(async (request: Posted) => {
				const at = posted.findIndex((v) => v.idempotencyKey === request.idempotencyKey);
				if (at < 0) posted.push(request);
				return { id: `jv_${(at < 0 ? posted.length - 1 : at) + 1}` };
			}),
		};
		const attendance: Attendance = {
			month: '2026-11',
			daysInMonth: 30,
			rows: STAFF.map((e) => ({ employeeId: e.id, paidDays: 30, leaveTaken: 0, note: '' })),
			lockedAt: at,
			lockedBy: 'adm_clerk',
			version: 1,
		};
		const payroll = new PayrollService(
			{ list: async () => STAFF, get: async (id: string) => STAFF.find((e) => e.id === id) ?? null } as never,
			{ get: async () => attendance, save: async (sheet: Attendance) => sheet } as never,
			runs as never,
			ledger as never,
			{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}) } as never,
			{ append: async () => undefined } as never,
			{ forMonth: async () => rules, usedBy: async () => rules } as never,
			{
				list: async () => [
					{ id: 'loc_barasat', stateCode: '19' },
					{ id: 'loc_kolkata', stateCode: '19' },
				],
			} as never,
			{ issue: async () => 'PS/26-27/000001' } as never,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			// The box is at a place they work at, and nobody passes the day's limit (payroll-cash-limit.test.ts).
			{ leaves: async (id: string) => ({ id }), answersFor: async () => [] } as never,
			dateRulesOver(),
		);
		return { payroll, posted, store, ledger };
	}
	// An accountant: pay that left more than a week ago is theirs to enter.
	const boss = { userId: 'adm_ca', permissions: ['payroll.approve', 'payroll.post', 'accounts.post'] } as never;
	const toPosted = async (payroll: PayrollService) => {
		const draft = await payroll.prepare('2026-11', now);
		const approved = await payroll.step('2026-11', { to: 'approved', version: draft.version } as never, boss, now);
		return payroll.step('2026-11', { to: 'posted', version: approved.version } as never, boss, now);
	};
	const pay = (payroll: PayrollService, version: number, over: object = {}) =>
		payroll.step(
			'2026-11',
			{ to: 'paid', bankLedgerId: 'led_bank', paidOn: '2026-11-30', version, ...over } as never,
			boss,
			now,
		);

	it('pays ₹29,740 at Barasat and ₹13,890 at Kolkata, and the payable of each comes to nothing', async () => {
		const { payroll, posted } = shop();
		const run = await toPosted(payroll);
		expect(balanceAt(posted, 'led_payable')).toEqual({ loc_barasat: -2_974_000, loc_kolkata: -1_389_000 });
		await pay(payroll, run.version);
		const payment = posted[1] as Posted;
		expect(payment.kind).toBe('payment');
		expect(payment.lines).toEqual([
			{ ledger: { id: 'led_payable' }, locationId: 'loc_barasat', debitPaise: 2_974_000 },
			{ ledger: { id: 'led_bank' }, locationId: 'loc_barasat', creditPaise: 2_974_000 },
			{ ledger: { id: 'led_payable' }, locationId: 'loc_kolkata', debitPaise: 1_389_000 },
			{ ledger: { id: 'led_bank' }, locationId: 'loc_kolkata', creditPaise: 1_389_000 },
		]);
		expect(balanceAt(posted, 'led_payable')).toEqual({ loc_barasat: 0, loc_kolkata: 0 });
		// The bank paid the whole net pay, ₹43,630.
		expect(Object.values(balanceAt([payment], 'led_bank')).reduce((s, v) => s + v, 0)).toBe(-4_363_000);
	});

	it('refuses a ledger that holds no money, a day after today and one before the pay month, posting nothing', async () => {
		const { payroll, posted } = shop();
		const run = await toPosted(payroll);
		await expect(pay(payroll, run.version, { bankLedgerId: 'led_customer' })).rejects.toMatchObject({
			response: { message: 'pay_from_cash_or_bank' },
		});
		// It is 1 December: November's pay left on a day from 1 November to today.
		const works = { path: 'paidOn', field: 'payroll.paidOn', first: '2026-11-01', last: '2026-12-01' };
		for (const [paidOn, refused] of [
			['2026-12-02', 'paid_in_future'],
			['2027-11-30', 'paid_in_future'],
			['2026-10-31', 'date_before_event'],
		] as const)
			expect(await refusedDay(pay(payroll, run.version, { paidOn }))).toEqual({
				code: refused,
				sent: paidOn,
				...works,
			});
		expect(posted).toHaveLength(1);
		// Cash in hand pays as a bank does.
		await pay(payroll, run.version, { bankLedgerId: 'led_cash' });
		expect(posted).toHaveLength(2);
	});

	it('a second press pays nothing more: the run has moved on, and the payment’s key is the month’s', async () => {
		const { payroll, posted, store } = shop();
		const run = await toPosted(payroll);
		await pay(payroll, run.version);
		// The same form sent again.
		await expect(pay(payroll, run.version)).rejects.toMatchObject({ response: { message: 'payroll_run_changed' } });
		// A second server copy that read the run before the first finished: the books return the first payment.
		store.set('2026-11', run);
		await pay(payroll, run.version);
		expect(posted.filter((v) => v.kind === 'payment')).toHaveLength(1);
		expect(balanceAt(posted, 'led_payable')).toEqual({ loc_barasat: 0, loc_kolkata: 0 });
	});
});

describe('an advance is given from cash or bank, on a day that has come, once', () => {
	function desk() {
		let saved: Employee = { ...PRIYA, version: 4 };
		const given: PayrollAdvance[] = [];
		const posted: Posted[] = [];
		const service = new PayrollAdvancesService(
			{
				list: async () => [saved],
				get: async () => saved,
				save: async (e: Employee, expected: number) => {
					if (saved.version !== expected) throw new Error('employee_changed');
					saved = { ...e, version: expected + 1 };
					return saved;
				},
			} as never,
			{ list: async () => given, insert: async (a: PayrollAdvance) => void given.push(a) } as never,
			{ list: async () => [] } as never,
			{
				chart: async () => chartWithMoney(),
				post: async (request: Posted) => {
					posted.push(request);
					return { id: `jv_${posted.length}` };
				},
			} as never,
			{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}) } as never,
			// The box is at a place the giver works at, and the payment within the day's limit (payroll-cash-limit.test.ts).
			{ leaves: async (id: string) => ({ id }), answerFor: async () => null } as never,
			dateRulesOver({ mayEnter: { usr_anita: 'Anita Sen' } }),
		);
		return { service, posted, given, person: () => saved };
	}
	const clerk = { userId: 'adm_clerk', permissions: ['payroll.post'] } as never;
	const accountant = { userId: 'adm_ca', permissions: ['payroll.post', 'accounts.post'] } as never;
	const form = (over: object = {}) => ({
		amountINR: 5_000,
		givenOn: '2026-12-01',
		ledgerId: 'led_cash',
		perMonthINR: 1_000,
		note: '',
		version: 4,
		...over,
	});

	const table = [
		{ ledgerId: 'led_cash', givenOn: '2026-12-01', refused: null },
		{ ledgerId: 'led_bank', givenOn: '2026-11-28', refused: null },
		{ ledgerId: 'led_customer', givenOn: '2026-12-01', refused: 'pay_from_cash_or_bank' },
		{ ledgerId: 'led_salaries', givenOn: '2026-12-01', refused: 'pay_from_cash_or_bank' },
		{ ledgerId: 'led_advance', givenOn: '2026-12-01', refused: 'pay_from_cash_or_bank' },
		{ ledgerId: 'led_nowhere', givenOn: '2026-12-01', refused: 'pay_from_cash_or_bank' },
	];
	/** Priya joined on 1 April 2025; the clerk who gives it may date an entry back seven days. */
	const days = [
		{ givenOn: '2026-12-02', who: clerk, refused: 'paid_in_future', first: '2026-11-24' },
		{ givenOn: '2026-11-23', who: clerk, refused: 'date_past_role_limit', first: '2026-11-24' },
		{ givenOn: '2025-03-31', who: accountant, refused: 'date_before_event', first: '2025-04-01' },
	];
	for (const { givenOn, who, refused, first } of days)
		it(`given on ${givenOn}: ${refused}, and nothing is posted or owed`, async () => {
			const { service, posted, given, person } = desk();
			expect(await refusedDay(service.give(PRIYA.id, form({ givenOn }), who, now))).toEqual({
				code: refused,
				path: 'givenOn',
				field: 'payroll.advanceGivenOn',
				sent: givenOn,
				first,
				last: '2026-12-01',
			});
			expect([posted, given, person().advanceDueINR]).toEqual([[], [], 0]);
		});
	for (const row of table)
		it(`${row.ledgerId} on ${row.givenOn}: ${row.refused ?? '₹5,000 leaves it and is owed by the person'}`, async () => {
			const { service, posted, given, person } = desk();
			const giving = service.give(PRIYA.id, form({ ledgerId: row.ledgerId, givenOn: row.givenOn }), clerk, now);
			if (row.refused) {
				await expect(giving).rejects.toMatchObject({ response: { message: row.refused } });
				expect([posted, given, person().advanceDueINR]).toEqual([[], [], 0]);
				return;
			}
			await giving;
			expect(posted[0]?.lines).toEqual([
				{ ledger: { id: 'led_advance' }, locationId: 'loc_kolkata', debitPaise: 500_000 },
				{ ledger: { id: row.ledgerId }, locationId: 'loc_kolkata', creditPaise: 500_000 },
			]);
			expect(given.map((g) => g.amountPaise)).toEqual([500_000]);
			expect(person()).toMatchObject({ advanceDueINR: 5_000, advancePerMonthINR: 1_000, version: 5 });
		});

	it('the same form pressed twice gives one advance; the second press is told the person changed', async () => {
		const { service, posted, given, person } = desk();
		await service.give(PRIYA.id, form(), clerk, now);
		await expect(service.give(PRIYA.id, form(), clerk, now)).rejects.toMatchObject({
			status: 409,
			response: { message: 'employee_changed' },
		});
		expect([posted.length, given.length, person().advanceDueINR]).toEqual([1, 1, 5_000]);
	});
});

describe('a "Tax adjustment" added to a payslip is income tax: it posts to TDS payable and counts as tax deducted', () => {
	function books() {
		const rules = rulesOf({ ...BUILT_IN_PAYROLL_RULES, states: [MONTHLY] } as never);
		const store = new Map<string, PayrollRun>();
		const runs = {
			list: async () => [...store.values()],
			get: async (m: string) => store.get(m) ?? null,
			save: async (r: PayrollRun, expected: number | null) => {
				const saved = { ...r, version: expected === null ? 0 : expected + 1 };
				store.set(r.month, saved);
				return saved;
			},
		};
		const chart = chartWithMoney();
		const posted: Posted[] = [];
		const ledger = {
			chart: async () => chart,
			addLedger: async (write: { name: string; groupId: string }) => {
				const made = {
					id: `led_${write.name.toLowerCase().replace(/\W+/g, '_')}`,
					groupId: write.groupId,
					name: write.name,
					roles: [],
					active: true,
				};
				chart.ledgers.push(made);
				return made;
			},
			post: async (request: Posted) => {
				posted.push(request);
				return { id: `jv_${posted.length}` };
			},
		};
		// PF and ESI off for the person, so the only deductions are the State's tax and the lines added.
		const person: Employee = { ...PRIYA, pfOn: false, esiOn: false };
		const people = { list: async () => [person], get: async () => person, save: async (e: Employee) => e };
		const attendance: Attendance = {
			month: '2026-11',
			daysInMonth: 30,
			rows: [{ employeeId: person.id, paidDays: 30, leaveTaken: 0, note: '' }],
			lockedAt: at,
			lockedBy: 'adm_clerk',
			version: 1,
		};
		const payroll = new PayrollService(
			people as never,
			{ get: async () => attendance, save: async (sheet: Attendance) => sheet } as never,
			runs as never,
			ledger as never,
			{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}) } as never,
			{ append: async () => undefined } as never,
			{ forMonth: async () => rules, usedBy: async () => rules } as never,
			{ list: async () => [{ id: 'loc_kolkata', stateCode: '19' }] } as never,
			{ issue: async () => 'PS/26-27/000001' } as never,
		);
		const editor = new PayslipEditsService(
			runs as never,
			people as never,
			{ forMonth: async () => rules, usedBy: async () => rules } as never,
			{ append: async () => undefined } as never,
			{ accept: async () => ({}) } as never,
		);
		return { payroll, editor: editsAsRead(editor, runs), posted, store };
	}
	const boss = { userId: 'adm_ca', permissions: ['payroll.approve', 'payroll.post'] } as never;
	const credit = (voucher: Posted, ledgerId: string) =>
		voucher.lines.filter((l) => l.ledger.id === ledgerId).reduce((sum, l) => sum + (l.creditPaise ?? 0), 0);
	// ₹500 of tax taken beside the TDS line, and ₹200 held back for a uniform.
	const LINES = edits({
		added: [
			{ id: 't1', kind: 'tax_adjustment', name: 'Tax short deducted in October', paise: 50_000 },
			{ id: 'u1', kind: 'after_tax', name: 'Uniform', paise: 20_000 },
		],
	});

	const table = [
		{
			name: 'a tax adjustment and another deduction',
			lines: LINES,
			tdsPayable: 50_000,
			otherPayable: 20_000,
			net: 1_740_000 - 15_000 - 70_000,
		},
		{
			name: 'a tax adjustment alone',
			lines: edits({ added: [{ id: 't1', kind: 'tax_adjustment', name: 'Tax short', paise: 50_000 }] }),
			tdsPayable: 50_000,
			otherPayable: 0,
			net: 1_740_000 - 15_000 - 50_000,
		},
		{
			name: 'another deduction alone',
			lines: edits({ added: [{ id: 'u1', kind: 'after_tax', name: 'Uniform', paise: 20_000 }] }),
			tdsPayable: 0,
			otherPayable: 20_000,
			net: 1_740_000 - 15_000 - 20_000,
		},
	];
	for (const c of table)
		it(`${c.name}: TDS payable ₹${c.tdsPayable / 100}, other deductions ₹${c.otherPayable / 100}, and the journal balances`, async () => {
			const { payroll, editor, posted } = books();
			await payroll.prepare('2026-11', now);
			const edited = await editor.edit('2026-11', PRIYA.id, c.lines, undefined, now);
			expect(rowOf(edited)).toMatchObject({ grossPaise: 1_740_000, tdsPaise: 0, netPaise: c.net });
			const approved = await payroll.step(
				'2026-11',
				{ to: 'approved', version: edited.version } as never,
				boss,
				now,
			);
			await payroll.step('2026-11', { to: 'posted', version: approved.version } as never, boss, now);
			const journal = posted[0] as Posted;
			expect(credit(journal, 'led_tds')).toBe(c.tdsPayable);
			expect(credit(journal, 'led_other_salary_deductions_payable')).toBe(c.otherPayable);
			expect(credit(journal, 'led_payable')).toBe(c.net);
			const debits = journal.lines.reduce((sum, l) => sum + (l.debitPaise ?? 0), 0);
			const credits = journal.lines.reduce((sum, l) => sum + (l.creditPaise ?? 0), 0);
			expect([debits, credits]).toEqual([1_740_000, 1_740_000]);
		});

	it('is tax deducted so far for the year, and the month’s salary TDS to deposit', async () => {
		const { payroll, editor, store } = books();
		await payroll.prepare('2026-11', now);
		const edited = await editor.edit('2026-11', PRIYA.id, LINES, undefined, now);
		const approved = await payroll.step('2026-11', { to: 'approved', version: edited.version } as never, boss, now);
		await payroll.step('2026-11', { to: 'posted', version: approved.version } as never, boss, now);
		const run = store.get('2026-11') as PayrollRun;
		// ₹500, never the ₹200 held for the uniform.
		expect(yearToDate([run], PRIYA.id).tdsPaise).toBe(50_000);
		expect(incomeTaxDeducted(rowOf(run))).toBe(50_000);
		expect(salaryTdsDeductions([run], () => '392')).toEqual([
			{ date: '2026-11-01', amountINR: 500, reversed: false, code: '392' },
		]);
	});
});
