import { Reflector } from '@nestjs/core';
import { EmployeeEdit, type Employee, type OpeningPay, type PayrollRun } from '@saha-textile/contracts';
import { PAYROLL_EXPENSE_ROLES, broughtInMonths } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { OpeningPayController, OpeningPayService } from '../src/payroll/opening-pay';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';

/**
 * GL-1: pay from before the books start. Books that start on 1 September 2026, a person this company paid from April
 * in an earlier system: the year's tax, professional tax on a half-year's pay and the bonus come out as if those months
 * had been run here; who may save them, when, and what the form is told.
 */
const at = '2026-10-01T06:00:00.000Z';
const now = new Date(at);
const refusal = (code: string) => ({ response: { message: code } });

const month = (m: string, over: Partial<OpeningPay['months'][number]> = {}): OpeningPay['months'][number] => ({
	month: m,
	heads: { basic: 60_000, da: 0, hra: 30_000, special: 60_000, conveyance: 0, other: 0 },
	paidDays: 30,
	pfINR: 1_800,
	esiINR: 0,
	ptINR: 200,
	tdsINR: 9_000,
	bonusWagesINR: 7_000,
	bonusProvidedINR: 583,
	...over,
});
const BEFORE: OpeningPay = {
	year: '2026-27',
	months: ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08'].map((m) => month(m)),
	note: 'The old payroll, April to August',
};
const ASHA: Employee = {
	id: 'emp_asha',
	name: 'Asha',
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
	esiOn: false,
	// ₹1,50,000 a month, as before.
	structure: { basic: 60_000, da: 0, hra: 30_000, special: 60_000, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: at,
	updatedAt: at,
	version: 0,
};
/** The same months as runs of these books. */
const runsOf = (employee: Employee): PayrollRun[] =>
	broughtInMonths(employee, []).map((m) => ({
		id: `pay_${m.month}`,
		month: m.month,
		status: 'paid',
		rows: [m.row],
		rulesFrom: '2025-04-01',
		voucherId: `jv_${m.month}`,
		payVoucherId: null,
		approvedBy: 'adm_ca',
		approvedAt: at,
		createdAt: at,
		updatedAt: at,
		version: 2,
	}));
/** A State taxed twice a year on the half-year's actual pay, so September's tax needs April to August. */
const HALF_YEARLY = {
	stateCode: '19',
	ptFrequency: 'half_yearly' as const,
	ptBasis: 'actual' as const,
	ptSlabs: [
		{ upToPaise: 50_000_000, taxPaise: 50_000 },
		{ upToPaise: null, taxPaise: 125_000 },
	],
	ptMonths: [9, 3],
	ptDueDay: 21,
	lwfEmployeePaise: 0,
	lwfEmployerPaise: 0,
	lwfMonths: [],
	lwfDueDay: 15,
};

function payrollOf(employee: Employee, runs: PayrollRun[]) {
	const store = new Map(runs.map((r) => [r.month, r]));
	const rules = rulesOf({ ...BUILT_IN_PAYROLL_RULES, states: [HALF_YEARLY] } as never);
	return new PayrollService(
		{ list: async () => [employee], get: async () => employee } as never,
		{
			get: async (m: string) => ({
				month: m,
				daysInMonth: 30,
				rows: [{ employeeId: employee.id, paidDays: 30, leaveTaken: 0, note: '' }],
				lockedAt: at,
				lockedBy: 'adm_clerk',
				version: 1,
			}),
		} as never,
		{
			list: async () => [...store.values()],
			get: async (m: string) => store.get(m) ?? null,
			save: async (r: PayrollRun) => r,
		} as never,
		{ chart: async () => ({ groups: [], ledgers: [] }), voucherByKey: async () => null } as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}) } as never,
		{ append: async () => undefined } as never,
		{ forMonth: async () => rules, usedBy: async () => rules } as never,
		{ list: async () => [{ id: 'loc_kolkata', stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
		{ getFeatures: async () => ({ on: { pf: true, esi: true, bonus: true, gratuity: true, lwf: true } }) } as never,
	);
}

describe('the months brought in count as months run here', () => {
	it('gives September the same tax, professional tax and net pay, and the year the same tax and bonus', async () => {
		const broughtIn = payrollOf({ ...ASHA, openingPay: [BEFORE] }, []);
		const runHere = payrollOf(ASHA, runsOf({ ...ASHA, openingPay: [BEFORE] }));
		const [a, b] = [await broughtIn.prepare('2026-09', now), await runHere.prepare('2026-09', now)];
		expect(a.rows).toEqual(b.rows);
		// ₹7,50,000 before September and ₹1,50,000 in it: past the half-year's ₹5,00,000 slab.
		expect(a.rows[0]?.ptPaise).toBe(1_250_00);
		expect(a.rows[0]?.tax).toMatchObject({ yearSalaryPaise: 18_00_000_00, deductedBeforePaise: 45_000_00 });
		// Left out, the year is five months short of its salary and its tax.
		const without = (await payrollOf(ASHA, []).prepare('2026-09', now)).rows[0];
		expect(without?.tax).toMatchObject({ yearSalaryPaise: 10_50_000_00, deductedBeforePaise: 0 });
		expect(without?.ptPaise).toBe(500_00);
		expect(await broughtIn.incomeTax('emp_asha', '2026-09')).toEqual(
			await runHere.incomeTax('emp_asha', '2026-09'),
		);
		const bonus = await broughtIn.bonusYear('2026-27');
		expect(bonus).toEqual(await runHere.bonusYear('2026-27'));
		expect(bonus.rows[0]).toMatchObject({ wagesPaise: 35_000_00, providedPaise: 2_915_00, daysWorked: 150 });
	});

	it('never counts a month twice: one also run here is read from its run', async () => {
		const both = payrollOf({ ...ASHA, openingPay: [BEFORE] }, runsOf({ ...ASHA, openingPay: [BEFORE] }));
		const runHere = payrollOf(ASHA, runsOf({ ...ASHA, openingPay: [BEFORE] }));
		expect((await both.prepare('2026-09', now)).rows).toEqual((await runHere.prepare('2026-09', now)).rows);
	});
});

function build(options: { start?: string | null; people?: Employee[]; runs?: PayrollRun[] } = {}) {
	const audit = { append: vi.fn(async () => undefined) };
	const balances = vi.fn(async () => ({ led_sal: 7_50_000_00, led_tds: -9_000_00, led_other: 1 }));
	const service = new OpeningPayService(
		{ list: async () => options.people ?? [] } as never,
		{ list: async () => options.runs ?? [] } as never,
		{
			getProfile: async () => ({ booksStartOn: options.start === undefined ? '2026-09-01' : options.start }),
		} as never,
		{
			chart: async () => ({
				groups: [],
				ledgers: [
					{ id: 'led_sal', roles: [PAYROLL_EXPENSE_ROLES.salaries] },
					{ id: 'led_tds', roles: ['tds_payable'] },
					{ id: 'led_other', roles: [] },
				],
			}),
			balances,
		} as never,
		audit as never,
	);
	return { service, audit, balances };
}
const may = (...permissions: string[]) => ({ userId: 'adm_1', permissions }) as never;

describe('saving pay from before the books start', () => {
	const before = { ...ASHA, openingPay: [BEFORE] };
	const write = (openingPay?: OpeningPay[], over: Partial<Employee> = {}) => ({ ...ASHA, openingPay, ...over });
	const draft = runsOf(before)
		.map((r) => ({ ...r, month: '2026-09', status: 'draft' as const }))
		.slice(0, 1);
	const approved = draft.map((r) => ({ ...r, status: 'approved' as const }));

	it('refuses what is not a month of that year before the books, not employed, or already run', async () => {
		const save = (openingPay: OpeningPay[], over: Partial<Employee> = {}, runs: PayrollRun[] = []) =>
			build({ runs }).service.check(ASHA, write(openingPay, over), may());
		await expect(save([BEFORE])).resolves.toBeUndefined();
		await expect(save([{ ...BEFORE, months: [month('2026-09')] }])).rejects.toMatchObject(
			refusal('opening_pay_before_books_only'),
		);
		await expect(save([BEFORE], { joinedOn: '2026-04-15' })).rejects.toMatchObject(
			refusal('opening_pay_not_employed'),
		);
		await expect(save([BEFORE], {}, runsOf(before))).rejects.toMatchObject(refusal('opening_pay_settled'));
		await expect(build({ start: null }).service.check(null, write([BEFORE]), may())).rejects.toMatchObject(
			refusal('opening_pay_before_books_only'),
		);
		// Someone who may lock the books passes the first gate, and is still told the month is run here already.
		await expect(
			build({ runs: runsOf(before) }).service.check(ASHA, write([BEFORE]), may('accounts.lock')),
		).rejects.toMatchObject(refusal('opening_pay_month_run'));
	});

	it('is changed only by someone who may lock the books once a run of the year is approved', async () => {
		const changed = [{ ...BEFORE, months: [month('2026-04', { tdsINR: 10_000 }), ...BEFORE.months.slice(1)] }];
		const drafted = build({ runs: draft }).service;
		await expect(drafted.check(before, write(changed), may())).resolves.toBeUndefined();
		const { service } = build({ runs: approved });
		await expect(service.check(before, write(changed), may('payroll.edit'))).rejects.toMatchObject(
			refusal('opening_pay_settled'),
		);
		await expect(service.check(before, write([]), may('payroll.edit'))).rejects.toMatchObject(
			refusal('opening_pay_settled'),
		);
		await expect(service.check(before, write(changed), may('accounts.lock'))).resolves.toBeUndefined();
		// The same figures sent back, in any order, or nothing sent about them, are no change.
		const same = [{ ...BEFORE, months: [...BEFORE.months].reverse() }];
		await expect(service.check(before, write(same), may())).resolves.toBeUndefined();
		await expect(service.check(before, write(undefined), may())).resolves.toBeUndefined();
		// Moving the joining date checks what is kept against it.
		await expect(
			service.check(before, write(undefined, { joinedOn: '2026-06-01' }), may('accounts.lock')),
		).rejects.toMatchObject(refusal('opening_pay_not_employed'));
	});

	it('logs a change once, with the figures before and after and why; nothing for an untouched save', async () => {
		const { service, audit } = build();
		await service.log(null, before, may(), now);
		await service.log(
			before,
			{ ...before, openingPay: [{ ...BEFORE, months: [...BEFORE.months].reverse() }] },
			may(),
		);
		expect(audit.append).toHaveBeenCalledTimes(1);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'payroll.opening_pay.saved',
				entityId: 'emp_asha',
				diffs: [
					{
						field: 'openingPay',
						before: null,
						after: { months: 5, grossPaise: 7_50_000_00, tdsPaise: 45_000_00 },
					},
				],
				metadata: { year: '2026-27', reason: 'The old payroll, April to August' },
			}),
			undefined,
		);
		// Written in the save's own transaction when there is one.
		const context = { session: 'save' };
		await service.log(before, { ...before, openingPay: [] }, undefined, now, context);
		expect(audit.append).toHaveBeenLastCalledWith(
			expect.objectContaining({
				actorUserId: null,
				diffs: [expect.objectContaining({ after: null })],
				metadata: { year: '2026-27', reason: '' },
			}),
			context,
		);
	});

	it('holds a month’s deductions to its pay, a month once, and a source for the figures', () => {
		const errors = (openingPay: unknown) => {
			const parsed = EmployeeEdit.safeParse({ ...ASHA, openingPay });
			return parsed.success ? [] : parsed.error.issues.map((i) => i.message);
		};
		expect(errors([BEFORE])).toEqual([]);
		expect(errors([{ ...BEFORE, months: [month('2026-04', { tdsINR: 148_000 })] }])).toEqual([]);
		expect(errors([{ ...BEFORE, months: [month('2026-04', { tdsINR: 148_001 })] }])).toEqual([
			'opening_pay_over_gross',
		]);
		expect(errors([{ ...BEFORE, months: [month('2026-04'), month('2026-04')] }])).toEqual([
			'opening_pay_month_twice',
		]);
		expect(errors([{ ...BEFORE, note: ' ' }])).toHaveLength(1);
	});
});

describe('what the form is told', () => {
	it('names the months, and what is saved beside the opening balances for someone who may see the books', async () => {
		const people = [
			{ ...ASHA, openingPay: [BEFORE] },
			{ ...ASHA, id: 'emp_b' },
		];
		const { service, balances } = build({ people });
		expect(await service.setup(may('accounts.index'))).toEqual({
			booksStartOn: '2026-09-01',
			year: '2026-27',
			months: ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08'],
			broughtIn: { people: 1, grossPaise: 7_50_000_00, tdsPaise: 45_000_00 },
			books: { salariesPaise: 7_50_000_00, tdsPayablePaise: 9_000_00 },
		});
		expect(balances).toHaveBeenCalledWith('2026-08-31', expect.anything());
		expect((await service.setup(may('payroll.index'))).books).toBeNull();
		// A ledger nothing was brought in on stands at nothing.
		balances.mockResolvedValueOnce({} as never);
		expect((await service.setup(may('accounts.index'))).books).toEqual({ salariesPaise: 0, tdsPayablePaise: 0 });
		// Books that start with the year ask for nothing; so do books whose start is not set.
		expect(await build({ start: '2026-04-01' }).service.setup(may('accounts.index'))).toMatchObject({
			months: [],
			books: null,
		});
		expect(await build({ start: null }).service.setup(may())).toMatchObject({ booksStartOn: null, year: null });
	});

	it('is read by anyone who may see payroll', async () => {
		const setup = vi.fn(async () => 'setup');
		expect(await new OpeningPayController({ setup } as never).setup(may())).toBe('setup');
		expect(new Reflector().get(PERMISSIONS_KEY, OpeningPayController.prototype.setup)).toEqual(['payroll.index']);
	});
});
