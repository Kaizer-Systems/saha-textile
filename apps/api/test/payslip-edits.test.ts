import type { Attendance, Employee, PayrollRow, PayrollRun, SalaryRevisionInput } from '@saha-textile/contracts';
import { PayslipEditsInput } from '@saha-textile/contracts';
import type { SwitchedScheme } from '@saha-textile/core-domain';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { accountsRefusal } from '../src/ledger/accounts-refusal';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { applyEdits, byRulesOf, PayslipEditsController, PayslipEditsService } from '../src/payroll/payslip-edits';
import { editsAsRead } from './edit-as-read';

/**
 * Brief 26 PE2: payslips edited on a draft run: worked out again from their lines, checked, kept when the draft is
 * prepared again, refused at approval while a blocking check stands, and posted with their added lines.
 */
const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
const RULES = rulesOf({
	...BUILT_IN_PAYROLL_RULES,
	states: [
		{
			stateCode: '19',
			ptFrequency: 'monthly',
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
		},
	],
});

const employee = (id: string, locationId: string, over: Partial<Employee> = {}): Employee => ({
	id,
	name: id,
	code: '',
	designation: '',
	department: '',
	userId: null,
	locationId,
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
	structure: { basic: 10_000, da: 0, hra: 0, special: 6_000, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: at,
	updatedAt: at,
	version: 0,
	...over,
});
const PRIYA = employee('emp_priya', 'loc_kolkata', {
	pfOn: true,
	esiOn: true,
	structure: { basic: 8_700, da: 0, hra: 3_480, special: 5_220, conveyance: 0, other: 0 },
});
const PEOPLE = [PRIYA];
/** People only the keep-figures rows name. */
const EXTRA = [
	{ ...PRIYA, id: 'emp_refused' },
	{ ...PRIYA, id: 'emp_broken' },
	{ ...PRIYA, id: 'emp_half' },
	{ ...PRIYA, id: 'emp_none' },
	{ ...PRIYA, id: 'emp_once' },
];
/** What `keepFigures` is given: the new salary, when a head was typed, and the advance's instalment. */
type KeptTyped = { revision: SalaryRevisionInput | null; advancePerMonthINR?: number };
/** No scheme switched off in Settings › Features. */
const NONE_OFF: ReadonlySet<SwitchedScheme> = new Set();
const ctx = {
	e: PRIYA,
	month: '2026-11',
	rules: RULES.pay,
	pfCeilings: [],
	stateRules: RULES.states[0] ?? null,
	off: NONE_OFF,
	incomeTax: RULES.incomeTax,
};
const ATTENDANCE: Attendance = {
	month: '2026-11',
	daysInMonth: 30,
	rows: [{ employeeId: 'emp_priya', paidDays: 30, leaveTaken: 0, note: '' }],
	lockedAt: at,
	lockedBy: 'adm_clerk',
	version: 1,
};
const edits = (over: Record<string, unknown>) => PayslipEditsInput.parse(over);

/** A run prepared by the rules, its one row Priya's. */
function service(runOver: Partial<PayrollRun> = {}) {
	const store = new Map<string, PayrollRun>();
	const runs = {
		list: async () => [...store.values()],
		get: async (m: string) => store.get(m) ?? null,
		save: vi.fn(async (r: PayrollRun, expected: number | null) => {
			const saved = { ...r, version: expected === null ? 0 : expected + 1 };
			store.set(r.month, saved);
			return saved;
		}),
	};
	const ledger = {
		chart: async () => ({
			groups: [
				{ id: 'g_ind', systemKey: 'indirect_expenses' },
				{ id: 'g_cl', systemKey: 'current_liabilities' },
				{ id: 'g_dt', systemKey: 'duties_and_taxes' },
				{ id: 'g_prov', systemKey: 'provisions' },
			],
			ledgers: [
				{ id: 'led_tds', groupId: 'g_cl', name: 'TDS payable', roles: ['tds_payable'] },
				{ id: 'led_advance', groupId: 'g_cl', name: 'Staff advances', roles: ['staff_advance'] },
			],
		}),
		addLedger: vi.fn(async (w: { name: string }) => ({ id: `led_${w.name}` })),
		post: vi.fn(async () => ({ id: 'jv_1' })),
	};
	const payroll = new PayrollService(
		{
			list: async () => PEOPLE,
			get: async (id: string) => PEOPLE.find((p) => p.id === id) ?? null,
			save: async (e: Employee) => e,
		} as never,
		{ get: async () => ATTENDANCE, save: async (sheet: Attendance) => sheet } as never,
		runs as never,
		ledger as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}) } as never,
		{ append: async () => undefined } as never,
		{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
		{ list: async () => [{ id: 'loc_kolkata', stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
	);
	const audit = vi.fn(async () => undefined);
	const revisions = {
		keepFigures: vi.fn(async (id: string, _typed: KeptTyped) => {
			if (id === 'emp_refused') throw new BadRequestException(accountsRefusal('revision_not_after_last'));
			if (id === 'emp_broken') throw new Error('disk full');
			return {};
		}),
	};
	const editor = new PayslipEditsService(
		runs as never,
		{ get: async (id: string) => [...PEOPLE, ...EXTRA].find((p) => p.id === id) ?? null } as never,
		{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
		{ append: audit } as never,
		revisions as never,
	);
	return {
		payroll,
		editor: editsAsRead(editor, runs),
		opened: editor,
		runs,
		store,
		ledger,
		audit,
		runOver,
		revisions,
	};
}

describe('a payslip edited on a draft (PE2)', () => {
	it('works the payslip out again from its lines, keeps the rules’ beside it, and its checks', async () => {
		const { payroll, editor, audit } = service();
		const run = await payroll.prepare('2026-11', now);
		const rulesRow = run.rows[0] as PayrollRow;
		const edited = await editor.edit(
			'2026-11',
			'emp_priya',
			edits({
				heads: { basic: 900_000 },
				added: [{ id: 'l1', kind: 'taxable', name: 'Shop incentive', paise: 50_000 }],
				reasons: { basic: 'Paid for the day marked absent in error' },
			}),
			{ userId: 'adm_acc' } as never,
			now,
		);
		const row = edited.rows[0] as PayrollRow;
		expect(row).toMatchObject({ grossPaise: 1_820_000, pfEmployeePaise: 108_000, ptPaise: 15_000, checks: [] });
		expect(row.byRules).toEqual(byRulesOf(rulesRow));
		expect(row.headsPaise?.basic).toBe(900_000);
		expect(audit).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'payroll.payslip.edit', actorUserId: 'adm_acc' }),
			undefined,
		);
		// Undone, the payslip is the rules' again.
		const undone = await editor.edit('2026-11', 'emp_priya', edits({}), undefined, now);
		expect(undone.rows[0]).toMatchObject({ grossPaise: rulesRow.grossPaise, netPaise: rulesRow.netPaise });
		expect(undone.rows[0]?.edits).toBeUndefined();
	});

	it('keeps the edits when the draft is prepared again, and refuses approval while a blocking check stands', async () => {
		const { payroll, editor } = service();
		await payroll.prepare('2026-11', now);
		const blocked = await editor.edit(
			'2026-11',
			'emp_priya',
			edits({ deductions: { pf: 0 }, reasons: { pf: 'x' } }),
			undefined,
			now,
		);
		expect(blocked.rows[0]?.checks?.[0]).toMatchObject({ code: 'pf_below_law', blocking: true });
		const again = await payroll.prepare('2026-11', now);
		expect(again.rows[0]).toMatchObject({ pfEmployeePaise: 0, edits: { deductions: { pf: 0 } } });
		await expect(
			payroll.step(
				'2026-11',
				{ to: 'approved', bankLedgerId: null, paidOn: null, version: again.version },
				{ userId: 'adm_owner', permissions: ['payroll.approve', 'payroll.post'] } as never,
				now,
			),
		).rejects.toSatisfy((e) => code(e) === 'payroll_payslip_checks_blocking');
	});

	it('posts reimbursements and other deductions on their own ledgers', async () => {
		const { payroll, editor, ledger } = service();
		await payroll.prepare('2026-11', now);
		const run = await editor.edit(
			'2026-11',
			'emp_priya',
			edits({
				added: [
					{ id: 'a', kind: 'reimbursement', name: 'Travel', paise: 30_000 },
					{ id: 'b', kind: 'after_tax', name: 'Canteen', paise: 20_000 },
				],
			}),
			undefined,
			now,
		);
		const owner = { userId: 'adm_owner', permissions: ['payroll.approve', 'payroll.post'] } as never;
		const approved = await payroll.step(
			'2026-11',
			{ to: 'approved', bankLedgerId: null, paidOn: null, version: run.version },
			owner,
			now,
		);
		await payroll.step(
			'2026-11',
			{ to: 'posted', bankLedgerId: null, paidOn: null, version: approved.version },
			owner,
			now,
		);
		const lines = (
			ledger.post.mock.calls[0] as unknown as [
				{ lines: { ledger: { id: string }; debitPaise?: number; creditPaise?: number }[] },
			]
		)[0].lines;
		expect(lines).toContainEqual(
			expect.objectContaining({ ledger: { id: 'led_Staff reimbursements' }, debitPaise: 30_000 }),
		);
		expect(lines).toContainEqual(
			expect.objectContaining({ ledger: { id: 'led_Other salary deductions payable' }, creditPaise: 20_000 }),
		);
		const debits = lines.reduce((s, l) => s + (l.debitPaise ?? 0), 0);
		expect(debits).toBe(lines.reduce((s, l) => s + (l.creditPaise ?? 0), 0));
	});

	it('refuses a run not there, one not a draft, a person not on it; answers 409 on a save over another', async () => {
		const { payroll, editor, opened, runs, store } = service();
		await expect(editor.edit('2026-11', 'emp_priya', edits({}), undefined)).rejects.toSatisfy(
			(e) => status(e) === 404,
		);
		await payroll.prepare('2026-11', now);
		await expect(editor.edit('2026-11', 'nobody', edits({}), undefined)).rejects.toSatisfy(
			(e) => status(e) === 404,
		);
		// The page read the run before its last save.
		const older = { ...edits({}), version: 7 };
		await expect(opened.edit('2026-11', 'emp_priya', older, undefined)).rejects.toSatisfy(
			(e) => status(e) === 409 && code(e) === 'payroll_run_changed',
		);
		expect(runs.save).toHaveBeenCalledTimes(1);
		// Somebody else's save goes in between this one's reading and its save.
		runs.save.mockRejectedValueOnce(new Error('payroll_run_changed'));
		await expect(editor.edit('2026-11', 'emp_priya', edits({}), undefined)).rejects.toSatisfy(
			(e) => status(e) === 409,
		);
		runs.save.mockRejectedValueOnce(new Error('disk full'));
		await expect(editor.edit('2026-11', 'emp_priya', edits({}), undefined)).rejects.toThrow('disk full');
		// A row whose person is gone is not edited; a row saved before States reads the person's own.
		const prepared = store.get('2026-11') as PayrollRun;
		const first = prepared.rows[0] as PayrollRow;
		store.set('2026-11', {
			...prepared,
			rows: [
				{ ...first, stateCode: undefined },
				{ ...first, employeeId: 'ghost' },
			],
		});
		await expect(editor.edit('2026-11', 'ghost', edits({}), undefined)).rejects.toSatisfy((e) => status(e) === 404);
		expect((await editor.edit('2026-11', 'emp_priya', edits({}), undefined)).rows[0]?.grossPaise).toBe(
			first.grossPaise,
		);
		// A draft prepared since the run keeps the schemes switched off for it reads them from there; PF switched off
		// since does not reach it, and one other row on the run is left as it was.
		store.set('2026-11', {
			...prepared,
			switchedOff: ['pf'],
			rows: [first, { ...first, employeeId: 'emp_other' }],
		});
		const switched = await editor.edit('2026-11', 'emp_priya', edits({ heads: { basic: 900_000 } }), undefined);
		expect(switched.rows.map((r) => [r.employeeId, r.pfEmployeePaise])).toEqual([
			['emp_priya', 0],
			['emp_other', first.pfEmployeePaise],
		]);
		// A draft prepared before the run kept them reads the switches as they are now: none here.
		store.set('2026-11', { ...prepared, switchedOff: undefined });
		const asTheyAre = await editor.edit('2026-11', 'emp_priya', edits({ heads: { basic: 900_000 } }), undefined);
		expect(asTheyAre.rows[0]?.pfEmployeePaise).toBe(108_000);
		store.set('2026-11', { ...(store.get('2026-11') as PayrollRun), status: 'approved' });
		await expect(editor.edit('2026-11', 'emp_priya', edits({}), undefined)).rejects.toSatisfy(
			(e) => code(e) === 'payroll_run_approved',
		);
	});
});

describe('applying edits to a row (PE2)', () => {
	const row = (over: Partial<PayrollRow> = {}) =>
		({
			employeeId: 'emp_priya',
			stateCode: '19',
			grossPaise: 1_740_000,
			pfWagesPaise: 870_000,
			pfEmployeePaise: 104_400,
			pfEmployerPaise: 104_400,
			epsPaise: 72_500,
			esiEmployeePaise: 13_100,
			esiEmployerPaise: 56_600,
			ptPaise: 15_000,
			tdsPaise: 0,
			advancePaise: 0,
			netPaise: 1_607_500,
			lwfEmployeePaise: 300,
			headsPaise: { basic: 870_000, hra: 348_000, special: 522_000 },
			...over,
		}) as PayrollRow;

	it('takes the welfare fund off the net, and the State’s tax on a changed gross (none without the State)', () => {
		const up = applyEdits(row(), edits({ heads: { special: 2_000_000 }, reasons: { special: 'x' } }), ctx);
		expect(up).toMatchObject({ ptPaise: 15_000 });
		expect(up.netPaise).toBe(up.grossPaise - up.pfEmployeePaise - up.esiEmployeePaise - 15_000 - 300);
		const down = applyEdits(row(), edits({ heads: { special: 0 }, reasons: { special: 'x' } }), ctx);
		expect(down.ptPaise).toBe(11_000);
		expect(
			applyEdits(row(), edits({ heads: { special: 0 }, reasons: { special: 'x' } }), { ...ctx, stateRules: null })
				.ptPaise,
		).toBe(0);
		const noLwf = applyEdits(
			row({ lwfEmployeePaise: undefined, headsPaise: undefined }),
			edits({ heads: { basic: 10 } }),
			ctx,
		);
		expect(noLwf.headsPaise).toMatchObject({ basic: 10, hra: 0 });
	});

	it('works a second edit from the payslip by the rules kept, not the edited one', () => {
		const once = applyEdits(row(), edits({ heads: { basic: 900_000 }, reasons: { basic: 'x' } }), ctx);
		const twice = applyEdits(once, edits({ heads: { hra: 400_000 }, reasons: { hra: 'x' } }), ctx);
		expect(twice.headsPaise).toMatchObject({ basic: 870_000, hra: 400_000 });
		expect(twice.byRules).toEqual(once.byRules);
	});

	it('hands the route to the service', () => {
		const svc = { edit: vi.fn() };
		const body = { ...edits({}), version: 2 };
		new PayslipEditsController(svc as never).edit({ month: '2026-11', employeeId: 'emp_priya' }, body, undefined);
		expect(svc.edit).toHaveBeenCalledWith('2026-11', 'emp_priya', body, undefined);
	});
});

describe('keeping the new figures as the salary (PE4, PE-D3)', () => {
	const row = (employeeId: string, over: Partial<PayrollRow>) =>
		({ employeeId, paidDays: 30, grossPaise: 0, netPaise: 0, ...over }) as PayrollRow;
	const published = (rows: PayrollRow[]): PayrollRun =>
		({ month: '2026-11', status: 'posted', rows, version: 3 }) as never;

	it('saves the heads typed and the lines added every month from next month, and an advance’s instalment typed', async () => {
		const { editor, store, revisions } = service();
		store.set(
			'2026-11',
			published([
				row('emp_priya', {
					edits: edits({
						heads: { basic: 900_000 },
						added: [
							{ id: 'a', kind: 'taxable', name: 'Shop allowance', paise: 50_000, oneOff: false },
							{ id: 'b', kind: 'taxable', name: 'Diwali incentive', paise: 90_000, oneOff: true },
						],
						deductions: { advance: 50_000 },
					}),
				}),
				// 15 of 30 days paid: ₹4,500 typed is ₹9,000 for the month.
				row('emp_half', { paidDays: 15, edits: edits({ heads: { basic: 450_000 } }) }),
				row('emp_none', { paidDays: 0, edits: edits({ deductions: { advance: 10_000 } }) }),
				row('emp_refused', { edits: edits({ heads: { basic: 1 } }) }),
				row('emp_broken', { edits: edits({ heads: { basic: 1 } }) }),
				row('emp_plain', {}),
				row('emp_once', {
					edits: edits({
						added: [{ id: 'c', kind: 'taxable', name: 'Puja gift', paise: 50_000, oneOff: true }],
					}),
				}),
			]),
		);
		const results = await editor.keep(
			'2026-11',
			['emp_priya', 'emp_half', 'emp_none', 'emp_refused', 'emp_broken', 'emp_plain', 'emp_once'],
			{ userId: 'adm_acc' } as never,
			now,
		);
		expect(results.map((r) => [r.employeeId, r.ok, r.problem])).toEqual([
			['emp_priya', true, null],
			['emp_half', true, null],
			['emp_none', true, null],
			['emp_refused', false, 'revision_not_after_last'],
			['emp_broken', false, 'failed'],
			['emp_plain', false, 'payroll_row_not_found'],
			['emp_once', true, null],
		]);
		// What stays is the person's pay, each in one save: a one-off line changes nothing.
		const typed = Object.fromEntries(revisions.keepFigures.mock.calls.map(([id, figures]) => [id, figures]));
		expect(Object.keys(typed)).toEqual(['emp_priya', 'emp_half', 'emp_none', 'emp_refused', 'emp_broken']);
		expect(typed['emp_priya']).toMatchObject({
			revision: { from: '2026-12-01', way: { kind: 'heads', structure: { basic: 9_000, other: 500 } } },
			advancePerMonthINR: 500,
		});
		expect(typed['emp_half']).toMatchObject({ revision: { way: { structure: { basic: 9_000 } } } });
		expect(typed['emp_half']).not.toHaveProperty('advancePerMonthINR');
		expect(typed['emp_none']).toEqual({ revision: null, advancePerMonthINR: 100 });
	});

	it('refuses a run not there or not published yet, and hands the route to the service', async () => {
		const { editor, payroll } = service();
		await expect(editor.keep('2026-11', ['emp_priya'], undefined)).rejects.toSatisfy((e) => status(e) === 404);
		await payroll.prepare('2026-11', now);
		await expect(editor.keep('2026-11', ['emp_priya'], undefined)).rejects.toSatisfy(
			(e) => code(e) === 'payroll_run_not_published',
		);
		const svc = { keep: vi.fn() };
		new PayslipEditsController(svc as never).keep('2026-11', { employeeIds: ['emp_priya'] }, undefined);
		expect(svc.keep).toHaveBeenCalledWith('2026-11', ['emp_priya'], undefined);
	});
});

describe('a payslip with income tax, edited for the first time and again', () => {
	/**
	 * ₹1,50,000 a month (basic 90,000, HRA 40,000, special 20,000), new regime. The year's ₹18,00,000 less ₹75,000 is
	 * ₹17,25,000: tax 20,000 + 40,000 + 60,000 + 25,000 = ₹1,45,000, ₹1,50,800 with cess. ₹88,300 was deducted from
	 * April to October, so ₹62,500 over the five months left is ₹12,500. Edit payslip's own test works the same payslip.
	 */
	const paid: PayrollRow = {
		employeeId: 'emp_priya',
		name: 'Priya',
		locationId: 'loc_kolkata',
		paidDays: 30,
		stateCode: '19',
		grossPaise: 15_000_000,
		pfWagesPaise: 9_000_000,
		pfEmployeePaise: 180_000,
		pfEmployerPaise: 180_000,
		epsPaise: 125_000,
		esiEmployeePaise: 0,
		esiEmployerPaise: 0,
		ptPaise: 20_000,
		tdsPaise: 1_250_000,
		advancePaise: 0,
		netPaise: 13_550_000,
		headsPaise: { basic: 9_000_000, hra: 4_000_000, special: 2_000_000 },
		tax: {
			regime: 'new',
			yearSalaryPaise: 180_000_000,
			deductionsPaise: 7_500_000,
			taxablePaise: 172_500_000,
			yearTaxPaise: 15_080_000,
			deductedBeforePaise: 8_830_000,
			monthsLeft: 5,
			input: {
				regime: 'new',
				ageBand: 'below_60',
				salaryPaise: 180_000_000,
				hraPaise: 48_000_000,
				basicDaPaise: 108_000_000,
				pfPaise: 2_160_000,
				professionalTaxPaise: 240_000,
				rentPaise: 0,
				metro: false,
				s80cPaise: 0,
				s80dPaise: 0,
				homeLoanInterestPaise: 0,
			},
		},
	};
	const taxed = {
		...ctx,
		e: { ...PRIYA, esiOn: false },
		stateRules: { ...RULES.states[0], ptSlabs: [{ upToPaise: null, taxPaise: 20_000 }] } as typeof ctx.stateRules,
	};
	const raised = edits({ heads: { basic: 10_000_000 }, reasons: { basic: 'Revised' } });

	it('works the year again with the basic raised by ₹10,000, and to the same figures once saved', () => {
		// ₹17,35,000 taxable: ₹1,47,000, ₹1,52,880 with cess; less ₹88,300 is ₹64,580, ₹12,916 a month.
		const figures = {
			grossPaise: 16_000_000,
			pfEmployeePaise: 180_000,
			ptPaise: 20_000,
			tdsPaise: 1_291_600,
			netPaise: 14_508_400,
			tax: { taxablePaise: 173_500_000, yearTaxPaise: 15_288_000 },
		};
		const first = applyEdits(paid, raised, taxed);
		expect(first).toMatchObject(figures);
		expect(first.byRules).toMatchObject({ tdsPaise: 1_250_000, netPaise: 13_550_000, tax: paid.tax });
		expect(applyEdits(first, raised, taxed)).toMatchObject(figures);
		expect(applyEdits(first, edits({}), taxed)).toMatchObject({
			tdsPaise: 1_250_000,
			netPaise: 13_550_000,
			tax: paid.tax,
		});
	});
});
