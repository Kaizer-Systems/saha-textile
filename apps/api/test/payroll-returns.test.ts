import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Employee, PayrollRow, PayrollRun } from '@saha-textile/contracts';
import { TDS_DUE_DATES, TDS_FORM_SET, TDS_FORMS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/** Payslips (accounts brief S6), the schemes (S2) and the statutory returns with their portal files (S7). */

const refusal = (code: string) => ({ response: { message: code } });
const ca = { userId: 'adm_ca', permissions: ['accounts.post'] } as never;

const employee = (id: string, name: string, each: number, over: Partial<Employee> = {}) =>
	({
		id,
		name,
		code: '',
		locationId: 'loc_bar',
		joinedOn: '2025-04-01',
		leftOn: null,
		pan: '',
		uan: '',
		esiNumber: '',
		bankAccount: '',
		ifsc: '',
		pfOn: true,
		structure: { basic: each, da: 0, hra: 0, special: each, conveyance: 0, other: 0 },
		...over,
	}) as Employee;
const PEOPLE = [
	employee('emp_meera', 'Meera', 16_000, {
		code: 'E01',
		pan: 'ABCDE1234F',
		uan: '100200300400',
		bankAccount: '50100012345678',
		ifsc: 'HDFC0001234',
	}),
	// Within the ESI limit; left during November.
	employee('emp_priya', 'Priya', 9_000, { uan: '100200300401', esiNumber: '3101234567', leftOn: '2026-11-20' }),
	employee('emp_rahul', 'Rahul', 8_000, { bankAccount: '1234', ifsc: 'ZZZZ0000001', leftOn: '2026-10-15' }),
	// Not on November's roll: joined after it, or left before it.
	employee('emp_new', 'Newcomer', 8_000, { joinedOn: '2026-12-01' }),
	employee('emp_old', 'Old hand', 8_000, { leftOn: '2026-10-31' }),
];

const row = (employeeId: string, name: string, over: Partial<PayrollRow> = {}): PayrollRow => ({
	employeeId,
	name,
	locationId: 'loc_bar',
	paidDays: 30,
	grossPaise: 0,
	pfWagesPaise: 0,
	pfEmployeePaise: 0,
	pfEmployerPaise: 0,
	epsPaise: 0,
	esiEmployeePaise: 0,
	esiEmployerPaise: 0,
	ptPaise: 0,
	tdsPaise: 0,
	advancePaise: 0,
	netPaise: 0,
	...over,
});
const MEERA_NOV = row('emp_meera', 'Meera', {
	grossPaise: 3_200_000,
	pfWagesPaise: 1_600_000,
	pfEmployeePaise: 180_000,
	pfEmployerPaise: 180_000,
	epsPaise: 125_000,
	ptPaise: 15_000,
	netPaise: 3_005_000,
	lwfEmployeePaise: 0,
	lwfEmployerPaise: 0,
	headsPaise: { basic: 1_600_000, da: 0, hra: 0, conveyance: 0, special: 1_600_000, other: 0 },
});
/** A row saved before the heads were kept: they are worked out from her structure. */
const PRIYA_NOV = row('emp_priya', 'Priya', {
	paidDays: 29,
	grossPaise: 1_740_000,
	pfWagesPaise: 870_000,
	pfEmployeePaise: 104_400,
	pfEmployerPaise: 104_400,
	epsPaise: 0,
	esiEmployeePaise: 13_100,
	esiEmployerPaise: 56_600,
	ptPaise: 13_000,
	tdsPaise: 5_000,
	advancePaise: 100_000,
	netPaise: 1_504_500,
});
/** Someone no longer in the register. */
const GONE_NOV = row('emp_gone', 'Gone', {
	grossPaise: 900_000,
	tdsPaise: 2_000,
	esiEmployeePaise: 6_800,
	netPaise: 891_200,
});

const run = (month: string, status: string, rows: PayrollRow[], over: Partial<PayrollRun> = {}) =>
	({
		id: `pay_${month}`,
		month,
		status,
		rows,
		rulesFrom: '2026-04-01',
		voucherId: null,
		payVoucherId: null,
		approvedBy: null,
		approvedAt: null,
		createdAt: '2026-12-01T06:00:00.000Z',
		updatedAt: '2026-12-01T06:00:00.000Z',
		version: 1,
		...over,
	}) as PayrollRun;
const RUNS = [
	run('2026-09', 'posted', [row('emp_meera', 'Meera', { tdsPaise: 1_000, grossPaise: 3_200_000 })]),
	// Saved before the EPF charges and welfare fund were kept: none of those for October.
	run('2026-10', 'posted', [
		row('emp_meera', 'Meera', { pfEmployeePaise: 180_000, pfEmployerPaise: 180_000, ptPaise: 15_000 }),
	]),
	run('2026-11', 'paid', [MEERA_NOV, PRIYA_NOV, GONE_NOV], {
		paidOn: '2026-12-01',
		schemesFrom: '2026-04-01',
		pfAdminPaise: 50_000,
		edliPaise: 23_400,
	}),
	// December: the welfare fund, one row without the employer's share kept.
	run('2026-12', 'posted', [
		row('emp_meera', 'Meera', { lwfEmployeePaise: 300, lwfEmployerPaise: 1_500, grossPaise: 3_200_000 }),
		row('emp_priya', 'Priya', { lwfEmployeePaise: 300, advancePaise: 100_000, grossPaise: 1_740_000 }),
	]),
	run('2027-01', 'draft', [MEERA_NOV]),
];

function build(
	options: {
		runs?: PayrollRun[];
		filings?: unknown[];
		payments?: unknown[];
		issuer?: { legalName?: string; tradeName?: string };
		insertFails?: unknown;
		dueRules?: unknown[];
		forms?: unknown[];
		noRules?: boolean;
		rules?: ReturnType<typeof rulesOf>;
	} = {},
) {
	const runs = options.runs ?? RUNS;
	const filings = {
		list: async () => options.filings ?? [],
		payments: async () => options.payments ?? [],
		insert: vi.fn(async () => {
			if (options.insertFails !== undefined) throw options.insertFails;
		}),
	};
	const advances = {
		schedule: vi.fn(async () => ({
			rows: [
				{ month: '2026-09', recoveredPaise: 0 },
				{ month: '2026-10', recoveredPaise: 100_000 },
				{ month: '2026-11', recoveredPaise: 100_000 },
				{ month: '2026-12', recoveredPaise: 0 },
			],
		})),
	};
	const formats = {
		seller: vi.fn(async (fallback: unknown) => fallback),
		shownOf: vi.fn(async (_ref: unknown) => ({ tradeName: 'Saha Textile', legalName: '', ...options.issuer })),
		renderActiveCopies: vi.fn(async (_doc: string, pages: unknown[]) => new Uint8Array([pages.length])),
	};
	const service = new PayrollReturnsService(
		{ list: async () => runs, get: async (month: string) => runs.find((r) => r.month === month) ?? null } as never,
		{ list: async () => PEOPLE } as never,
		filings as never,
		// Barasat is in West Bengal: a row saved before States were kept takes its location's State (owner lock 12 Dec).
		{ get: async (id: string) => (id === 'loc_bar' ? { id, name: 'Barasat', stateCode: '19' } : null) } as never,
		{
			forMonth: async () => options.rules ?? rulesOf(BUILT_IN_PAYROLL_RULES),
			usedBy: async () => options.rules ?? rulesOf(BUILT_IN_PAYROLL_RULES),
		} as never,
		advances as never,
		formats as never,
		null,
		options.noRules
			? null
			: ({
					ruleSetEntries: async (set: string) =>
						set === TDS_FORM_SET
							? (options.forms ?? TDS_FORMS.entries)
							: (options.dueRules ?? TDS_DUE_DATES.entries),
				} as never),
		null,
		dateRulesOver(),
	);
	return { service, filings, advances, formats };
}

describe('which schemes apply (S2)', () => {
	it('counts only the people on the month’s roll, and those within ESI’s wage limit', async () => {
		const lines = await build().service.schemes('2026-11');
		expect(lines.map((l) => [l.scheme, l.headcount, l.eligible, l.status])).toEqual([
			['pf', 2, null, 'voluntary'],
			['esi', 2, 1, 'not_yet'],
			['bonus', 2, null, 'not_yet'],
			['gratuity', 2, null, 'not_yet'],
			['pt', 2, null, 'applies'],
			['lwf', 2, null, 'applies'],
		]);
	});
});

describe('payslips (S6)', () => {
	it('prints the heads kept with the run, PF on its capped wages, and the bank the pay went to', async () => {
		const slip = await build().service.payslip('2026-11', 'emp_meera');
		expect(slip).toMatchObject({
			month: '2026-11',
			company: 'Saha Textile',
			name: 'Meera',
			code: 'E01',
			location: 'Barasat',
			uan: '100200300400',
			daysInMonth: 30,
			paidDays: 30,
			earnings: [
				{ head: 'basic', paise: 1_600_000 },
				{ head: 'special', paise: 1_600_000 },
			],
			grossPaise: 3_200_000,
			deductions: [
				{ key: 'pf', paise: 180_000, wagesPaise: 1_500_000, ratePct: 12, recovery: null },
				{ key: 'pt', paise: 15_000, wagesPaise: null, recovery: null },
			],
			totalDeductionsPaise: 195_000,
			netPaise: 3_005_000,
			paidTo: { bank: 'HDFC Bank', last4: '5678' },
			paidOn: '2026-12-01',
			rulesFrom: '2026-04-01',
			schemesFrom: '2026-04-01',
			status: 'paid',
		});
		expect(slip.netWords).toMatch(/thirty thousand fifty/i);
	});

	it('gives PF the rate of the month’s own payroll rules, not one written in words', async () => {
		const rules = rulesOf({ ...BUILT_IN_PAYROLL_RULES, pfRatePct: 10 });
		const slip = await build({ rules }).service.payslip('2026-11', 'emp_priya');
		expect(slip.deductions.find((d) => d.key === 'pf')).toMatchObject({ ratePct: 10 });
		expect(slip.deductions.filter((d) => d.ratePct !== undefined).map((d) => d.key)).toEqual(['pf']);
	});

	it('works the heads out for an older row, and counts which recovery of her advance this month is', async () => {
		const slip = await build().service.payslip('2026-11', 'emp_priya');
		expect(slip.company).toBe('Saha Textile');
		expect(slip.earnings).toEqual([
			{ head: 'basic', paise: 870_000 },
			{ head: 'special', paise: 870_000 },
		]);
		expect(slip.deductions.map((d) => [d.key, d.paise, d.recovery])).toEqual([
			['pf', 104_400, null],
			['esi', 13_100, null],
			['pt', 13_000, null],
			['tds', 5_000, null],
			['advance', 100_000, { n: 2, of: 2 }],
		]);
		// No bank number: no "paid to".
		expect(slip.paidTo).toBeNull();
	});

	it('shows no recovery count in a month not yet recovered, and the welfare fund when deducted', async () => {
		const slip = await build({ issuer: { tradeName: '' } }).service.payslip('2026-12', 'emp_priya');
		expect(slip).toMatchObject({ company: '', paidOn: null, schemesFrom: null, status: 'posted' });
		expect(slip.deductions).toEqual([
			{ key: 'lwf', paise: 300, wagesPaise: null, recovery: null },
			{ key: 'advance', paise: 100_000, wagesPaise: null, recovery: null },
		]);
	});

	it('prints someone gone from the register with what the run kept, and names a bank only it knows', async () => {
		const gone = await build().service.payslip('2026-11', 'emp_gone');
		expect(gone).toMatchObject({ code: '', uan: '', earnings: [], paidTo: null });
		const rahul = row('emp_rahul', 'Rahul', { locationId: 'loc_shop', grossPaise: 1_600_000, netPaise: 1_600_000 });
		const shop = await build({ runs: [run('2026-10', 'posted', [rahul])] }).service.payslip('2026-10', 'emp_rahul');
		expect(shop).toMatchObject({ location: '', paidTo: { bank: 'ZZZZ0000001', last4: '1234' } });
		// A run not yet paid has given no payslip numbers.
		expect(shop.payslipNo).toBeNull();
	});

	it('takes the business’s names from the payslip’s own details, at the place it was paid at, as its PDF does', async () => {
		const { service, formats } = build({ issuer: { legalName: 'K.R. Marketing' } });
		expect((await service.payslip('2026-11', 'emp_meera')).company).toBe('K.R. Marketing');
		const { createdAt } = RUNS.find(({ month }) => month === '2026-11') as PayrollRun;
		expect(formats.shownOf.mock.calls).toEqual([
			[{ doc: 'payslip', id: '2026-11:emp_meera', locationId: 'loc_bar', issuedAt: createdAt }],
		]);
	});

	it('says what was paid: the account the run kept, and the heads of an older row from the salary of its month', async () => {
		const meera = row('emp_meera', 'Meera', {
			paidDays: 31,
			grossPaise: 3_200_000,
			onPayslip: {
				ratesPaise: {},
				designation: '',
				department: '',
				workplace: 'The old shop',
				paidTo: { account: 'XXXX4821', ifsc: 'SBIN0000001' },
			},
		});
		const slip = await build({ runs: [run('2026-10', 'paid', [meera])] }).service.payslip('2026-10', 'emp_meera');
		expect(slip.paidTo).toEqual({ bank: 'State Bank of India', last4: '4821' });
		expect(slip.location).toBe('The old shop');
		expect(slip.earnings.map(({ paise }) => paise)).toEqual([1_600_000, 1_600_000]);
	});

	it('carries the payslip number its paid run gave it (PS4)', async () => {
		const rahul = row('emp_rahul', 'Rahul', {
			grossPaise: 1_600_000,
			netPaise: 1_600_000,
			payslipNo: 'PS/26-27/000124',
		});
		const slip = await build({ runs: [run('2026-10', 'paid', [rahul])] }).service.payslip('2026-10', 'emp_rahul');
		expect(slip.payslipNo).toBe('PS/26-27/000124');
	});

	it('lists the rest of the gross and every added line, so the payslip adds up (payfix bug 3)', async () => {
		// Not edited: arrears and extra day pay are in the gross beside the heads.
		const plain = row('emp_rahul', 'Rahul', {
			arrearsPaise: 50_000,
			arrearsExtraPaise: 6_666,
			extraDayPaise: 70_000,
		});
		const before = await build({ runs: [run('2026-10', 'posted', [plain])] }).service.payslip(
			'2026-10',
			'emp_rahul',
		);
		// Extra days topped up with a rise's arrears are a line of their own (extra-day arrears brief, 3 Dec 2026).
		expect(before.otherEarnings).toEqual([
			{ key: 'arrears', name: '', paise: 50_000 },
			{ key: 'arrears_extra', name: '', paise: 6_666 },
			{ key: 'extra_day', name: '', paise: 70_000 },
		]);
		expect([before.otherDeductions, before.reimbursements]).toEqual([[], []]);
		// Edited: the arrears the run worked out stay (payfix), then the lines added on the edit page, each in its
		// section, and the deductions' total with them.
		const line = (id: string, kind: string, name: string, paise: number) => ({
			id,
			kind,
			name,
			paise,
			oneOff: true,
		});
		const edited = row('emp_rahul', 'Rahul', {
			arrearsPaise: 50_000,
			edits: {
				heads: {},
				deductions: {},
				reasons: {},
				added: [
					line('a1', 'taxable', 'Puja sale incentive', 150_000),
					line('a2', 'reimbursement', 'Bus fare', 12_000),
					line('a3', 'after_tax', 'Canteen', 30_000),
				],
			} as never,
		});
		const after = await build({ runs: [run('2026-10', 'posted', [edited])] }).service.payslip(
			'2026-10',
			'emp_rahul',
		);
		expect(after.otherEarnings).toEqual([
			{ key: 'arrears', name: '', paise: 50_000 },
			{ key: 'added', name: 'Puja sale incentive', paise: 150_000 },
		]);
		expect(after.otherDeductions).toEqual([{ name: 'Canteen', paise: 30_000 }]);
		expect(after.reimbursements).toEqual([{ name: 'Bus fare', paise: 12_000 }]);
		expect(after.totalDeductionsPaise - before.totalDeductionsPaise).toBe(30_000);
	});

	it('refuses a month with no run and someone not in it', async () => {
		const { service } = build();
		const noRun = service.payslip('2026-05', 'emp_meera');
		await expect(noRun).rejects.toBeInstanceOf(NotFoundException);
		await expect(noRun).rejects.toMatchObject(refusal('payroll_run_not_found'));
		await expect(service.payslip('2026-11', 'emp_new')).rejects.toMatchObject(refusal('payslip_not_found'));
	});
});

describe('the statutory returns (S7)', () => {
	it('lists each posted month’s returns with something to pay, and TDS by quarter, by due day', async () => {
		const filings = [{ kind: 'pf', period: '2026-10', filedOn: '2026-11-14', reference: 'TRRN-9' }];
		const returns = await build({ filings }).service.returns(new Date('2027-01-15T06:00:00.000Z'));
		expect(returns.map((r) => [r.kind, r.period, r.due, r.amountPaise, r.status])).toEqual([
			['tds', '2026-07', '2026-10-31', 1_000, 'ready'],
			['pf', '2026-10', '2026-11-15', 360_000, 'filed'],
			['pt', '2026-10', '2026-11-21', 15_000, 'ready'],
			// November: PF with the EPF charges, ESI, professional tax.
			['esi', '2026-11', '2026-12-15', 13_100 + 56_600 + 6_800, 'ready'],
			['pf', '2026-11', '2026-12-15', 568_800 + 50_000 + 23_400, 'ready'],
			['pt', '2026-11', '2026-12-21', 28_000, 'ready'],
			['lwf', '2026-12', '2027-01-15', 2_100, 'ready'],
			['tds', '2026-10', '2027-01-31', 7_000, 'ready'],
		]);
		expect(returns[1]).toMatchObject({ filedOn: '2026-11-14', reference: 'TRRN-9', periodTo: '2026-10' });
		expect(returns[0]).toMatchObject({ periodTo: '2026-09', filedOn: null, reference: '' });
		expect(returns.at(-1)).toMatchObject({ periodTo: '2026-12', filedOn: null, reference: '' });
	});

	it('shows each monthly return’s challans: paid on the day they reach its amount, late after its due day, none on TDS (F-19)', async () => {
		const all = 1_000_000_00;
		const payments = [
			// Two challans for October's PF, given out of order: paid in full by the second.
			{
				kind: 'pf',
				period: '2026-10',
				stateCode: null,
				paidOn: '2026-11-14',
				reference: 'TRRN-9',
				amountPaise: all,
			},
			{
				kind: 'pf',
				period: '2026-10',
				stateCode: null,
				paidOn: '2026-11-10',
				reference: 'TRRN-8',
				amountPaise: 100,
			},
			{
				kind: 'pt',
				period: '2026-10',
				stateCode: '19',
				paidOn: '2026-12-02',
				reference: 'GRN-77',
				amountPaise: all,
			},
			// Part paid: what it paid, and no day it was paid yet.
			{
				kind: 'pf',
				period: '2026-11',
				stateCode: null,
				paidOn: '2026-12-10',
				reference: 'TRRN-10',
				amountPaise: 100,
			},
		];
		const returns = await build({ payments }).service.returns(new Date('2027-01-15T06:00:00.000Z'));
		const pick = (kind: string, period: string) => returns.find((r) => r.kind === kind && r.period === period);
		expect(pick('pf', '2026-10')).toMatchObject({
			paidOn: '2026-11-14',
			paidPaise: all + 100,
			paymentReference: 'TRRN-9',
			paidLate: false,
		});
		expect(pick('pt', '2026-10')).toMatchObject({
			paidOn: '2026-12-02',
			paymentReference: 'GRN-77',
			paidLate: true,
		});
		expect(pick('pf', '2026-11')).toMatchObject({ paidOn: null, paidPaise: 100, paymentReference: 'TRRN-10' });
		expect(pick('esi', '2026-11')).toMatchObject({
			paidOn: null,
			paidPaise: 0,
			paymentReference: '',
			paidLate: false,
		});
		expect(pick('tds', '2026-07')).not.toHaveProperty('paidOn');
	});

	it('refuses the salary TDS rows without the TDS due-date rules, or when a quarter’s last month has no return day (owner lock)', async () => {
		const at = new Date('2027-01-15T06:00:00.000Z');
		const message = (e: unknown) => (e as { response: { message: string } }).response.message;
		// An older composition with no rule sets at all.
		expect(await build({ noRules: true }).service.returns(at).catch(message)).toBe('tds_due_dates_not_installed');
		// A return rule that ends inside the quarter: the quarter is known, its return day is not.
		const ending = TDS_DUE_DATES.entries.map((e) =>
			e.due?.returnType === 'TDS-RETURN' ? { ...e, to: '2026-11-30' } : e,
		);
		// October and November only: their quarter closes in December, when no return rule is in force.
		const autumn = RUNS.filter((r) => r.month >= '2026-10' && r.month <= '2026-11');
		expect(await build({ dueRules: ending, runs: autumn }).service.returns(at).catch(message)).toBe(
			'tds_due_dates_not_installed',
		);
	});

	it('lists no salary TDS return and reads no rules while no payroll is posted', async () => {
		expect(await build({ runs: [], noRules: true }).service.returns(new Date('2027-01-15T06:00:00.000Z'))).toEqual(
			[],
		);
	});

	it('waits on a quarter’s TDS until the quarter is over, by the month in India', async () => {
		const returns = await build().service.returns(new Date('2026-12-31T20:00:00.000Z'));
		// 1:30 am on 1 January in India: the October quarter is over.
		expect(returns.find((r) => r.kind === 'tds' && r.period === '2026-10')?.status).toBe('ready');
		const before = await build().service.returns(new Date('2026-12-31T06:00:00.000Z'));
		expect(before.find((r) => r.kind === 'tds' && r.period === '2026-10')?.status).toBe('later');
		// It carries the name its rules give it for the quarter, and none where they give none.
		expect(before.filter((r) => r.form).map((r) => [r.kind, r.period, r.form])).toEqual([
			['tds', '2026-07', '138'],
			['tds', '2026-10', '138'],
		]);
		const unnamed = await build({ forms: [] }).service.returns(new Date('2026-12-31T06:00:00.000Z'));
		expect(unnamed.find((r) => r.kind === 'tds')).not.toHaveProperty('form');
		expect((await build().service.returns()).length).toBeGreaterThan(0);
	});
});

describe('the portal files (S7)', () => {
	it('writes the quarter’s TDS statement from the posted months, in month order', async () => {
		const file = await build().service.file('tds', '2026-11');
		expect(file.fileName).toBe('Form-138-2026-10-to-2026-12.csv');
		// No name in the rules: the file says what it is.
		expect((await build({ forms: [] }).service.file('tds', '2026-11')).fileName).toBe(
			'Salary-TDS-2026-10-to-2026-12.csv',
		);
		expect(file.text.split('\n')).toEqual([
			'PAN,Employee,Month,Paid on,Salary paid,TDS deducted',
			',Priya,2026-11,2026-12-01,17400,50',
			',Gone,2026-11,2026-12-01,9000,20',
		]);
	});

	it('leaves the day paid empty for a month posted but not paid yet', async () => {
		const file = await build().service.file('tds', '2026-08');
		expect(file.text.split('\n')[1]).toBe('ABCDE1234F,Meera,2026-09,,32000,10');
	});

	it('leaves the numbers empty for someone gone from the register', async () => {
		const gone = row('emp_gone', 'Gone', {
			grossPaise: 900_000,
			pfWagesPaise: 900_000,
			pfEmployeePaise: 108_000,
			pfEmployerPaise: 108_000,
			ptPaise: 11_000,
		});
		const { service } = build({ runs: [run('2026-11', 'posted', [gone])] });
		expect((await service.file('pf', '2026-11')).text).toBe(
			'#~#GONE#~#9000#~#9000#~#0#~#9000#~#1080#~#0#~#1080#~#0#~#0',
		);
		expect((await service.file('pt', '2026-11')).text.split('\n')[1]).toBe('Gone,,9000,110');
	});

	it('writes the PF ECR with capped wages, no pension wages when there is no pension, and days not worked', async () => {
		const file = await build().service.file('pf', '2026-11');
		expect(file.fileName).toBe('ECR-2026-11.txt');
		expect(file.text.split('\n')).toEqual([
			'100200300400#~#MEERA#~#32000#~#15000#~#15000#~#15000#~#1800#~#1250#~#550#~#0#~#0',
			'100200300401#~#PRIYA#~#17400#~#8700#~#0#~#8700#~#1044#~#0#~#1044#~#1#~#0',
		]);
	});

	it('writes the ESIC upload, the last working day only for someone who left in the month', async () => {
		const file = await build().service.file('esi', '2026-11');
		expect(file.fileName).toBe('ESIC-2026-11.csv');
		expect(file.text.split('\n').slice(1)).toEqual(['3101234567,Priya,29,17400,2,20/11/2026', ',Gone,30,9000,0,']);
		const october = row('emp_rahul', 'Rahul', { esiEmployeePaise: 100, grossPaise: 1_600_000 });
		const left = await build({ runs: [run('2026-11', 'posted', [october])] }).service.file('esi', '2026-11');
		// He left in October: no last working day in November's file.
		expect(left.text.split('\n')[1]).toBe(',Rahul,30,16000,0,');
	});

	it('writes professional tax and the welfare fund as CSV', async () => {
		const pt = await build().service.file('pt', '2026-11');
		expect(pt).toEqual({
			fileName: 'PT-19-2026-11.csv',
			text: 'Employee,PAN,Gross salary,Professional tax\nMeera,ABCDE1234F,32000,150\nPriya,,17400,130',
		});
		const lwf = await build().service.file('lwf', '2026-12');
		expect(lwf).toEqual({
			fileName: 'LWF-19-2026-12.csv',
			text: 'Employee,Employee share,Employer share\nMeera,3,15\nPriya,3,0',
		});
		const none = await build().service.file('lwf', '2026-11');
		expect(none.text).toBe('Employee,Employee share,Employer share');
	});

	it('needs a posted run for a monthly file', async () => {
		const { service } = build();
		await expect(service.file('pf', '2027-01')).rejects.toMatchObject(refusal('payroll_not_posted'));
		await expect(service.file('pf', '2027-02')).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('marking a return filed (S7)', () => {
	const filing = { filedOn: '2026-12-14', reference: 'TRRN-12', stateCode: null };
	const after = new Date('2027-01-15T06:00:00.000Z');

	it('marks a ready return filed once, with who and when', async () => {
		const { service, filings } = build();
		expect(await service.markFiled('pf', '2026-11', filing, ca, after)).toMatchObject({
			kind: 'pf',
			period: '2026-11',
			status: 'filed',
			filedOn: '2026-12-14',
			reference: 'TRRN-12',
		});
		expect(filings.insert).toHaveBeenCalledWith(
			{
				kind: 'pf',
				period: '2026-11',
				stateCode: null,
				filedOn: '2026-12-14',
				reference: 'TRRN-12',
				filedBy: 'adm_ca',
				filedAt: after.toISOString(),
			},
			undefined,
		);
		const nobody = build();
		await nobody.service.markFiled('pt', '2026-11', filing, undefined, new Date('2026-12-16T06:00:00.000Z'));
		expect(nobody.filings.insert).toHaveBeenCalledWith(expect.objectContaining({ filedBy: null }), undefined);
	});

	it('refuses a return that isn’t there, one filed already, and one not due yet', async () => {
		const missing = build().service.markFiled('pf', '2026-05', filing, ca, after);
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('statutory_return_not_found'));
		const filed = build({ filings: [{ kind: 'pf', period: '2026-11', filedOn: '2026-12-14', reference: 'X' }] });
		await expect(filed.service.markFiled('pf', '2026-11', filing, ca, after)).rejects.toBeInstanceOf(
			ConflictException,
		);
		const early = build().service.markFiled('tds', '2026-10', filing, ca, new Date('2026-12-15T06:00:00.000Z'));
		await expect(early).rejects.toBeInstanceOf(BadRequestException);
		await expect(early).rejects.toMatchObject(refusal('statutory_not_due_yet'));
	});

	it('was filed on a day from the return’s last one to today, whoever sends another', async () => {
		// 15 January 2027. November's PF covers up to 30 November; the TDS quarter to 31 December.
		for (const [kind, period, filedOn, refused, first] of [
			['pf', '2026-11', '2027-01-16', 'date_after_today', '2026-11-30'],
			['pf', '2026-11', '2028-12-14', 'date_after_today', '2026-11-30'],
			['pf', '2026-11', '2026-11-29', 'date_before_event', '2026-11-30'],
			['tds', '2026-10', '2026-12-30', 'date_before_event', '2026-12-31'],
		] as const) {
			const { service, filings } = build();
			expect(await refusedDay(service.markFiled(kind, period, { ...filing, filedOn }, ca, after))).toEqual({
				code: refused,
				path: 'filedOn',
				field: 'payroll.statutoryFiledOn',
				sent: filedOn,
				first,
				last: '2027-01-15',
			});
			expect(filings.insert).not.toHaveBeenCalled();
		}
		const lastDay = await build().service.markFiled(
			'pf',
			'2026-11',
			{ ...filing, filedOn: '2026-11-30' },
			ca,
			after,
		);
		expect(lastDay.filedOn).toBe('2026-11-30');
	});

	it('says it was filed already when someone else just did, and passes on any other failure', async () => {
		const raced = build({ insertFails: new Error('statutory_already_filed') }).service.markFiled(
			'pf',
			'2026-11',
			filing,
			ca,
			after,
		);
		await expect(raced).rejects.toBeInstanceOf(ConflictException);
		await expect(raced).rejects.toMatchObject(refusal('statutory_already_filed'));
		const diskFull = new Error('disk full');
		await expect(
			build({ insertFails: diskFull }).service.markFiled('pf', '2026-11', filing, ca, after),
		).rejects.toBe(diskFull);
		const odd = { code: 'not an error' };
		await expect(build({ insertFails: odd }).service.markFiled('pf', '2026-11', filing, ca, after)).rejects.toBe(
			odd,
		);
	});
});
