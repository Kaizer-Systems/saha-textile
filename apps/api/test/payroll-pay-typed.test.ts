import { Employee, EmployeeEdit, type PayrollRow } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { AT, HEAD, NOW, countedBooks, memoryStores, payrollDesk, person, sheetOf, step } from './payroll-desk';

/**
 * The six heads of the employee's form. A pay change an approved month has used changes again only by Revise pay, with
 * its day and reason: typed over in the form it counted from the change's own day, and the next payslip paid the
 * difference as arrears nobody had asked for.
 */

const MONTHS = ['2026-09', '2026-10', '2026-11'] as const;
const heads = (basic: number, special: number) => ({ basic, da: 0, hra: 0, special, conveyance: 0, other: 0 });
const change = (from: string, structure: ReturnType<typeof heads>, ctcYearINR: number | null = null) => ({
	from,
	structure,
	ctcYearINR,
	reason: from === '2025-04-01' ? '' : 'Yearly rise',
	decrease: false,
	acceptedBy: null,
	acceptedAt: AT,
	arrearsPaidIn: null,
});
/** Arup: ₹20,000 a month, and ₹22,000 (₹2,64,000 a year) from 1 October 2026. */
const FIRST = change('2025-04-01', heads(12_000, 8_000));
const RISE = change('2026-10-01', heads(13_200, 8_800), 264_000);

function desk(over: Partial<Employee>) {
	const arup = person('emp_arup', { name: 'Arup', structure: FIRST.structure, ...over });
	const people = [arup, person('emp_mita', { name: 'Mita' })];
	const stores = memoryStores(
		people,
		MONTHS.map((month) => sheetOf(month, people)),
	);
	const payroll = payrollDesk({ stores, books: countedBooks() });
	const now = async () => (await stores.employees.get('emp_arup')) as Employee;
	return {
		payroll,
		stores,
		now,
		row: async (month: string) =>
			(await stores.runs.get(month))?.rows.find((r) => r.employeeId === 'emp_arup') as PayrollRow,
		run: async (month: string) => {
			await payroll.prepare(month, NOW);
			await step(payroll, month, 'approved');
		},
		/** The form sends the whole record back with what was typed; heads typed by hand carry no CTC any more. */
		type: async (typed: Partial<EmployeeEdit>) => {
			const { id, ...kept } = await now();
			const byHand = typed.structure ? { ctcYearINR: null } : {};
			return payroll.updateEmployee(id, EmployeeEdit.parse({ ...kept, ...byHand, ...typed }), NOW, HEAD);
		},
	};
}

describe('the pay typed in the employee’s form', () => {
	const REVISED = { structure: RISE.structure, ctcYearINR: 264_000, salaryHistory: [FIRST, RISE] };

	it('is refused once a month was approved on the change, whatever head or CTC is typed; the rest is saved', async () => {
		const { run, type, now, payroll, row } = desk(REVISED);
		for (const month of ['2026-09', '2026-10']) await run(month);
		const before = await now();
		for (const typed of [{ structure: heads(15_200, 8_800) }, { ctcYearINR: 288_000 }, { ctcYearINR: null }])
			await expect(type(typed)).rejects.toMatchObject({
				response: { message: 'employee_pay_by_revision', issues: [{ params: { month: '2026-10' } }] },
			});
		expect(await now()).toEqual(before);
		// Anything else on the form is saved, and November pays ₹22,000 and not a rupee for October.
		expect((await type({ department: 'Weaving' })).department).toBe('Weaving');
		expect(await now()).toMatchObject({ ...REVISED });
		await payroll.prepare('2026-11', NOW);
		expect(await row('2026-11')).toMatchObject({ grossPaise: 2_200_000 });
		expect((await row('2026-11')).arrearsPaise).toBeUndefined();
	});

	it('puts right a change no approved month has reached, on the change itself: its first month pays that and no arrears', async () => {
		const { run, type, now, payroll, row, stores } = desk(REVISED);
		await run('2026-09');
		await payroll.prepare('2026-10', NOW);
		const draft = await stores.runs.get('2026-10');
		// ₹24,000 was agreed, not ₹22,000. The CTC typed for ₹22,000 goes with it.
		await type({ structure: heads(15_200, 8_800) });
		expect(await now()).toMatchObject({
			structure: heads(15_200, 8_800),
			ctcYearINR: null,
			salaryHistory: [FIRST, { ...RISE, structure: heads(15_200, 8_800), ctcYearINR: null }],
		});
		// The draft made on the old pay is out of date: it is saved over once, and never approved as it stands.
		expect((await stores.runs.get('2026-10'))?.version).toBe((draft?.version ?? 0) + 1);
		await expect(step(payroll, '2026-10', 'approved')).rejects.toMatchObject({
			response: { message: 'payroll_prepare_again' },
		});
		await run('2026-10');
		await run('2026-11');
		expect([await row('2026-09'), await row('2026-10'), await row('2026-11')]).toMatchObject([
			{ grossPaise: 2_000_000 },
			{ grossPaise: 2_400_000 },
			{ grossPaise: 2_400_000 },
		]);
		expect((await row('2026-11')).arrearsPaise).toBeUndefined();
	});

	it('takes a new CTC with its heads, and keeps the changes before the last one', async () => {
		const later = change('2026-11-01', heads(14_000, 9_000), 276_000);
		const { run, type, now } = desk({
			structure: later.structure,
			ctcYearINR: 276_000,
			salaryHistory: [FIRST, RISE, later],
		});
		await run('2026-10');
		await type({ structure: heads(15_000, 9_000), ctcYearINR: 288_000 });
		expect(await now()).toMatchObject({
			ctcYearINR: 288_000,
			salaryHistory: [FIRST, RISE, { ...later, structure: heads(15_000, 9_000), ctcYearINR: 288_000 }],
		});
	});

	it('keeps the CTC another structure splits its own way, and lets it go for heads sent without one', async () => {
		const { type, now, payroll } = desk(REVISED);
		// The same ₹2,64,000 a year, more of it Basic.
		await type({ structure: heads(14_000, 8_000), ctcYearINR: 264_000 });
		expect(await now()).toMatchObject({
			ctcYearINR: 264_000,
			salaryHistory: [FIRST, { ...RISE, structure: heads(14_000, 8_000) }],
		});
		const { id, ctcYearINR: _left, ...record } = await now();
		const script = EmployeeEdit.parse({ ...record, structure: heads(14_500, 8_000) });
		expect((await payroll.updateEmployee(id, script, NOW, HEAD)).ctcYearINR).toBeNull();
	});

	it('is not made a cut where the change starts inside a month; it may stay a rise, and a cut from the 1st is free', async () => {
		const middle = { ...RISE, from: '2026-10-16' };
		const { type, now } = desk({ ...REVISED, salaryHistory: [FIRST, middle] });
		const before = await now();
		// ₹19,000 where the pay before the change was ₹20,000: October's first 15 days would be cut as well.
		await expect(type({ structure: heads(11_000, 8_000) })).rejects.toMatchObject({
			response: { message: 'employee_cut_inside_month', issues: [{ params: { month: '2026-10' } }] },
		});
		expect(await now()).toEqual(before);
		await type({ structure: heads(13_000, 8_000) });
		expect(await now()).toMatchObject({
			salaryHistory: [FIRST, { from: '2026-10-16', structure: heads(13_000, 8_000) }],
		});
		const first = desk(REVISED);
		await first.type({ structure: heads(11_000, 8_000) });
		expect(await first.now()).toMatchObject({ structure: heads(11_000, 8_000) });
	});

	it('takes a cut saved inside a month before the rule for what it is: raised or split another way, never lowered', async () => {
		const later = change('2026-11-10', heads(12_500, 8_800));
		const { type, now } = desk({ structure: later.structure, salaryHistory: [FIRST, RISE, later] });
		await expect(type({ structure: heads(12_000, 8_800) })).rejects.toMatchObject({
			response: { message: 'employee_cut_inside_month', issues: [{ params: { month: '2026-11' } }] },
		});
		await type({ structure: heads(12_800, 8_500) });
		await type({ structure: heads(12_900, 8_800) });
		expect(await now()).toMatchObject({ structure: heads(12_900, 8_800) });
	});

	it.each([
		['no change on file', undefined],
		['only the first salary on file', [FIRST]],
	])('stays free for a first salary, with a month approved on it too: %s', async (_, salaryHistory) => {
		const { run, type, now, payroll, row } = desk({ ctcYearINR: 240_000, salaryHistory });
		await run('2026-10');
		await type({ structure: heads(14_000, 8_000) });
		expect(await now()).toMatchObject({ structure: heads(14_000, 8_000), ctcYearINR: null });
		expect((await now()).salaryHistory).toEqual(salaryHistory);
		await payroll.prepare('2026-11', NOW);
		expect(await row('2026-11')).toMatchObject({ grossPaise: 2_200_000 });
		expect((await row('2026-11')).arrearsPaise).toBeUndefined();
	});

	it('is said with each person: who changes only by Revise pay', async () => {
		const { run, payroll } = desk(REVISED);
		const said = async () => (await payroll.listEmployees(undefined)).map((e) => [e.id, e.payByRevision]);
		await run('2026-09');
		await payroll.prepare('2026-10', NOW);
		expect(await said()).toEqual([
			['emp_arup', undefined],
			['emp_mita', undefined],
		]);
		await step(payroll, '2026-10', 'approved');
		expect(await said()).toEqual([
			['emp_arup', true],
			['emp_mita', undefined],
		]);
	});
});
