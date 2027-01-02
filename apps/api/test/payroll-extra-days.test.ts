import type { Attendance, Employee, PayrollRow, PayrollRun } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { payslipData, type PayslipInput } from '../src/documents/payslip-print';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';

/**
 * Pay for extra working days (brief 26 N6): each extra day the attendance row carries is paid from a day's pay (the
 * month's salary over its days) as its rule says, a half day earning half; the pay joins the gross but never the PF
 * wages or the pay heads; and the payslip shows it on one line naming the days.
 */

const now = new Date('2026-12-01T06:00:00.000Z');

/** ₹12,000 a month (₹6,000 basic, ₹2,000 DA, ₹4,000 special): ₹400 a day in a 30-day month. */
const MEERA = {
	id: 'emp_meera',
	name: 'Meera',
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
	pfOn: true,
	esiOn: false,
	structure: { basic: 6_000, da: 2_000, hra: 0, special: 4_000, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: '2025-04-01T00:00:00.000Z',
	updatedAt: '2025-04-01T00:00:00.000Z',
	version: 0,
} as Employee;
const EXTRA_DAYS = [
	{ day: '2026-11-15', reason: 'Diwali sale', pay: { kind: 'multiple' as const, times: 2 }, share: 1 },
	{ day: '2026-11-15', reason: 'Diwali sale', pay: { kind: 'fixed' as const, amountINR: 500 }, share: 0.5 },
	{ day: '2026-11-22', reason: 'Wedding season', pay: { kind: 'percent' as const, percent: 150 }, share: 1 },
];
const attendance = (extraDays?: typeof EXTRA_DAYS): Attendance =>
	({
		month: '2026-11',
		daysInMonth: 30,
		rows: [{ employeeId: 'emp_meera', paidDays: 30, leaveTaken: 0, note: '', ...(extraDays ? { extraDays } : {}) }],
		lockedAt: now.toISOString(),
		lockedBy: 'adm_ca',
		version: 1,
	}) as Attendance;

async function prepared(extraDays?: typeof EXTRA_DAYS): Promise<PayrollRow> {
	const runs = new Map<string, PayrollRun>();
	const service = new PayrollService(
		{ list: async () => [MEERA], get: async () => MEERA } as never,
		{ get: async () => attendance(extraDays) } as never,
		{
			list: async () => [...runs.values()],
			get: async (month: string) => runs.get(month) ?? null,
			save: vi.fn(async (r: PayrollRun) => r),
		} as never,
		{} as never,
		{} as never,
		{ append: async () => undefined } as never,
		{
			forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
			usedBy: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
		} as never,
		{ list: async () => [{ id: 'loc_bar', stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
	);
	return (await service.prepare('2026-11', now)).rows[0] as PayrollRow;
}

describe('extra working days in the run (N6)', () => {
	it('pays each from a day’s pay as its rule says, half for a half day; in the gross, not the PF wages or the heads', async () => {
		const plain = await prepared();
		const row = await prepared(EXTRA_DAYS);
		// ₹400 a day: twice it, half of ₹500, and 150% of it.
		expect(row.extraDays).toEqual([
			{ day: '2026-11-15', reason: 'Diwali sale', paise: 800_00 },
			{ day: '2026-11-15', reason: 'Diwali sale', paise: 250_00 },
			{ day: '2026-11-22', reason: 'Wedding season', paise: 600_00 },
		]);
		expect(row.extraDayPaise).toBe(1_650_00);
		expect(row.grossPaise - plain.grossPaise).toBe(1_650_00);
		expect(row.pfWagesPaise).toBe(plain.pfWagesPaise);
		expect(row.headsPaise).toEqual(plain.headsPaise);
		// A row with no extra days carries neither field.
		expect(plain).not.toHaveProperty('extraDayPaise');
		expect(plain).not.toHaveProperty('extraDays');
	});
});

const payslip = (row: Partial<PayrollRow>, earlier: Partial<PayrollRow>[] = []) => {
	const base = {
		employeeId: 'emp_meera',
		name: 'Meera',
		locationId: 'loc_bar',
		paidDays: 30,
		grossPaise: 12_000_00,
		pfWagesPaise: 0,
		pfEmployeePaise: 0,
		pfEmployerPaise: 0,
		epsPaise: 0,
		esiEmployeePaise: 0,
		esiEmployerPaise: 0,
		ptPaise: 0,
		tdsPaise: 0,
		advancePaise: 0,
		netPaise: 12_000_00,
	};
	const input: PayslipInput = {
		seller: { name: 'K.R. Marketing', lines: [] },
		month: '2026-11',
		row: { ...base, ...row } as PayrollRow,
		earlier: earlier.map((r) => ({ ...base, ...r }) as PayrollRow),
		employee: null,
		locationName: 'Barasat',
		stateName: 'West Bengal',
		daysInMonth: 30,
		paidOn: null,
		rulesFrom: '2026-04-01',
		year: '2026-27',
		pfChargesPaise: 0,
	};
	return payslipData(input).payTables?.earnings?.rows.find((r) => r.cells['head']?.startsWith('Extra day pay'));
};

describe('extra day pay on the payslip (N6)', () => {
	it('shows one line naming the days, with this month and the year so far', () => {
		const line = payslip(
			{
				extraDayPaise: 1_400_00,
				extraDays: [
					{ day: '2026-11-15', reason: 'Diwali sale', paise: 800_00 },
					{ day: '2026-11-22', reason: 'Wedding season', paise: 600_00 },
				],
			},
			[{ extraDayPaise: 400_00 }, {}],
		);
		expect(line).toEqual({
			cells: {
				head: 'Extra day pay (15, 22 Nov 2026)',
				monthlyRate: '₹0.00',
				thisMonth: '₹1,400.00',
				yearToDate: '₹1,800.00',
			},
			zero: false,
		});
	});

	it('names a day with two pay rules once', () => {
		const line = payslip({
			extraDayPaise: 1_650_00,
			extraDays: [
				{ day: '2026-11-15', reason: 'Diwali sale', paise: 800_00 },
				{ day: '2026-11-15', reason: 'Diwali sale', paise: 250_00 },
				{ day: '2026-11-22', reason: 'Wedding season', paise: 600_00 },
			],
		});
		expect(line?.cells).toMatchObject({ head: 'Extra day pay (15, 22 Nov 2026)', thisMonth: '₹1,650.00' });
	});

	it('shows the line as nothing when the month has no extra day', () => {
		expect(payslip({})).toEqual({
			cells: { head: 'Extra day pay', monthlyRate: '₹0.00', thisMonth: '₹0.00', yearToDate: '₹0.00' },
			zero: true,
		});
	});
});
