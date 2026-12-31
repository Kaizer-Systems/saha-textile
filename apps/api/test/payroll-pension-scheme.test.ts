import type { Employee, PayrollRow, PayrollRun } from '@saha-textile/contracts';
import { EmployeeEdit, EmployeeWrite, PayrollRun as PayrollRunShape, PayslipEditsInput } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { PayslipEditsService } from '../src/payroll/payslip-edits';
import { dateRulesOver } from './date-rules-memory';
import { countedBooks, memoryStores, NOW, payrollDesk, person, sheetOf, step } from './payroll-desk';

/**
 * Who is in the pension scheme (EPS): the employee form's tick, from the record to the run, the payslip edited on the
 * draft, the PF return and the books. The company pays the same either way; only where the employer's 12% goes changes.
 */
const rs = (rupees: number) => Math.round(rupees * 100);
const basic = (amount: number) => ({ basic: amount, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 });
const member = (id: string, pay: number, over: Partial<Employee> = {}) =>
	person(id, { pfOn: true, uan: `UAN-${id}`, structure: basic(pay), ...over });

const ASHA = member('asha', 20_000);
/** In PF, not in the pension scheme. */
const BINU = member('binu', 20_000, { inPensionScheme: false });

function setup(people: Employee[], months = ['2026-09', '2026-10']) {
	const versions = new PayrollRulesService(
		{ list: async () => [] } as never,
		{ list: async () => [] } as never,
		{ append: async () => undefined } as never,
	);
	const stores = memoryStores(
		people,
		months.map((month) => sheetOf(month, people)),
	);
	const books = countedBooks();
	const returns = new PayrollReturnsService(
		stores.runs as never,
		stores.employees as never,
		{ list: async () => [], payments: async () => [] } as never,
		{ get: async (id: string) => ({ id, name: id, stateCode: '19' }) } as never,
		{ get: async () => ({ legalName: 'K.R. Marketing', tradeName: 'Saha Textile' }) } as never,
		versions as never,
		{ schedule: async () => ({ rows: [] }) } as never,
		{} as never,
		null,
		null,
		null,
		dateRulesOver(),
	);
	const editor = new PayslipEditsService(
		stores.runs as never,
		stores.employees as never,
		versions as never,
		{ append: async () => undefined } as never,
		{ accept: async () => ({}) } as never,
	);
	return { stores, books, desk: payrollDesk({ stores, books, versions }), returns, editor };
}
const rowIn = (run: PayrollRun, id: string) => run.rows.find((row) => row.employeeId === id) as PayrollRow;
/** The PF of a row in rupees: the employee's share, the employer's, and the pension scheme's of it. */
const pfIn = (run: PayrollRun, id: string) => {
	const row = rowIn(run, id);
	return [row.pfEmployeePaise / 100, row.pfEmployerPaise / 100, row.epsPaise / 100];
};
const ecrOf = async (returns: PayrollReturnsService, month: string) =>
	(await returns.file('pf', month)).text
		.trim()
		.split(/\r?\n/)
		.map((line) => line.split('#~#'));

describe('the tick on the employee’s record', () => {
	const write = EmployeeWrite.parse({
		name: 'Dipa Sen',
		locationId: 'loc_bar',
		joinedOn: '2026-04-01',
		ptState: '19',
		structure: basic(20_000),
	});

	it('is kept as sent, and a page that doesn’t know it leaves it as it is', async () => {
		const { desk } = setup([]);
		// 1 January 2027 in India: the joining day has come.
		const now = new Date('2027-01-01T06:00:00.000Z');
		const saved = await desk.createEmployee({ ...write, inPensionScheme: false, pensionPutOff: true }, now);
		expect(saved).toMatchObject({ pfOn: true, inPensionScheme: false, pensionPutOff: true });
		const older = await desk.updateEmployee(saved.id, EmployeeEdit.parse({ ...write, version: 0 }), now);
		expect(older).toMatchObject({ inPensionScheme: false, pensionPutOff: true });
		const back = await desk.updateEmployee(
			saved.id,
			EmployeeEdit.parse({ ...write, inPensionScheme: true, version: 1 }),
			now,
		);
		expect(back.inPensionScheme).toBe(true);
		// A record from before it was asked says nothing, and reads as a member of the scheme.
		expect(await desk.createEmployee(write, now)).not.toHaveProperty('inPensionScheme');
	});
});

describe('a payroll with somebody outside the pension scheme', () => {
	it('sends the whole of the employer’s 12% to their PF, also in a month of two ceilings', async () => {
		const { desk } = setup([ASHA, BINU]);
		const october = await desk.prepare('2026-10', NOW);
		// 12% of ₹20,000 from each side; 8.33% of it to the pension scheme for a member.
		expect(pfIn(october, 'asha')).toEqual([2_400, 2_400, 1_666]);
		expect(pfIn(october, 'binu')).toEqual([2_400, 2_400, 0]);
		expect(rowIn(october, 'binu').pensionTo).toBeNull();
		expect(rowIn(october, 'asha')).not.toHaveProperty('pensionTo');
		expect(rowIn(october, 'binu').netPaise).toBe(rowIn(october, 'asha').netPaise);
		// 12% of (15,000 × 16 + 20,000 × 14) ÷ 30.
		const september = await desk.prepare('2026-09', NOW);
		expect(pfIn(september, 'binu')).toEqual([2_080, 2_080, 0]);
		// The run as the database gives it back.
		expect(rowIn(PayrollRunShape.parse(JSON.parse(JSON.stringify(october))), 'binu').pensionTo).toBeNull();
	});

	it('posts the same cost and the same PF payable for both, balanced', async () => {
		const [one, other] = [setup([ASHA]), setup([{ ...BINU, id: 'asha' }])];
		for (const { desk } of [one, other]) {
			await desk.prepare('2026-10', NOW);
			await step(desk, '2026-10', 'approved');
			await step(desk, '2026-10', 'posted');
		}
		const linesOf = ({ books }: typeof one) =>
			[...books.entries.values()].flatMap(({ lines }) =>
				lines.map((line) => [line.ledger.id, line.debitPaise, line.creditPaise]),
			);
		expect(linesOf(other)).toEqual(linesOf(one));
		const sum = (side: 1 | 2) => linesOf(other).reduce((total, line) => total + Number(line[side]), 0);
		expect(sum(1)).toBe(sum(2));
	});

	it('names no pension wages in the PF return, and the whole employer’s share as PF', async () => {
		const { desk, returns } = setup([ASHA, BINU]);
		await desk.prepare('2026-10', NOW);
		await step(desk, '2026-10', 'approved');
		await step(desk, '2026-10', 'posted');
		// UAN, name, gross, EPF, EPS and EDLI wages, employee, pension scheme, the rest to the fund, days not worked, refund.
		expect(await ecrOf(returns, '2026-10')).toEqual([
			['UAN-asha', 'ASHA', '20000', '20000', '20000', '20000', '2400', '1666', '734', '0', '0'],
			['UAN-binu', 'BINU', '20000', '20000', '0', '20000', '2400', '0', '2400', '0', '0'],
		]);
	});

	it('leaves an edited payslip outside the scheme, and undone it is the run’s own again', async () => {
		const { desk, editor } = setup([BINU]);
		await desk.prepare('2026-10', NOW);
		const typed = PayslipEditsInput.parse({ heads: { basic: rs(24_000) }, reasons: { basic: 'Agreed' } });
		const edited = await editor.edit('2026-10', 'binu', typed, undefined, NOW);
		expect(pfIn(edited, 'binu')).toEqual([2_880, 2_880, 0]);
		const undone = await editor.edit('2026-10', 'binu', PayslipEditsInput.parse({}), undefined, NOW);
		expect(pfIn(undone, 'binu')).toEqual([2_400, 2_400, 0]);
		expect(rowIn(undone, 'binu').pensionTo).toBeNull();
	});

	it('asks for a new preparation when the tick changes under a draft, and leaves an approved month alone', async () => {
		const { desk, stores } = setup([ASHA]);
		await desk.prepare('2026-10', NOW);
		await stores.employees.save({ ...ASHA, inPensionScheme: false }, 0);
		// The net pay is the same: the person is named because their pension share isn't.
		const [change] = (await desk.getRun('2026-10'))?.outOfDate ?? [];
		expect(change).toMatchObject({ employeeId: 'asha' });
		expect(change?.netPaise).toBe(change?.netNowPaise);
		expect(pfIn(await desk.prepare('2026-10', NOW), 'asha')).toEqual([2_400, 2_400, 0]);
		await step(desk, '2026-10', 'approved');
		await stores.employees.save({ ...ASHA, inPensionScheme: true, version: 1 }, 1);
		const approved = await desk.getRun('2026-10');
		expect(approved?.outOfDate).toBeNull();
		expect(pfIn(approved as PayrollRun, 'asha')).toEqual([2_400, 2_400, 0]);
	});

	it('keeps nothing of the scheme on the row of somebody who isn’t in PF', async () => {
		const { desk } = setup([member('dipa', 20_000, { pfOn: false, inPensionScheme: false })]);
		const row = rowIn(await desk.prepare('2026-10', NOW), 'dipa');
		expect(row).not.toHaveProperty('pensionTo');
		expect([row.pfEmployerPaise, row.epsPaise]).toEqual([0, 0]);
	});
});
