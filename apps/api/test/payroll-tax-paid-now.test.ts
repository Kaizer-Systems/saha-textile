import type { Attendance, Employee, PayslipEditsInput } from '@saha-textile/contracts';
import { financialYearMonths, taxForYear, type TaxYearInput } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayslipEditsService } from '../src/payroll/payslip-edits';
import { editsAsRead } from './edit-as-read';
import { AT, HEAD, countedBooks, memoryStores, payrollDesk, person, sheetOf, step } from './payroll-desk';

/**
 * Income tax is deducted on everything a month pays: arrears, extra-day pay and a line added on the payslip count in
 * the month they are paid, and never in the months still to come. Whatever month they fall in, the year's deductions
 * end at the tax on what the year paid.
 */

const RUPEE = 100;
const YEAR = financialYearMonths('2026-27');
const NOW = new Date('2027-04-05T06:00:00.000Z');
const monthly = (rupees: number) => ({
	basic: rupees / 2,
	da: 0,
	hra: 0,
	special: rupees / 2,
	conveyance: 0,
	other: 0,
});
const from = (day: string, rupees: number) => ({
	from: day,
	structure: monthly(rupees),
	ctcYearINR: null,
	reason: '',
	decrease: false,
	acceptedBy: null,
	acceptedAt: AT,
});
const ANITA = person('emp_anita', { structure: monthly(200_000), ptState: '07', joinedOn: '2025-04-01' });
/** Two lakh a month raised to two and a half from 1 October. */
const RAISED: Partial<Employee> = {
	structure: monthly(250_000),
	salaryHistory: [from('2025-04-01', 200_000), from('2026-10-01', 250_000)] as Employee['salaryHistory'],
};
const rules = rulesOf(BUILT_IN_PAYROLL_RULES);

/** The year's tax on what was paid, under the new regime. */
const taxOn = (paise: number) => {
	const none = { hraPaise: 0, basicDaPaise: 0, pfPaise: 0, professionalTaxPaise: 0, rentPaise: 0, s80cPaise: 0 };
	const input: TaxYearInput = {
		...none,
		regime: 'new',
		ageBand: 'below_60',
		salaryPaise: paise,
		metro: false,
		s80dPaise: 0,
		homeLoanInterestPaise: 0,
	};
	return taxForYear(input, rules.incomeTax).taxPaise;
};

/** The year run month by month, the raise accepted before `raisedIn` is prepared. */
async function year(options: { raisedIn?: string; leftOn?: string; extra?: Attendance['rows'][number]['extraDays'] }) {
	const anita = { ...ANITA, leftOn: options.leftOn ?? null };
	const months = YEAR.filter((m) => !options.leftOn || m <= options.leftOn.slice(0, 7));
	const last = months.at(-1) as string;
	const sheets = months.map((m) => {
		const sheet = sheetOf(m, [anita]);
		return m === last && options.extra
			? { ...sheet, rows: sheet.rows.map((r) => ({ ...r, extraDays: options.extra })) }
			: sheet;
	});
	const stores = memoryStores([anita], sheets);
	const books = countedBooks();
	const payroll = payrollDesk({ stores, books });
	for (const month of months) {
		if (month === options.raisedIn) {
			const now = (await stores.employees.get(anita.id)) as Employee;
			await stores.employees.save({ ...now, ...RAISED }, now.version);
		}
		await payroll.prepare(month, NOW);
		if (month === last) break;
		await step(payroll, month, 'approved');
		await step(payroll, month, 'posted');
	}
	const rows = async () =>
		(await stores.runs.list()).sort((a, b) => a.month.localeCompare(b.month)).flatMap((run) => run.rows);
	const totals = async () => {
		const all = await rows();
		return {
			paid: all.reduce((sum, r) => sum + r.grossPaise, 0),
			deducted: all.reduce((sum, r) => sum + r.tdsPaise, 0),
		};
	};
	return { stores, payroll, rows, totals, last };
}

describe('income tax on what a month pays beside the salary', () => {
	it('a raise accepted in March takes its whole tax in March', async () => {
		const { rows, totals } = await year({ raisedIn: '2027-03' });
		const march = (await rows()).at(-1);
		expect(march).toMatchObject({ arrearsPaise: 250_000 * RUPEE, grossPaise: 500_000 * RUPEE });
		expect(await totals()).toEqual({ paid: 2_700_000 * RUPEE, deducted: 382_200 * RUPEE });
		expect(taxOn(2_700_000 * RUPEE)).toBe(382_200 * RUPEE);
	});

	it('in any month, and in the month someone leaves, the year ends at the tax on what it paid', async () => {
		const extra = [{ day: '2027-03-07', reason: 'Stock count', pay: { kind: 'multiple', times: 2 }, share: 1 }];
		const cases = [
			{ raisedIn: '2026-12' },
			{ raisedIn: '2027-03', extra },
			{ extra },
			{ raisedIn: '2026-12', leftOn: '2026-12-31' },
		] as Parameters<typeof year>[0][];
		for (const options of cases) {
			const { paid, deducted } = await (await year(options)).totals();
			// Each month's share is in whole rupees, so the last one closes the year to the rupee.
			expect(Math.abs(deducted - taxOn(paid)), JSON.stringify(options)).toBeLessThanOrEqual(RUPEE);
		}
	});

	it('arrears are never taken for pay of the months still to come', async () => {
		const { rows } = await year({ raisedIn: '2026-12' });
		const december = (await rows())[8];
		// April to November at two lakh, December and the arrears of two months, three months at two and a half.
		expect(december?.tax?.yearSalaryPaise).toBe((8 * 200_000 + 250_000 + 2 * 50_000 + 3 * 250_000) * RUPEE);
	});
});

describe('income tax on a payslip edited on the draft', () => {
	const none: PayslipEditsInput = { heads: {}, added: [], deductions: {}, reasons: {} };
	const added = (kind: 'taxable' | 'exempt' | 'arrears' | 'reimbursement'): PayslipEditsInput => ({
		...none,
		added: [{ id: 'l1', kind, name: 'Diwali', paise: 100_000 * RUPEE, oneOff: true }],
	});
	const edit = async () => {
		const made = await year({});
		const { stores, last } = made;
		const edits = new PayslipEditsService(
			stores.runs,
			stores.employees,
			{ forMonth: async () => rules },
			{ append: async () => undefined } as never,
			{ accept: async () => undefined } as never,
		);
		const march = async (write: PayslipEditsInput) => {
			const run = await editsAsRead(edits, stores.runs).edit(last, ANITA.id, write, HEAD, NOW);
			return run.rows[0];
		};
		return { ...made, march, plain: (await stores.runs.get(last))?.rows[0] };
	};

	it('a taxable line is taxed in the month it is paid; an exempt one and a reimbursement are not', async () => {
		const { march, plain, totals } = await edit();
		for (const kind of ['taxable', 'arrears'] as const) {
			const row = await march(added(kind));
			expect((await totals()).deducted).toBe(taxOn(2_500_000 * RUPEE));
			expect(row?.tax).toMatchObject({ yearSalaryPaise: 2_500_000 * RUPEE, yearTaxPaise: 319_800 * RUPEE });
		}
		for (const kind of ['exempt', 'reimbursement'] as const)
			expect((await march(added(kind)))?.tdsPaise).toBe(plain?.tdsPaise);
		// Every edit undone: the run's own figures and working are back.
		expect(await march(none)).toEqual(plain);
	});

	it('TDS typed below what the edited pay asks needs its reason; Prepare taxes the edited pay again', async () => {
		const { march, plain, payroll, last } = await edit();
		const typed = { ...added('taxable'), deductions: { tds: plain?.tdsPaise ?? 0 } };
		expect((await march(typed))?.checks?.map((c) => c.code)).toContain('tds_lowered_without_reason');
		const edited = await march(added('taxable'));
		expect((await payroll.prepare(last, NOW)).rows[0]).toEqual(edited);
	});
});
