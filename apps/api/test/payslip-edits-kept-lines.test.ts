import type { Attendance, Employee, PayrollRow, PayrollRun } from '@saha-textile/contracts';
import { PayslipEditsInput } from '@saha-textile/contracts';
import { rupeesInWords, type SwitchedScheme } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { payslipData } from '../src/documents/payslip-print';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { applyEdits, byRulesOf, PayslipEditsService } from '../src/payroll/payslip-edits';
import { editsAsRead } from './edit-as-read';

/**
 * Payfix: an edited payslip keeps every line the run worked out for the person (arrears of a revision dated back, pay
 * for an extra working day, the welfare fund) and changes only what the edit changes; the printed payslip adds up.
 */
const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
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
			lwfEmployeePaise: 300,
			lwfEmployerPaise: 1_500,
			lwfMonths: [11],
			lwfDueDay: 15,
		},
	],
});
const OLD = { basic: 10_000, da: 0, hra: 0, special: 6_000, conveyance: 0, other: 0 };
const NEW = { ...OLD, basic: 11_000, special: 6_600 };
const version = (from: string, structure: typeof OLD) => ({
	from,
	structure,
	ctcYearINR: null,
	reason: '',
	decrease: false,
	acceptedBy: null,
	acceptedAt: at,
	arrearsPaidIn: null,
});
/** Priya's raise from September was agreed in November: September and October are owed with November's pay. */
const PRIYA: Employee = {
	id: 'emp_priya',
	name: 'Priya Test',
	code: 'E-7',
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
	structure: NEW,
	salaryHistory: [version('2025-04-01', OLD), version('2026-09-01', NEW)],
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: at,
	updatedAt: at,
	version: 0,
};
/** She worked Sunday 8 November, paid a day's pay. */
const ATTENDANCE: Attendance = {
	month: '2026-11',
	daysInMonth: 30,
	rows: [
		{
			employeeId: 'emp_priya',
			paidDays: 30,
			leaveTaken: 0,
			note: '',
			extraDays: [{ day: '2026-11-08', reason: 'Puja rush', pay: { kind: 'multiple', times: 1 }, share: 1 }],
		},
	],
	lockedAt: at,
	lockedBy: 'adm_clerk',
	version: 1,
};
/** September and October, paid on the old salary. */
const paid = (month: string, days: number): PayrollRun =>
	({
		id: `pay_${month}`,
		month,
		status: 'paid',
		rows: [
			{
				employeeId: 'emp_priya',
				paidDays: days,
				grossPaise: 1_600_000,
				pfWagesPaise: 1_000_000,
				pfEmployeePaise: 120_000,
				ptPaise: 15_000,
				tdsPaise: 0,
				headsPaise: { basic: 1_000_000, special: 600_000 },
			},
		],
	}) as never;
const edits = (over: Record<string, unknown>) => PayslipEditsInput.parse(over);
const INCENTIVE = edits({ added: [{ id: 'p1', kind: 'taxable', name: 'Puja incentive', paise: 150_000 }] });

function service() {
	const store = new Map<string, PayrollRun>([
		['2026-09', paid('2026-09', 30)],
		['2026-10', paid('2026-10', 31)],
	]);
	const runs = {
		list: async () => [...store.values()],
		get: async (m: string) => store.get(m) ?? null,
		save: vi.fn(async (r: PayrollRun, expected: number | null) => {
			const saved = { ...r, version: expected === null ? 0 : expected + 1 };
			store.set(r.month, saved);
			return saved;
		}),
	};
	const people = {
		list: async () => [PRIYA],
		get: async (id: string) => (id === PRIYA.id ? PRIYA : null),
		save: async (e: Employee) => e,
	};
	const payroll = new PayrollService(
		people as never,
		{ get: async () => ATTENDANCE } as never,
		runs as never,
		{} as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}) } as never,
		{ append: async () => undefined } as never,
		{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
		{ list: async () => [{ id: 'loc_kolkata', stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
	);
	const editor = new PayslipEditsService(
		runs as never,
		people as never,
		{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
		{ append: vi.fn(async () => undefined) } as never,
		{ accept: vi.fn() } as never,
	);
	return { payroll, editor: editsAsRead(editor, runs) };
}

const rowOf = (run: PayrollRun) => run.rows[0] as PayrollRow;
const esiOn = (gross: number) => Math.ceil((gross * 0.75) / 100 / 100) * 100;
/** The printed payslip's earnings and deductions, in paise. */
function printed(row: PayrollRow) {
	const data = payslipData({
		seller: {} as never,
		month: '2026-11',
		row,
		earlier: [],
		employee: PRIYA,
		locationName: 'Kolkata',
		stateName: 'West Bengal',
	} as never);
	const paise = (money: unknown) => Math.round(Number(String(money).replace(/[₹,]/g, '')) * 100);
	const tables = data.payTables as Record<
		string,
		{ rows: { cells: Record<string, string>; total?: boolean; zero?: boolean }[] }
	>;
	const lines = (table: string) =>
		(tables[table]?.rows ?? []).map((r) => ({
			head: r.cells['head'],
			paise: paise(r.cells['thisMonth']),
			total: !!r.total,
		}));
	return {
		earnings: lines('earnings'),
		deductions: lines('deductions'),
		values: data.values as Record<string, string>,
	};
}

describe('an edited payslip keeps the run’s arrears, extra-day pay and welfare fund (payfix)', () => {
	it('adds a one-off line to the payslip the run made, and its gross, deductions, net and words agree', async () => {
		const { payroll, editor } = service();
		const before = rowOf(await payroll.prepare('2026-11', now));
		// The run: ₹17,600 for the month, ₹3,200 of arrears (₹2,000 of them PF wages), a day's pay, ₹3 welfare fund.
		expect(before).toMatchObject({
			arrearsPaise: 320_000,
			arrearsPfWagesPaise: 200_000,
			extraDayPaise: 58_667,
			lwfEmployeePaise: 300,
			grossPaise: 1_760_000 + 320_000 + 58_667,
			pfWagesPaise: 1_100_000 + 200_000,
			esiEmployeePaise: esiOn(2_138_667),
		});
		const after = rowOf(await editor.edit('2026-11', 'emp_priya', INCENTIVE, undefined, now));
		expect(after).toMatchObject({
			arrearsPaise: before.arrearsPaise,
			arrearsFor: before.arrearsFor,
			arrearsPfWagesPaise: before.arrearsPfWagesPaise,
			extraDayPaise: before.extraDayPaise,
			extraDays: before.extraDays,
			lwfEmployeePaise: before.lwfEmployeePaise,
			headsPaise: before.headsPaise,
			grossPaise: before.grossPaise + 150_000,
			pfWagesPaise: before.pfWagesPaise,
			pfEmployeePaise: before.pfEmployeePaise,
			pfEmployerPaise: before.pfEmployerPaise,
			epsPaise: before.epsPaise,
			ptPaise: before.ptPaise,
			tdsPaise: before.tdsPaise,
			advancePaise: before.advancePaise,
			checks: [],
		});
		// ESI follows the gross (the month's own pay keeps her in it); nothing else moves but the line added.
		const esiMore = esiOn(before.grossPaise + 150_000) - before.esiEmployeePaise;
		expect(after.esiEmployeePaise).toBe(before.esiEmployeePaise + esiMore);
		expect(after.netPaise).toBe(before.netPaise + 150_000 - esiMore);
		expect(after.byRules).toEqual(byRulesOf(before));
		// The printed payslip: its lines add up to the gross, and the net and its words follow.
		const was = printed(before);
		const is = printed(after);
		const earned = (p: typeof is) => p.earnings.filter((l) => !l.total).reduce((s, l) => s + l.paise, 0);
		expect([earned(was), earned(is)]).toEqual([before.grossPaise, after.grossPaise]);
		// The six heads, the arrears, the extra days' arrears and the extra day, then the line added, then the gross.
		const heads = was.earnings.map((l) => l.head);
		expect(is.earnings.map((l) => l.head)).toEqual([...heads.slice(0, 9), 'Puja incentive', ...heads.slice(9)]);
		const total = (p: typeof is) => p.deductions.find((l) => l.total)?.paise;
		expect(total(is)).toBe(after.grossPaise - after.netPaise);
		expect((total(is) ?? 0) - (total(was) ?? 0)).toBe(esiMore);
		expect([is.values['netPay'], is.values['amountInWords']]).toEqual([
			`₹${(after.netPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
			rupeesInWords(after.netPaise / 100),
		]);
	});

	it('keeps the lines through a head typed over, a draft prepared again, and the edit undone', async () => {
		const { payroll, editor } = service();
		const before = rowOf(await payroll.prepare('2026-11', now));
		const raised = rowOf(
			await editor.edit(
				'2026-11',
				'emp_priya',
				edits({ heads: { basic: 1_200_000 }, reasons: { basic: 'Promoted' } }),
				undefined,
				now,
			),
		);
		// ₹1,000 more basic: the gross and PF wages each grow by it, the arrears and the extra day stay.
		expect(raised).toMatchObject({
			grossPaise: before.grossPaise + 100_000,
			pfWagesPaise: before.pfWagesPaise + 100_000,
			arrearsPaise: before.arrearsPaise,
			extraDayPaise: before.extraDayPaise,
		});
		await editor.edit('2026-11', 'emp_priya', INCENTIVE, undefined, now);
		const again = rowOf(await payroll.prepare('2026-11', now));
		expect([again.grossPaise, again.edits?.added[0]?.name]).toEqual([
			before.grossPaise + 150_000,
			'Puja incentive',
		]);
		const undone = rowOf(await editor.edit('2026-11', 'emp_priya', edits({}), undefined, now));
		const { byRules: _b, edits: _e, checks: _c, ...plain } = undone;
		expect(plain).toEqual(before);
	});

	it('works from the heads a payslip edited before its PF wages were kept, and gives back what was kept', () => {
		// No scheme switched off in Settings › Features.
		const off: ReadonlySet<SwitchedScheme> = new Set();
		const { pay: rules, states, incomeTax } = RULES;
		const ctx = {
			e: PRIYA,
			month: '2026-11',
			rules,
			pfCeilings: [],
			stateRules: states[0] ?? null,
			off,
			incomeTax,
		};
		const row: PayrollRow = {
			employeeId: 'emp_priya',
			name: 'Priya Test',
			locationId: 'loc_kolkata',
			paidDays: 30,
			stateCode: '19',
			grossPaise: 2_100_000,
			pfWagesPaise: 1_300_000,
			pfEmployeePaise: 156_000,
			pfEmployerPaise: 156_000,
			epsPaise: 108_300,
			esiEmployeePaise: 15_800,
			esiEmployerPaise: 68_300,
			ptPaise: 15_000,
			tdsPaise: 0,
			advancePaise: 0,
			netPaise: 1_912_900,
			lwfEmployeePaise: 300,
			arrearsPaise: 340_000,
			arrearsPfWagesPaise: 200_000,
			headsPaise: { basic: 1_100_000, special: 660_000 },
		};
		const { pfWagesPaise: _p, epsPaise: _s, ...older } = byRulesOf(row);
		const edited = applyEdits({ ...row, byRules: older }, INCENTIVE, ctx);
		expect([edited.grossPaise, edited.pfWagesPaise]).toEqual([2_250_000, 1_100_000 + 200_000]);
		// Undone, a payslip that kept no PF wages leaves them as they stand.
		const undone = applyEdits({ ...edited, pfWagesPaise: 1, epsPaise: 2 }, edits({}), ctx);
		expect([undone.grossPaise, undone.pfWagesPaise, undone.epsPaise]).toEqual([2_100_000, 1, 2]);
		const kept = applyEdits(applyEdits(row, INCENTIVE, ctx), edits({}), ctx);
		expect([kept.pfWagesPaise, kept.epsPaise, kept.netPaise]).toEqual([1_300_000, 108_300, 1_912_900]);
	});
});
