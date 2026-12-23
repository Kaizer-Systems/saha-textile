import type { Attendance, Employee, PayrollRow, PayrollRun } from '@saha-textile/contracts';
import { PayslipEditsInput } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { PayslipEditsService } from '../src/payroll/payslip-edits';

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
		{ forMonth: async () => rules } as never,
		{ list: async () => [{ id: 'loc_kolkata', stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
		company as never,
	);
	const editor = new PayslipEditsService(
		runs as never,
		people as never,
		{ forMonth: async () => rules } as never,
		{ append: async () => undefined } as never,
		{ accept: async () => ({}) } as never,
		company as never,
	);
	return { payroll, editor, store, company };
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
	const cases = [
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
