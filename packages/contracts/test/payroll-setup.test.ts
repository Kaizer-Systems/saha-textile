import { describe, expect, it } from 'vitest';

import {
	AdvanceGive,
	Attendance,
	AttendanceLeaveDifference,
	EmployeeWrite,
	OverpaymentRecord,
	OverpaymentSettle,
	PayrollOverpayment,
	FinancialYearQuery,
	LateContribution,
	AdvanceSchedule,
	BonusPay,
	BonusRules,
	BonusYear,
	BonusYearRow,
	IncomeTaxRules,
	IncomeTaxView,
	IncomeTaxWorking,
	PayrollAdvance,
	PayrollRow,
	PayrollRulesVersion,
	PayrollRulesWrite,
	PayrollRun,
	Payslip,
	PtBasis,
	PtFrequency,
	SalaryHead,
	SalaryTemplate,
	SalaryTemplateEdit,
	SalaryTemplateWrite,
	SchemeLine,
	StatePayrollRules,
	StatutoryFile,
	StatutoryDue,
	StatutoryDues,
	StatutoryDuesQuery,
	StatutoryFiling,
	StatutoryKind,
	StatutoryPaymentWrite,
	StatutoryReturn,
	StatutoryStateQuery,
	StructureComponentWrite,
	StructurePreview,
	StructurePreviewInput,
} from '../src/payroll';

/** Payroll set-up and after the run (accounts brief S1, S2, S4, S6, S7, S9): what the screens send and get. */

const accepted = (input: unknown) => expect(input).toBe(true);
const refused = (input: unknown) => expect(input).toBe(false);
const message = (result: { error?: { issues: { message: string }[] } }) => result.error?.issues[0]?.message;

const row = {
	employeeId: 'emp_1',
	name: 'Priya Sen',
	locationId: 'loc_kolkata',
	paidDays: 29,
	grossPaise: 1_740_000,
	pfWagesPaise: 870_000,
	pfEmployeePaise: 104_400,
	pfEmployerPaise: 104_400,
	epsPaise: 72_500,
	esiEmployeePaise: 13_100,
	esiEmployerPaise: 56_600,
	ptPaise: 13_000,
	tdsPaise: 0,
	advancePaise: 100_000,
	netPaise: 1_509_500,
};
const run = {
	id: 'pr_2611',
	month: '2026-11',
	status: 'posted',
	rows: [row],
	rulesFrom: '2026-04-01',
	createdAt: '2026-12-01T05:00:00.000Z',
	updatedAt: '2026-12-01T05:00:00.000Z',
	version: 2,
};

describe('a run’s rows and the run, before and after the welfare fund, gratuity and heads', () => {
	it('still reads an old run without them', () => {
		const parsed = PayrollRun.parse(run);
		expect(parsed.rows[0]).not.toHaveProperty('headsPaise');
		expect(parsed).not.toHaveProperty('schemesFrom');
		expect(parsed).not.toHaveProperty('paidOn');
	});

	it('keeps the welfare fund, gratuity and each head paid, and the run’s scheme version, PF charges and payday', () => {
		const full = {
			...row,
			lwfEmployeePaise: 300,
			lwfEmployerPaise: 1_500,
			gratuityPaise: 76_900,
			headsPaise: { basic: 696_000, da: 87_000, hra: 348_000, conveyance: 154_667, special: 454_333, other: 0 },
		};
		expect(PayrollRow.parse(full)).toEqual(full);
		refused(PayrollRow.safeParse({ ...full, headsPaise: { basic: 0.5 } }).success);
		refused(PayrollRow.safeParse({ ...full, gratuityPaise: 0.5 }).success);
		const paid = {
			...run,
			rows: [full],
			schemesFrom: '2026-04-01',
			pfAdminPaise: 50_000,
			edliPaise: 11_900,
			paidOn: '2026-12-01',
		};
		expect(PayrollRun.parse(paid)).toMatchObject({
			schemesFrom: '2026-04-01',
			pfAdminPaise: 50_000,
			edliPaise: 11_900,
			paidOn: '2026-12-01',
		});
		expect(PayrollRun.parse({ ...run, paidOn: null }).paidOn).toBeNull();
		refused(PayrollRun.safeParse({ ...run, schemesFrom: '2026-04' }).success);
		refused(PayrollRun.safeParse({ ...run, edliPaise: 1.5 }).success);
	});
});

/** The rules in force from April 2026, as S1 shows them. */
const rules = {
	from: '2026-04-01',
	pfRatePct: 12,
	pfWageCapPaise: 1_500_000,
	epsRatePct: 8.33,
	epsCapPaise: 125_000,
	esiEmployeePct: 0.75,
	esiEmployerPct: 3.25,
	esiGrossLimitPaise: 2_100_000,
	ptSlabs: [
		{ upToPaise: 1_000_000, taxPaise: 0 },
		{ upToPaise: 1_500_000, taxPaise: 11_000 },
		{ upToPaise: 2_500_000, taxPaise: 13_000 },
		{ upToPaise: 4_000_000, taxPaise: 15_000 },
		{ upToPaise: null, taxPaise: 20_000 },
	],
	maxDeductionPct: 50,
	pfAdminPct: 0.5,
	pfAdminMinPaise: 50_000,
	edliPct: 0.5,
	pfHeadcount: 20,
	esiHeadcount: 10,
	bonusHeadcount: 20,
	bonusWarnAt: 18,
	gratuityHeadcount: 10,
	gratuityDaysPerYear: 15,
	gratuityMonthDays: 26,
	lwfEmployeePaise: 300,
	lwfEmployerPaise: 1_500,
	lwfMonths: [6, 12],
	pfDueDay: 15,
	esiDueDay: 15,
	ptDueDay: 21,
	lwfDueDay: 15,
};

describe('a version of the payroll rules', () => {
	it('takes every rule, with no note unless written', () => {
		expect(PayrollRulesWrite.parse(rules)).toEqual({ ...rules, note: '', states: [] });
		expect(PayrollRulesWrite.parse({ ...rules, note: ' Notification 12/2026 ' }).note).toBe('Notification 12/2026');
		refused(PayrollRulesWrite.safeParse({ ...rules, note: 'x'.repeat(301) }).success);
	});

	it('needs professional tax to end with a slab open above, of 1 to 20 slabs', () => {
		const closed = rules.ptSlabs.slice(0, 4);
		expect(message(PayrollRulesWrite.safeParse({ ...rules, ptSlabs: closed }))).toBe('pt_last_slab_open');
		accepted(PayrollRulesWrite.safeParse({ ...rules, ptSlabs: [{ upToPaise: null, taxPaise: 0 }] }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, ptSlabs: [] }).success);
		const twenty = [
			...Array.from({ length: 19 }, (_, at) => ({ upToPaise: (at + 1) * 100_000, taxPaise: 0 })),
			{ upToPaise: null, taxPaise: 20_000 },
		];
		accepted(PayrollRulesWrite.safeParse({ ...rules, ptSlabs: twenty }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, ptSlabs: [{ upToPaise: 1, taxPaise: 0 }, ...twenty] }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, ptSlabs: [{ upToPaise: null, taxPaise: -1 }] }).success);
	});

	it('keeps every percent from 0 to 100', () => {
		for (const key of [
			'pfRatePct',
			'epsRatePct',
			'esiEmployeePct',
			'esiEmployerPct',
			'maxDeductionPct',
			'pfAdminPct',
			'edliPct',
		]) {
			accepted(PayrollRulesWrite.safeParse({ ...rules, [key]: 0 }).success);
			accepted(PayrollRulesWrite.safeParse({ ...rules, [key]: 100 }).success);
			refused(PayrollRulesWrite.safeParse({ ...rules, [key]: 100.01 }).success);
			refused(PayrollRulesWrite.safeParse({ ...rules, [key]: -0.01 }).success);
		}
	});

	it('keeps amounts in whole paise, headcounts above nothing, and each due day from the 1st to the 31st', () => {
		for (const key of [
			'pfWageCapPaise',
			'epsCapPaise',
			'esiGrossLimitPaise',
			'pfAdminMinPaise',
			'lwfEmployeePaise',
			'lwfEmployerPaise',
		]) {
			refused(PayrollRulesWrite.safeParse({ ...rules, [key]: -1 }).success);
			refused(PayrollRulesWrite.safeParse({ ...rules, [key]: 0.5 }).success);
		}
		for (const key of ['pfHeadcount', 'esiHeadcount', 'bonusHeadcount', 'bonusWarnAt', 'gratuityHeadcount'])
			refused(PayrollRulesWrite.safeParse({ ...rules, [key]: 0 }).success);
		for (const key of ['pfDueDay', 'esiDueDay', 'ptDueDay', 'lwfDueDay']) {
			accepted(PayrollRulesWrite.safeParse({ ...rules, [key]: 1 }).success);
			accepted(PayrollRulesWrite.safeParse({ ...rules, [key]: 31 }).success);
			refused(PayrollRulesWrite.safeParse({ ...rules, [key]: 0 }).success);
			refused(PayrollRulesWrite.safeParse({ ...rules, [key]: 32 }).success);
		}
	});

	it('counts a gratuity month as 20 to 31 days, up to 60 days a year, and welfare-fund months 1 to 12', () => {
		accepted(PayrollRulesWrite.safeParse({ ...rules, gratuityMonthDays: 20 }).success);
		accepted(PayrollRulesWrite.safeParse({ ...rules, gratuityMonthDays: 31 }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, gratuityMonthDays: 19 }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, gratuityMonthDays: 32 }).success);
		accepted(PayrollRulesWrite.safeParse({ ...rules, gratuityDaysPerYear: 60 }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, gratuityDaysPerYear: 61 }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, gratuityDaysPerYear: 0 }).success);
		accepted(PayrollRulesWrite.safeParse({ ...rules, lwfMonths: [] }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, lwfMonths: [13] }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, lwfMonths: Array.from({ length: 13 }, () => 6) }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, from: '2026-04' }).success);
	});

	it('keeps a version added by a person, or the built-in one', () => {
		const version = { ...rules, id: 'prv_1', createdAt: '2026-04-01T00:00:00.000Z' };
		expect(PayrollRulesVersion.parse(version)).toEqual({
			...version,
			note: '',
			states: [],
			builtIn: false,
			createdBy: null,
		});
		expect(PayrollRulesVersion.parse({ ...version, builtIn: true, createdBy: 'adm_1' })).toMatchObject({
			builtIn: true,
			createdBy: 'adm_1',
		});
		refused(PayrollRulesVersion.safeParse({ ...version, id: '' }).success);
	});
});

const s4 = [
	{ head: 'basic', how: 'percent', value: 40 },
	{ head: 'da', how: 'percent', value: 5 },
	{ head: 'hra', how: 'percent', value: 20 },
	{ head: 'conveyance', how: 'fixed', value: 1_600 },
	{ head: 'special', how: 'rest' },
];

describe('salary structure templates', () => {
	it('names six heads, and takes a component as a percent, a fixed amount or the rest', () => {
		expect(SalaryHead.options).toEqual(['basic', 'da', 'hra', 'conveyance', 'special', 'other']);
		expect(StructureComponentWrite.parse({ head: 'special', how: 'rest' })).toEqual({
			head: 'special',
			how: 'rest',
			value: 0,
		});
		refused(StructureComponentWrite.safeParse({ head: 'bonus', how: 'percent', value: 10 }).success);
		refused(StructureComponentWrite.safeParse({ head: 'basic', how: 'share', value: 10 }).success);
		refused(StructureComponentWrite.safeParse({ head: 'basic', how: 'fixed', value: -1 }).success);
		refused(StructureComponentWrite.safeParse({ head: 'basic', how: 'fixed', value: 100_000_001 }).success);
	});

	it('takes the S4 template with an example pay of ₹20,000 unless given', () => {
		const template = SalaryTemplateWrite.parse({ name: ' Shop staff ', components: s4 });
		expect(template).toMatchObject({ name: 'Shop staff', examplePayINR: 20_000 });
		expect(template.components[4]).toEqual({ head: 'special', how: 'rest', value: 0 });
		expect(
			SalaryTemplateWrite.parse({ name: 'Shop staff', components: s4, examplePayINR: 35_000 }).examplePayINR,
		).toBe(35_000);
	});

	it('refuses a head twice, two “rest” lines, and percents over 100 in all', () => {
		expect(
			message(
				SalaryTemplateWrite.safeParse({
					name: 'Twice',
					components: [...s4.slice(0, 2), { head: 'basic', how: 'fixed', value: 1 }],
				}),
			),
		).toBe('structure_head_twice');
		expect(
			message(
				SalaryTemplateWrite.safeParse({
					name: 'Two rests',
					components: [
						{ head: 'basic', how: 'percent', value: 50 },
						{ head: 'special', how: 'rest' },
						{ head: 'other', how: 'rest' },
					],
				}),
			),
		).toBe('structure_rest_twice');
		expect(
			message(
				SalaryTemplateWrite.safeParse({
					name: 'Too much',
					components: [
						{ head: 'basic', how: 'percent', value: 60 },
						{ head: 'hra', how: 'percent', value: 40.5 },
					],
				}),
			),
		).toBe('structure_over_100');
		accepted(
			SalaryTemplateWrite.safeParse({
				name: 'All of it',
				components: [
					{ head: 'basic', how: 'percent', value: 60 },
					{ head: 'hra', how: 'percent', value: 40 },
				],
			}).success,
		);
	});

	it('takes 1 to 6 components and a name of 2 to 80 letters', () => {
		refused(SalaryTemplateWrite.safeParse({ name: 'Empty', components: [] }).success);
		const six = ['basic', 'da', 'hra', 'conveyance', 'special', 'other'].map((head) => ({
			head,
			how: 'fixed',
			value: 1,
		}));
		accepted(SalaryTemplateWrite.safeParse({ name: 'Six', components: six }).success);
		refused(
			SalaryTemplateWrite.safeParse({
				name: 'Seven',
				components: [...six, { head: 'basic', how: 'fixed', value: 1 }],
			}).success,
		);
		refused(SalaryTemplateWrite.safeParse({ name: ' T ', components: s4 }).success);
		refused(SalaryTemplateWrite.safeParse({ name: 'x'.repeat(81), components: s4 }).success);
	});

	it('keeps a saved template at its version, and edits one at its version', () => {
		const saved = {
			...SalaryTemplateWrite.parse({ name: 'Shop staff', components: s4 }),
			id: 'st_1',
			createdAt: '2026-11-24T10:00:00.000Z',
			updatedAt: '2026-11-24T10:00:00.000Z',
			version: 0,
		};
		expect(SalaryTemplate.parse(saved)).toEqual(saved);
		expect(SalaryTemplateEdit.parse({ name: 'Shop staff', components: s4, version: 1 }).version).toBe(1);
		refused(SalaryTemplateEdit.safeParse({ name: 'Shop staff', components: s4 }).success);
	});

	it('previews a template on a pay: each head with how it counts as wages, the basic share and the shortfall', () => {
		expect(StructurePreviewInput.parse({ components: s4, payINR: 20_000 }).payINR).toBe(20_000);
		refused(StructurePreviewInput.safeParse({ components: [], payINR: 20_000 }).success);
		refused(StructurePreviewInput.safeParse({ components: s4, payINR: -1 }).success);
		const preview = {
			structure: { basic: 8_000, da: 1_000, hra: 4_000, conveyance: 1_600, special: 5_400, other: 0 },
			lines: [
				{ head: 'basic', inr: 8_000, treatment: 'yes' },
				{ head: 'hra', inr: 4_000, treatment: 'excluded' },
				{ head: 'special', inr: 5_400, treatment: 'over_half' },
			],
			totalINR: 20_000,
			basicSharePct: 45,
			shortfallINR: 1_000,
		};
		expect(StructurePreview.parse(preview)).toEqual(preview);
		refused(
			StructurePreview.safeParse({ ...preview, lines: [{ head: 'basic', inr: 1, treatment: 'maybe' }] }).success,
		);
		refused(StructurePreview.safeParse({ ...preview, structure: { basic: 8_000 } }).success);
	});

	it('previews from a yearly CTC when asked, with the employer’s share, the month’s CTC and whether it fits (brief 26 SR1)', () => {
		expect(StructurePreviewInput.parse({ components: s4, payINR: 20_000 }).ctc).toBe(false);
		expect(StructurePreviewInput.parse({ components: s4, payINR: 3_60_000, ctc: true }).ctc).toBe(true);
		refused(StructurePreviewInput.safeParse({ components: s4, payINR: 3_60_000, ctc: 'yes' }).success);
		const fromGross = {
			structure: { basic: 8_000, da: 1_000, hra: 4_000, conveyance: 1_600, special: 5_400, other: 0 },
			lines: [{ head: 'basic', inr: 8_000, treatment: 'yes' }],
			totalINR: 20_000,
			basicSharePct: 45,
			shortfallINR: 0,
		};
		for (const key of ['employerINR', 'ctcMonthINR', 'fits'])
			expect(StructurePreview.parse(fromGross)).not.toHaveProperty(key);
		const fromCtc = { ...fromGross, employerINR: 1_800, ctcMonthINR: 30_000, fits: true };
		expect(StructurePreview.parse(fromCtc)).toEqual(fromCtc);
		expect(StructurePreview.parse({ ...fromCtc, fits: false }).fits).toBe(false);
		refused(StructurePreview.safeParse({ ...fromCtc, fits: 'no' }).success);
	});
});

describe('schemes and payslips', () => {
	it('shows a scheme’s start, headcount, who is eligible and where it stands', () => {
		const line = { scheme: 'esi', startsAt: 10, headcount: 14, eligible: 6, status: 'applies' };
		expect(SchemeLine.parse(line)).toEqual(line);
		accepted(SchemeLine.safeParse({ ...line, scheme: 'pt', startsAt: null, eligible: null }).success);
		refused(SchemeLine.safeParse({ ...line, scheme: 'insurance' }).success);
		refused(SchemeLine.safeParse({ ...line, status: 'maybe' }).success);
	});

	it('gives a payslip with its earnings and deductions, the PF wages and the advance’s recovery where they apply', () => {
		const payslip = {
			month: '2026-11',
			company: 'K.R. Marketing',
			employeeId: 'emp_1',
			name: 'Priya Sen',
			code: 'E-0007',
			location: 'Kolkata',
			uan: '101234567890',
			daysInMonth: 30,
			paidDays: 29,
			earnings: [{ head: 'basic', paise: 696_000 }],
			grossPaise: 1_740_000,
			deductions: [
				{ key: 'pf', paise: 104_400, wagesPaise: 870_000 },
				{ key: 'advance', paise: 100_000, recovery: { n: 2, of: 5 } },
				{ key: 'pt', paise: 13_000 },
			],
			totalDeductionsPaise: 230_500,
			netPaise: 1_509_500,
			netWords: 'Fifteen thousand ninety-five rupees only',
			paidTo: { bank: 'HDFC Bank', last4: '4821' },
			paidOn: '2026-12-01',
			rulesFrom: '2026-04-01',
			schemesFrom: '2026-04-01',
			status: 'paid',
		};
		const parsed = Payslip.parse(payslip);
		expect(parsed.deductions).toEqual([
			{ key: 'pf', paise: 104_400, wagesPaise: 870_000, recovery: null },
			{ key: 'advance', paise: 100_000, wagesPaise: null, recovery: { n: 2, of: 5 } },
			{ key: 'pt', paise: 13_000, wagesPaise: null, recovery: null },
		]);
		accepted(
			Payslip.safeParse({ ...payslip, paidTo: null, paidOn: null, schemesFrom: null, status: 'draft' }).success,
		);
		refused(Payslip.safeParse({ ...payslip, deductions: [{ key: 'bonus', paise: 1 }] }).success);
		refused(Payslip.safeParse({ ...payslip, earnings: [{ head: 'tips', paise: 1 }] }).success);
		refused(Payslip.safeParse({ ...payslip, daysInMonth: 30.5 }).success);
		// PS4: numbered when the run is paid, none before; a reprint carries the same number.
		expect(parsed.payslipNo).toBeNull();
		expect(Payslip.parse({ ...payslip, payslipNo: 'PS/26-27/000124' }).payslipNo).toBe('PS/26-27/000124');
		expect(Payslip.parse({ ...payslip, payslipNo: null }).payslipNo).toBeNull();
		refused(Payslip.safeParse({ ...payslip, payslipNo: 124 }).success);
	});
});

describe('statutory returns and files', () => {
	it('lists each return for its period, when it is due, how much and whether it is filed', () => {
		expect(StatutoryKind.options).toEqual(['pf', 'esi', 'pt', 'lwf', 'tds']);
		const tds = {
			kind: 'tds',
			period: '2026-10',
			periodTo: '2026-12',
			due: '2027-01-31',
			amountPaise: 1_200_000,
			status: 'later',
			filedOn: null,
			reference: '',
		};
		expect(StatutoryReturn.parse(tds)).toEqual({ ...tds, stateCode: null });
		accepted(
			StatutoryReturn.safeParse({ ...tds, status: 'filed', filedOn: '2027-01-20', reference: 'TOKEN123' })
				.success,
		);
		refused(StatutoryReturn.safeParse({ ...tds, status: 'late' }).success);
		refused(StatutoryReturn.safeParse({ ...tds, kind: 'gst' }).success);
	});

	it('records a filing with its day and a reference of 1 to 60 letters, trimmed', () => {
		expect(StatutoryFiling.parse({ filedOn: '2026-12-14', reference: ' TRRN 1234567890 ' })).toEqual({
			filedOn: '2026-12-14',
			reference: 'TRRN 1234567890',
			stateCode: null,
		});
		refused(StatutoryFiling.safeParse({ filedOn: '2026-12-14', reference: '   ' }).success);
		refused(StatutoryFiling.safeParse({ filedOn: '2026-12-14', reference: 'x'.repeat(61) }).success);
		refused(StatutoryFiling.safeParse({ filedOn: '14-12-2026', reference: 'TRRN' }).success);
	});

	it('pays a return from a bank with its challan, interest and damages none unless given (F-19)', () => {
		const paid = { paidOn: '2027-01-10', reference: ' TRRN 1112 ', amountINR: 6_422, paidFromLedgerId: 'led_hdfc' };
		expect(StatutoryPaymentWrite.parse(paid)).toEqual({
			paidOn: '2027-01-10',
			reference: 'TRRN 1112',
			amountINR: 6_422,
			paidFromLedgerId: 'led_hdfc',
			interestINR: 0,
			damagesINR: 0,
			stateCode: null,
		});
		// A challan of interest alone is taken; one paying nothing at all is not.
		expect(StatutoryPaymentWrite.parse({ ...paid, amountINR: 0, interestINR: 30 }).interestINR).toBe(30);
		refused(StatutoryPaymentWrite.safeParse({ ...paid, amountINR: 0 }).success);
		refused(StatutoryPaymentWrite.safeParse({ ...paid, reference: ' ' }).success);
		refused(StatutoryPaymentWrite.safeParse({ ...paid, interestINR: -1 }).success);
		refused(StatutoryPaymentWrite.safeParse({ ...paid, stateCode: 'WB' }).success);
		const row = {
			kind: 'pf',
			period: '2026-11',
			periodTo: '2026-11',
			due: '2026-12-15',
			amountPaise: 1,
			status: 'filed',
			filedOn: '2027-01-10',
			reference: 'TRRN',
		};
		expect(StatutoryReturn.parse({ ...row, paidOn: '2027-01-10', paidLate: true })).toMatchObject({
			paidOn: '2027-01-10',
			paidLate: true,
		});
	});

	it('lists the employees’ contributions paid late, and the statutory dues with a missing TAN (F-19, V-20, V-06)', () => {
		const late = {
			kind: 'pf',
			period: '2026-11',
			due: '2026-12-15',
			employeesSharePaise: 1,
			paidOn: null,
			daysLate: 3,
		};
		expect(LateContribution.parse(late)).toEqual(late);
		refused(LateContribution.safeParse({ ...late, kind: 'pt' }).success);
		expect(FinancialYearQuery.parse({ year: '2026-27' })).toEqual({ year: '2026-27' });
		refused(FinancialYearQuery.safeParse({ year: '2026' }).success);
		const due = {
			area: 'tds',
			kind: 'tds_payment',
			period: '2026-12',
			of: '194-I',
			due: '2027-01-07',
			owedPaise: 1,
			status: 'overdue',
		};
		expect(
			StatutoryDues.parse({
				rows: [due],
				tanMissing: { since: '2026-12', applyBy: '2027-01-31' },
				gstSkipped: [],
			}).rows,
		).toEqual([due]);
		refused(StatutoryDue.safeParse({ ...due, status: 'late' }).success);
		expect([StatutoryDuesQuery.parse({}).within, StatutoryDuesQuery.parse({ within: '30' }).within]).toEqual([
			7, 30,
		]);
		refused(StatutoryDuesQuery.safeParse({ within: 91 }).success);
	});

	it('gives a portal file as its name and text', () => {
		const file = { fileName: 'ECR-2026-11.txt', text: '101234567890#~#PRIYA SEN' };
		expect(StatutoryFile.parse(file)).toEqual(file);
		refused(StatutoryFile.safeParse({ fileName: 'x' }).success);
	});
});

describe('advances', () => {
	const give = { amountINR: 5_000, givenOn: '2026-09-05', ledgerId: 'led_cash', perMonthINR: 1_000, version: 3 };

	it('gives an advance above nothing from a ledger, recovered a set amount a month, with no note unless written', () => {
		expect(AdvanceGive.parse(give)).toEqual({ ...give, note: '' });
		expect(AdvanceGive.parse({ ...give, note: ' Festival ' }).note).toBe('Festival');
		accepted(AdvanceGive.safeParse({ ...give, perMonthINR: 0 }).success);
		refused(AdvanceGive.safeParse({ ...give, amountINR: 0 }).success);
		refused(AdvanceGive.safeParse({ ...give, amountINR: 10_000_001 }).success);
		refused(AdvanceGive.safeParse({ ...give, perMonthINR: -1 }).success);
		refused(AdvanceGive.safeParse({ ...give, note: 'x'.repeat(201) }).success);
		refused(AdvanceGive.safeParse({ ...give, ledgerId: '' }).success);
	});

	it('keeps an advance given, and the schedule of what was and will be recovered', () => {
		const advance = {
			id: 'adv_1',
			employeeId: 'emp_1',
			givenOn: '2026-09-05',
			amountPaise: 500_000,
			ledgerId: 'led_cash',
			voucherId: 'vch_adv_1',
			note: '',
			createdBy: 'adm_1',
			createdAt: '2026-09-05T05:00:00.000Z',
		};
		expect(PayrollAdvance.parse(advance)).toEqual(advance);
		refused(PayrollAdvance.safeParse({ ...advance, amountPaise: 0 }).success);
		const schedule = {
			employeeId: 'emp_1',
			name: 'Priya Sen',
			perMonthPaise: 100_000,
			leftPaise: 300_000,
			inCashPaise: 0,
			given: [advance],
			undone: [],
			rows: [
				{ month: '2026-09', givenPaise: 500_000, recoveredPaise: 0, leftPaise: 500_000, how: 'none' },
				{ month: '2026-10', givenPaise: 0, recoveredPaise: 100_000, leftPaise: 400_000, how: 'payroll' },
				{ month: '2026-12', givenPaise: 0, recoveredPaise: 100_000, leftPaise: 200_000, how: 'planned' },
			],
		};
		expect(AdvanceSchedule.parse(schedule)).toEqual(schedule);
		refused(AdvanceSchedule.safeParse({ ...schedule, rows: [{ ...schedule.rows[0], how: 'cash' }] }).success);
	});
});

describe('professional tax and the welfare fund per State (brief 25 ST1, ST2)', () => {
	/** A monthly State with the fund twice a year; the figures are the admin's, never the code's. */
	const monthly = {
		stateCode: '19',
		ptSlabs: [
			{ upToPaise: 1_000_000, taxPaise: 0 },
			{ upToPaise: null, taxPaise: 20_000 },
		],
	};

	it('deducts monthly by default, due on the 21st, the fund nothing until set and due on the 15th', () => {
		expect(PtFrequency.options).toEqual(['monthly', 'half_yearly', 'yearly', 'none']);
		expect(StatePayrollRules.parse(monthly)).toEqual({
			...monthly,
			ptFrequency: 'monthly',
			ptMonths: [],
			ptDueDay: 21,
			lwfEmployeePaise: 0,
			lwfEmployerPaise: 0,
			lwfMonths: [],
			lwfDueDay: 15,
		});
	});

	it('needs the slabs to end open above unless the State has no tax', () => {
		expect(message(StatePayrollRules.safeParse({ stateCode: '27' }))).toBe('pt_last_slab_open');
		expect(message(StatePayrollRules.safeParse({ ...monthly, ptSlabs: monthly.ptSlabs.slice(0, 1) }))).toBe(
			'pt_last_slab_open',
		);
		expect(StatePayrollRules.parse({ stateCode: '07', ptFrequency: 'none' }).ptSlabs).toEqual([]);
		accepted(
			StatePayrollRules.safeParse({ ...monthly, ptFrequency: 'none', ptSlabs: [{ upToPaise: 1, taxPaise: 0 }] })
				.success,
		);
	});

	it('needs the months a half-yearly or yearly tax is taken in', () => {
		for (const ptFrequency of ['half_yearly', 'yearly'])
			expect(message(StatePayrollRules.safeParse({ ...monthly, ptFrequency }))).toBe('pt_months_needed');
		expect(StatePayrollRules.parse({ ...monthly, ptFrequency: 'half_yearly', ptMonths: [9, 3] }).ptMonths).toEqual([
			9, 3,
		]);
		accepted(StatePayrollRules.safeParse({ ...monthly, ptFrequency: 'yearly', ptMonths: [3] }).success);
	});

	it('refuses a State code not two digits, months outside 1 to 12, a due day past 31, and too many slabs', () => {
		refused(StatePayrollRules.safeParse({ ...monthly, stateCode: '9' }).success);
		refused(StatePayrollRules.safeParse({ ...monthly, stateCode: 'WB' }).success);
		refused(StatePayrollRules.safeParse({ ...monthly, ptMonths: [0] }).success);
		refused(StatePayrollRules.safeParse({ ...monthly, lwfMonths: [13] }).success);
		refused(StatePayrollRules.safeParse({ ...monthly, lwfMonths: Array.from({ length: 13 }, () => 6) }).success);
		refused(StatePayrollRules.safeParse({ ...monthly, ptDueDay: 32 }).success);
		refused(StatePayrollRules.safeParse({ ...monthly, lwfDueDay: 0 }).success);
		refused(StatePayrollRules.safeParse({ ...monthly, lwfEmployerPaise: -1 }).success);
		const open = { upToPaise: null, taxPaise: 0 };
		accepted(StatePayrollRules.safeParse({ ...monthly, ptSlabs: Array.from({ length: 20 }, () => open) }).success);
		refused(StatePayrollRules.safeParse({ ...monthly, ptSlabs: Array.from({ length: 21 }, () => open) }).success);
	});

	it('keeps a version’s States, each once, up to 40', () => {
		const tamilNadu = { ...monthly, stateCode: '33', ptFrequency: 'half_yearly', ptMonths: [9, 3] };
		expect(
			PayrollRulesWrite.parse({ ...rules, states: [monthly, tamilNadu] }).states.map((st) => st.stateCode),
		).toEqual(['19', '33']);
		expect(message(PayrollRulesWrite.safeParse({ ...rules, states: [monthly, monthly] }))).toBe('state_twice');
		const many = (n: number) =>
			Array.from({ length: n }, (_, at) => ({ stateCode: String(at + 1).padStart(2, '0'), ptFrequency: 'none' }));
		accepted(PayrollRulesWrite.safeParse({ ...rules, states: many(40) }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, states: many(41) }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, states: [{ stateCode: '27' }] }).success);
	});

	it('saves the State on each row of a run, and the States with no rules on the run', () => {
		expect(PayrollRow.parse({ ...row, stateCode: '19' }).stateCode).toBe('19');
		expect(PayrollRow.parse(row)).not.toHaveProperty('stateCode');
		refused(PayrollRow.safeParse({ ...row, stateCode: '9' }).success);
		expect(PayrollRun.parse({ ...run, statesMissing: ['27'] }).statesMissing).toEqual(['27']);
		expect(PayrollRun.parse(run)).not.toHaveProperty('statesMissing');
	});

	it('gives professional tax and the fund a return and a filing per State, and a file asked for by State', () => {
		const pt = {
			kind: 'pt',
			stateCode: '19',
			period: '2026-11',
			periodTo: '2026-11',
			due: '2026-12-21',
			amountPaise: 39_000,
			status: 'ready',
			filedOn: null,
			reference: '',
		};
		expect(StatutoryReturn.parse(pt)).toEqual(pt);
		expect(StatutoryFiling.parse({ filedOn: '2026-12-20', reference: 'GRN 1', stateCode: '19' }).stateCode).toBe(
			'19',
		);
		refused(StatutoryFiling.safeParse({ filedOn: '2026-12-20', reference: 'GRN 1', stateCode: 'WB' }).success);
		expect(StatutoryStateQuery.parse(undefined)).toBeNull();
		expect(StatutoryStateQuery.parse(null)).toBeNull();
		expect(StatutoryStateQuery.parse('33')).toBe('33');
		refused(StatutoryStateQuery.safeParse('3').success);
		refused(StatutoryStateQuery.safeParse('WB').success);
	});
});

describe('income tax in the rules, on the run and both ways (brief 25 TX1, TX2)', () => {
	const lakh = (n: number) => n * 1_00_000_00;
	const incomeTax = {
		newSlabs: [
			{ upToPaise: lakh(4), ratePct: 0 },
			{ upToPaise: lakh(8), ratePct: 5 },
			{ upToPaise: null, ratePct: 30 },
		],
		newStandardDeductionPaise: 75_000_00,
		newRebateUpToPaise: lakh(12),
		newSurcharge: [{ overPaise: lakh(50), ratePct: 10 }],
		oldSlabsBelow60: [{ upToPaise: null, ratePct: 30 }],
		oldSlabs60To79: [{ upToPaise: null, ratePct: 30 }],
		oldSlabs80Plus: [{ upToPaise: null, ratePct: 30 }],
		oldStandardDeductionPaise: 50_000_00,
		oldRebateUpToPaise: lakh(5),
		oldRebateMaxPaise: 12_500_00,
		oldSurcharge: [],
		cessPct: 4,
		limit80cPaise: 1_50_000_00,
		limit80dPaise: 25_000_00,
		limitHomeLoanPaise: 2_00_000_00,
		proofFromMonth: 1,
	};

	it('keeps a version’s income-tax rules when given, none on a version saved before', () => {
		expect(PayrollRulesWrite.parse(rules)).not.toHaveProperty('incomeTax');
		expect(PayrollRulesWrite.parse({ ...rules, incomeTax }).incomeTax).toEqual(incomeTax);
		expect(IncomeTaxRules.parse(incomeTax)).toEqual(incomeTax);
	});

	it('needs each set of slabs to end open above, 1 to 12 of them', () => {
		for (const key of ['newSlabs', 'oldSlabsBelow60', 'oldSlabs60To79', 'oldSlabs80Plus'])
			expect(
				message(IncomeTaxRules.safeParse({ ...incomeTax, [key]: [{ upToPaise: lakh(4), ratePct: 0 }] })),
			).toBe('tax_last_slab_open');
		refused(IncomeTaxRules.safeParse({ ...incomeTax, newSlabs: [] }).success);
		const open = { upToPaise: null, ratePct: 0 };
		accepted(IncomeTaxRules.safeParse({ ...incomeTax, newSlabs: Array.from({ length: 12 }, () => open) }).success);
		refused(IncomeTaxRules.safeParse({ ...incomeTax, newSlabs: Array.from({ length: 13 }, () => open) }).success);
		refused(IncomeTaxRules.safeParse({ ...incomeTax, newSlabs: [{ upToPaise: null, ratePct: 101 }] }).success);
	});

	it('keeps rates from 0 to 100, up to 8 surcharge tiers, amounts in whole paise and the proof month 1 to 12', () => {
		const tier = { overPaise: lakh(50), ratePct: 10 };
		accepted(
			IncomeTaxRules.safeParse({ ...incomeTax, oldSurcharge: Array.from({ length: 8 }, () => tier) }).success,
		);
		refused(
			IncomeTaxRules.safeParse({ ...incomeTax, oldSurcharge: Array.from({ length: 9 }, () => tier) }).success,
		);
		refused(IncomeTaxRules.safeParse({ ...incomeTax, newSurcharge: [{ overPaise: -1, ratePct: 10 }] }).success);
		refused(IncomeTaxRules.safeParse({ ...incomeTax, cessPct: 100.5 }).success);
		refused(IncomeTaxRules.safeParse({ ...incomeTax, limit80cPaise: 0.5 }).success);
		for (const proofFromMonth of [0, 13, 1.5])
			refused(IncomeTaxRules.safeParse({ ...incomeTax, proofFromMonth }).success);
		accepted(IncomeTaxRules.safeParse({ ...incomeTax, proofFromMonth: 12 }).success);
	});

	const tax = {
		regime: 'new',
		yearSalaryPaise: 13_20_000_00,
		deductionsPaise: 75_000_00,
		taxablePaise: 12_45_000_00,
		yearTaxPaise: 46_800_00,
		deductedBeforePaise: 23_400_00,
		monthsLeft: 4,
	};

	it('keeps on a run’s row the year’s working behind the month’s TDS, or none', () => {
		expect(PayrollRow.parse({ ...row, tax }).tax).toEqual(tax);
		expect(PayrollRow.parse(row)).not.toHaveProperty('tax');
		refused(PayrollRow.safeParse({ ...row, tax: { ...tax, regime: 'both' } }).success);
		refused(PayrollRow.safeParse({ ...row, tax: { ...tax, monthsLeft: 0.5 } }).success);
	});

	const working = (regime: 'new' | 'old', taxPaise: number) => ({
		regime,
		salaryPaise: 13_20_000_00,
		hraExemptPaise: regime === 'old' ? 2_11_200_00 : 0,
		standardDeductionPaise: regime === 'old' ? 50_000_00 : 75_000_00,
		deductionsPaise: regime === 'old' ? 3_75_000_00 : 0,
		professionalTaxPaise: 0,
		taxablePaise: regime === 'old' ? 6_83_800_00 : 12_45_000_00,
		slabTaxPaise: regime === 'old' ? 49_260_00 : 66_750_00,
		rebatePaise: regime === 'old' ? 0 : 21_750_00,
		surchargePaise: 0,
		cessPaise: regime === 'old' ? 1_970_00 : 1_800_00,
		taxPaise,
		monthlyPaise: Math.round(taxPaise / 12),
	});

	it('shows the year worked both ways, the regime the run deducts by and the age band', () => {
		const view = {
			year: '2026-27',
			regime: 'old',
			ageBand: 'below_60',
			declarationsCount: true,
			old: working('old', 51_230_00),
			new: working('new', 46_800_00),
			deductedPaise: 34_153_00,
			monthsLeft: 4,
		};
		expect(IncomeTaxView.parse(view)).toEqual(view);
		expect(IncomeTaxWorking.parse(view.old)).toEqual(view.old);
		for (const ageBand of ['60_to_79', '80_plus']) accepted(IncomeTaxView.safeParse({ ...view, ageBand }).success);
		refused(IncomeTaxView.safeParse({ ...view, ageBand: 'senior' }).success);
		refused(IncomeTaxView.safeParse({ ...view, declarationsCount: 'yes' }).success);
		refused(IncomeTaxView.safeParse({ ...view, new: { ...view.new, taxPaise: 0.5 } }).success);
		refused(IncomeTaxWorking.safeParse({ ...view.old, regime: 'both' }).success);
	});

	it('keeps section 126’s limits, rounding to ₹10 or the rupee, and the 50% rent cities, none on a version saved before (brief 26 TX4)', () => {
		const health126 = {
			selfPaise: 25_000_00,
			selfSeniorPaise: 50_000_00,
			parentsPaise: 25_000_00,
			parentsSeniorPaise: 50_000_00,
			checkupPaise: 5_000_00,
		};
		const cities = ['Mumbai', 'Delhi', 'Kolkata', 'Chennai', 'Bengaluru', 'Hyderabad', 'Pune', 'Ahmedabad'];
		const parsed = IncomeTaxRules.parse({
			...incomeTax,
			health126,
			rounding: 'ten',
			rentCities: cities.map((c) => ` ${c} `),
		});
		expect([parsed.health126, parsed.rounding, parsed.rentCities]).toEqual([health126, 'ten', cities]);
		for (const key of ['health126', 'rounding', 'rentCities'])
			expect(IncomeTaxRules.parse(incomeTax)).not.toHaveProperty(key);
		expect(IncomeTaxRules.parse({ ...incomeTax, rounding: 'rupee' }).rounding).toBe('rupee');
		refused(IncomeTaxRules.safeParse({ ...incomeTax, rounding: 'hundred' }).success);
		for (const key of Object.keys(health126)) {
			refused(IncomeTaxRules.safeParse({ ...incomeTax, health126: { ...health126, [key]: -1 } }).success);
			refused(IncomeTaxRules.safeParse({ ...incomeTax, health126: { ...health126, [key]: 0.5 } }).success);
		}
		refused(IncomeTaxRules.safeParse({ ...incomeTax, health126: { selfPaise: 25_000_00 } }).success);
		accepted(IncomeTaxRules.safeParse({ ...incomeTax, rentCities: [] }).success);
		accepted(IncomeTaxRules.safeParse({ ...incomeTax, rentCities: ['Go', 'x'.repeat(40)] }).success);
		refused(IncomeTaxRules.safeParse({ ...incomeTax, rentCities: [' X '] }).success);
		refused(IncomeTaxRules.safeParse({ ...incomeTax, rentCities: ['x'.repeat(41)] }).success);
		accepted(
			IncomeTaxRules.safeParse({ ...incomeTax, rentCities: Array.from({ length: 40 }, () => 'Pune') }).success,
		);
		refused(
			IncomeTaxRules.safeParse({ ...incomeTax, rentCities: Array.from({ length: 41 }, () => 'Pune') }).success,
		);
	});
});

describe('statutory bonus in the rules, on the run and for the year (brief 25 BN1)', () => {
	const bonus = {
		ratePct: 8.33,
		wageCeilingPaise: 7_000_00,
		eligibleUpToPaise: 21_000_00,
		minimumPaise: 100_00,
		provision: 'monthly',
	};

	it('keeps a version’s bonus figures when given, none on a version saved before', () => {
		expect(PayrollRulesWrite.parse(rules)).not.toHaveProperty('bonus');
		expect(PayrollRulesWrite.parse({ ...rules, bonus }).bonus).toEqual(bonus);
		expect(BonusRules.parse({ ...bonus, provision: 'year_end' }).provision).toBe('year_end');
	});

	it('keeps the rate between the Act’s 8.33% and 20%, amounts in whole paise, provided monthly or at the year’s end', () => {
		accepted(BonusRules.safeParse({ ...bonus, ratePct: 20 }).success);
		refused(BonusRules.safeParse({ ...bonus, ratePct: 8.32 }).success);
		refused(BonusRules.safeParse({ ...bonus, ratePct: 20.01 }).success);
		for (const key of ['wageCeilingPaise', 'eligibleUpToPaise', 'minimumPaise']) {
			accepted(BonusRules.safeParse({ ...bonus, [key]: 0 }).success);
			refused(BonusRules.safeParse({ ...bonus, [key]: -1 }).success);
			refused(BonusRules.safeParse({ ...bonus, [key]: 0.5 }).success);
		}
		refused(BonusRules.safeParse({ ...bonus, provision: 'quarterly' }).success);
		refused(BonusRules.safeParse({ ...bonus, provision: undefined }).success);
	});

	it('keeps a month’s bonus wages and the bonus provided on a run’s row, or neither', () => {
		const provided = PayrollRow.parse({ ...row, bonusWagesPaise: 7_000_00, bonusPaise: 583_10 });
		expect([provided.bonusWagesPaise, provided.bonusPaise]).toEqual([7_000_00, 583_10]);
		expect(PayrollRow.parse(row)).not.toHaveProperty('bonusPaise');
		refused(PayrollRow.safeParse({ ...row, bonusPaise: 0.5 }).success);
	});

	const priya = {
		employeeId: 'emp_1',
		name: 'Priya Sen',
		wagesPaise: 84_000_00,
		providedPaise: 6_997_20,
		duePaise: 6_997_20,
		paidPaise: 0,
		restPaise: 6_997_20,
		daysWorked: 365,
	};

	it('shows the year’s bonus person by person, what was provided against what is due, and the payment once made', () => {
		const year = {
			year: '2026-27',
			ratePct: 8.33,
			rows: [
				priya,
				{
					...priya,
					employeeId: 'emp_2',
					name: 'Arun',
					wagesPaise: 1_000_00,
					providedPaise: 83_30,
					duePaise: 100_00,
					restPaise: 100_00,
					daysWorked: 30,
				},
			],
			providedPaise: 7_080_50,
			duePaise: 7_097_20,
			paidPaise: 0,
			restPaise: 7_097_20,
			lastMonthOpen: '2027-03',
			toPay: true,
			payments: [],
		};
		expect(BonusYear.parse(year)).toEqual(year);
		const paid = {
			paymentId: 'bonus-form-1',
			paidOn: '2026-10-10',
			people: 2,
			paise: 7_097_20,
			voucherId: 'vch_bonus_2627',
		};
		expect(BonusYear.parse({ ...year, payments: [paid] }).payments).toEqual([paid]);
		expect(BonusYearRow.parse(priya)).toEqual(priya);
		refused(BonusYearRow.safeParse({ ...priya, employeeId: '' }).success);
		refused(BonusYearRow.safeParse({ ...priya, duePaise: 0.5 }).success);
		refused(BonusYear.safeParse({ ...year, payments: undefined }).success);
		refused(BonusYear.safeParse({ ...year, providedPaise: 1.5 }).success);
	});

	it('keeps the days paid in the year beside each person, nothing until counted, never below nothing (s.8: 30 to earn)', () => {
		const { daysWorked: _days, ...uncounted } = priya;
		expect(BonusYearRow.parse(uncounted).daysWorked).toBe(0);
		expect(BonusYearRow.parse({ ...priya, daysWorked: 29, duePaise: 0 })).toMatchObject({
			daysWorked: 29,
			duePaise: 0,
		});
		accepted(BonusYearRow.safeParse({ ...priya, daysWorked: 29.5 }).success);
		refused(BonusYearRow.safeParse({ ...priya, daysWorked: -1 }).success);
	});

	it('pays the bonus from a bank ledger on a day', () => {
		const pay = {
			requestKey: 'bonus-form-1',
			bankLedgerId: 'led_hdfc',
			paidOn: '2027-10-30',
			restPaise: 7_097_20,
		};
		expect(BonusPay.parse(pay)).toEqual(pay);
		refused(BonusPay.safeParse({ ...pay, requestKey: undefined }).success);
		refused(BonusPay.safeParse({ ...pay, restPaise: -1 }).success);
		refused(BonusPay.safeParse({ ...pay, bankLedgerId: '' }).success);
		refused(BonusPay.safeParse({ ...pay, paidOn: '30-10-2027' }).success);
	});

	it('works under the Code on Wages or the Bonus Act, on the Code’s wages or basic and DA, with the days to qualify (brief 26 BN2)', () => {
		for (const key of ['law', 'wageBasis', 'minDays']) expect(BonusRules.parse(bonus)).not.toHaveProperty(key);
		const code = { ...bonus, law: 'code_on_wages', wageBasis: 'code', minDays: 30 };
		expect(BonusRules.parse(code)).toEqual(code);
		expect(BonusRules.parse({ ...bonus, law: 'bonus_act', wageBasis: 'basic_da' })).toMatchObject({
			law: 'bonus_act',
			wageBasis: 'basic_da',
		});
		refused(BonusRules.safeParse({ ...bonus, law: 'wages_act' }).success);
		refused(BonusRules.safeParse({ ...bonus, wageBasis: 'gross' }).success);
		for (const minDays of [1, 365]) accepted(BonusRules.safeParse({ ...bonus, minDays }).success);
		for (const minDays of [0, 366, 29.5]) refused(BonusRules.safeParse({ ...bonus, minDays }).success);
	});

	it('names up to six of the pay heads as wages, and whether PF is worked on them', () => {
		for (const key of ['wageHeads', 'pfUsesCodeWages'])
			expect(PayrollRulesWrite.parse(rules)).not.toHaveProperty(key);
		const heads = ['basic', 'da', 'special', 'other'];
		expect(PayrollRulesWrite.parse({ ...rules, wageHeads: heads, pfUsesCodeWages: true })).toMatchObject({
			wageHeads: heads,
			pfUsesCodeWages: true,
		});
		accepted(PayrollRulesWrite.safeParse({ ...rules, wageHeads: [] }).success);
		accepted(
			PayrollRulesWrite.safeParse({
				...rules,
				wageHeads: ['basic', 'da', 'hra', 'conveyance', 'special', 'other'],
			}).success,
		);
		refused(PayrollRulesWrite.safeParse({ ...rules, wageHeads: ['basic', 'bonus'] }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, wageHeads: Array.from({ length: 7 }, () => 'basic') }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, pfUsesCodeWages: 'yes' }).success);
	});
});

describe('professional tax that fits every State (brief 26 PT1–PT3)', () => {
	/** Maharashtra's shape: ₹200 a month and ₹300 in February, women free up to ₹25,000, the old and disabled exempt. */
	const maharashtra = {
		stateCode: '27',
		ptSlabs: [
			{ upToPaise: 7_500_00, taxPaise: 0 },
			{ upToPaise: 10_000_00, taxPaise: 175_00 },
			{ upToPaise: null, taxPaise: 200_00, otherMonth: { month: 2, taxPaise: 300_00 } },
		],
		ptWomenSlabs: [
			{ upToPaise: 25_000_00, taxPaise: 0 },
			{ upToPaise: null, taxPaise: 200_00, otherMonth: { month: 2, taxPaise: 300_00 } },
		],
		ptExemptFromAge: 65,
		ptExemptDisability: true,
	};

	it('keeps a slab’s other month, women’s slabs, an exempt age and the disability exemption', () => {
		const parsed = StatePayrollRules.parse(maharashtra);
		expect(parsed).toMatchObject(maharashtra);
		expect(parsed.ptSlabs[0]).not.toHaveProperty('otherMonth');
		expect(
			StatePayrollRules.parse({ ...maharashtra, ptSlabs: [{ upToPaise: null, taxPaise: 0, otherMonth: null }] })
				.ptSlabs[0]?.otherMonth,
		).toBeNull();
	});

	it('leaves the new figures out of a State saved before them, read as today’s way', () => {
		const older = StatePayrollRules.parse({ stateCode: '19', ptSlabs: [{ upToPaise: null, taxPaise: 200_00 }] });
		for (const key of ['ptWomenSlabs', 'ptBasis', 'ptExemptFromAge', 'ptExemptDisability'])
			expect(older).not.toHaveProperty(key);
		expect(StatePayrollRules.parse({ ...maharashtra, ptWomenSlabs: null, ptExemptFromAge: null })).toMatchObject({
			ptWomenSlabs: null,
			ptExemptFromAge: null,
		});
	});

	it('takes an other month from January to December, its tax in whole paise', () => {
		const slab = (otherMonth: unknown) => ({
			...maharashtra,
			ptSlabs: [{ upToPaise: null, taxPaise: 200_00, otherMonth }],
		});
		for (const month of [1, 12]) accepted(StatePayrollRules.safeParse(slab({ month, taxPaise: 300_00 })).success);
		for (const month of [0, 13, 2.5])
			refused(StatePayrollRules.safeParse(slab({ month, taxPaise: 300_00 })).success);
		refused(StatePayrollRules.safeParse(slab({ month: 2, taxPaise: -1 })).success);
		refused(StatePayrollRules.safeParse(slab({ month: 2 })).success);
	});

	it('needs a women’s list to end open above, but not an empty one', () => {
		const closed = { ...maharashtra, ptWomenSlabs: [{ upToPaise: 25_000_00, taxPaise: 0 }] };
		expect(message(StatePayrollRules.safeParse(closed))).toBe('pt_last_slab_open');
		accepted(StatePayrollRules.safeParse({ ...maharashtra, ptWomenSlabs: [] }).success);
		refused(
			StatePayrollRules.safeParse({
				...maharashtra,
				ptWomenSlabs: Array.from({ length: 21 }, () => ({ upToPaise: null, taxPaise: 0 })),
			}).success,
		);
	});

	it('taxes a periodic State on the period’s actual pay or on this month’s times the months', () => {
		expect(PtBasis.options).toEqual(['projected', 'actual']);
		const tamilNadu = {
			stateCode: '33',
			ptFrequency: 'half_yearly',
			ptMonths: [9, 3],
			ptSlabs: [{ upToPaise: null, taxPaise: 1_250_00 }],
		};
		expect(StatePayrollRules.parse({ ...tamilNadu, ptBasis: 'actual' }).ptBasis).toBe('actual');
		refused(StatePayrollRules.safeParse({ ...tamilNadu, ptBasis: 'average' }).success);
	});

	it('stops the tax from an age between 18 and 120, whole years', () => {
		for (const ptExemptFromAge of [18, 120])
			accepted(StatePayrollRules.safeParse({ ...maharashtra, ptExemptFromAge }).success);
		for (const ptExemptFromAge of [17, 121, 65.5])
			refused(StatePayrollRules.safeParse({ ...maharashtra, ptExemptFromAge }).success);
		refused(StatePayrollRules.safeParse({ ...maharashtra, ptExemptDisability: 'yes' }).success);
	});
});

describe('each store’s shift in the rules (brief 26 AT1)', () => {
	const shift = { locationId: 'loc_kolkata', start: '10:00', end: '19:00', fullDayHours: 8 };

	it('keeps up to 200 stores’ shifts, each store once, none on a version saved before', () => {
		expect(PayrollRulesWrite.parse(rules)).not.toHaveProperty('shifts');
		const siliguri = { ...shift, locationId: 'loc_siliguri', weeklyOff: [2] };
		expect(PayrollRulesWrite.parse({ ...rules, shifts: [shift, siliguri] }).shifts).toEqual([
			{ ...shift, graceMinutes: 0, weeklyOff: [0] },
			{ ...siliguri, graceMinutes: 0 },
		]);
		expect(message(PayrollRulesWrite.safeParse({ ...rules, shifts: [shift, { ...shift, start: '09:00' }] }))).toBe(
			'shift_store_twice',
		);
		const many = (n: number) => Array.from({ length: n }, (_, at) => ({ ...shift, locationId: `loc_${at}` }));
		accepted(PayrollRulesWrite.safeParse({ ...rules, shifts: many(200) }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, shifts: many(201) }).success);
		refused(PayrollRulesWrite.safeParse({ ...rules, shifts: [{ ...shift, end: '10:00' }] }).success);
		accepted(PayrollRulesWrite.safeParse({ ...rules, shifts: [{ ...shift, end: '09:00' }] }).success);
	});
});

describe('arrears paid with a month (brief 26 SR4)', () => {
	it('keeps the arrears inside the gross, by the month they are for, and their PF wages, none until paid', () => {
		for (const key of ['arrearsPaise', 'arrearsFor', 'arrearsPfWagesPaise'])
			expect(PayrollRow.parse(row)).not.toHaveProperty(key);
		const paid = {
			...row,
			arrearsPaise: 2_160_00,
			arrearsFor: [
				{ month: '2026-04', paise: 1_080_00 },
				{ month: '2026-05', paise: 1_080_00 },
			],
			arrearsPfWagesPaise: 1_440_00,
		};
		expect(PayrollRow.parse(paid)).toMatchObject({
			arrearsPaise: paid.arrearsPaise,
			arrearsFor: paid.arrearsFor,
			arrearsPfWagesPaise: paid.arrearsPfWagesPaise,
		});
		accepted(PayrollRow.safeParse({ ...paid, arrearsPaise: 0, arrearsFor: [], arrearsPfWagesPaise: 0 }).success);
		refused(PayrollRow.safeParse({ ...paid, arrearsPaise: -1 }).success);
		refused(PayrollRow.safeParse({ ...paid, arrearsPaise: 0.5 }).success);
		refused(PayrollRow.safeParse({ ...paid, arrearsPfWagesPaise: -1 }).success);
		refused(PayrollRow.safeParse({ ...paid, arrearsFor: [{ month: '2026-4', paise: 1 }] }).success);
		refused(PayrollRow.safeParse({ ...paid, arrearsFor: [{ month: '2026-04', paise: 0.5 }] }).success);
	});
});

describe('days employed, overpayments and the State an employee is taxed in (F-20, owner lock)', () => {
	it('keeps a locked month’s rows that differ from the leave record only on the answer to locking it', () => {
		const difference = {
			employeeId: 'emp_1',
			paidDays: 30,
			expectedPaidDays: 15,
			leaveTaken: 0,
			expectedLeaveTaken: 0,
		};
		expect(AttendanceLeaveDifference.parse(difference)).toEqual(difference);
		const month = { month: '2027-03', daysInMonth: 31, rows: [] };
		expect(Attendance.parse(month)).not.toHaveProperty('leaveDifferences');
		expect(Attendance.parse({ ...month, leaveDifferences: [difference] }).leaveDifferences).toEqual([difference]);
	});

	it('lists a person paid for more days than they were employed, with the month’s figures, and records its recovery', () => {
		const over = {
			month: '2027-03',
			employeeId: 'emp_1',
			name: 'Ritu',
			paidDays: 31,
			daysEmployed: 15,
			netPaise: 1,
			grossPaise: 2,
			tdsPaise: 0,
			recordedPaise: null,
			hasLeft: true,
		};
		expect(PayrollOverpayment.parse(over)).toEqual(over);
		const record = { amountINR: 36_129, perMonthINR: 0, note: ' Left on the 15th ', version: 2 };
		expect(OverpaymentRecord.parse(record).note).toBe('Left on the 15th');
		refused(OverpaymentRecord.safeParse({ ...record, amountINR: 0 }).success);
		refused(OverpaymentRecord.safeParse({ ...record, note: 'x' }).success);
	});

	it('settles a leaver’s overpayment: received into a ledger, or written off with no ledger', () => {
		const base = { amountINR: 100, on: '2027-04-10', reason: 'Repaid', version: 2 };
		expect(OverpaymentSettle.parse({ ...base, how: 'collected', ledgerId: 'led_hdfc' }).ledgerId).toBe('led_hdfc');
		expect(OverpaymentSettle.parse({ ...base, how: 'written_off' }).ledgerId).toBeNull();
		const wrong = OverpaymentSettle.safeParse({ ...base, how: 'written_off', ledgerId: 'led_hdfc' });
		expect(wrong.success ? null : wrong.error.issues[0]).toMatchObject({
			path: ['ledgerId'],
			message: 'overpayment_ledger',
		});
		refused(OverpaymentSettle.safeParse({ ...base, how: 'collected' }).success);
	});

	it('keeps the State an employee is taxed in as the work location’s: sent only for a location no longer listed', () => {
		const structure = { basic: 10_000, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 };
		const person = { name: 'Ritu', locationId: 'loc_1', joinedOn: '2025-04-01', structure };
		expect(EmployeeWrite.parse(person)).not.toHaveProperty('ptState');
		expect(EmployeeWrite.parse({ ...person, ptState: '16' }).ptState).toBe('16');
		refused(EmployeeWrite.safeParse({ ...person, ptState: 'WB' }).success);
	});
});
