import { AuditLog, EmployeeEdit } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { DetailChangesService } from '../src/details/detail-changes.service';
import { dateRulesOver } from './date-rules-memory';
import { HEAD, NOW, countedBooks, memoryStores, payrollDesk, person, sheetOf, step } from './payroll-desk';

/**
 * A new name of an employee ("When a detail changes", approved 31 Dec 2026, picture 8): payslips already given keep the
 * name of their month, and a month not paid yet takes the new one in the same save.
 */
const MONTHS = ['2026-09', '2026-10', '2026-11'] as const;
const CHANGE = { kind: 'day' as const, on: '2026-12-12', reason: 'Married' };

function desk() {
	const people = [person('emp_mitali', { name: 'Mitali Roy' }), person('emp_arup', { name: 'Arup' })];
	const sheets = MONTHS.map((month) => sheetOf(month, people));
	const stores = memoryStores(people, sheets);
	const append = vi.fn(async (_line: AuditLog) => undefined);
	const keep = vi.fn(async ({ change }: { change: unknown }) => ({
		...{ rows: undefined, shown: {}, diffs: [] },
		said: change ? { change: 'day' } : {},
	}));
	const details = { keep } as unknown as Pick<DetailChangesService, 'keep'>;
	const nulls = [null, null, null, null, null, null, null, null];
	const payroll = payrollDesk({
		...{ stores, books: countedBooks(), more: [...nulls, dateRulesOver(), null, null, details] },
	});
	Object.assign(payroll, { audit: { append } });
	return {
		...{ payroll, stores, append, keep },
		type: async (typed: Partial<EmployeeEdit>) => {
			const { id, ...kept } = (await stores.employees.get('emp_mitali')) as ReturnType<typeof person>;
			return payroll.updateEmployee(id, EmployeeEdit.parse({ ...kept, ...typed }), NOW, HEAD);
		},
		names: async (month: string) => (await stores.runs.get(month))?.rows.map(({ name }) => name),
	};
}

describe('a new name of an employee', () => {
	it('goes onto the months not paid yet, and the payslips already given keep the old one', async () => {
		const { payroll, type, names, keep, append } = desk();
		for (const month of MONTHS) await payroll.prepare(month, NOW);
		for (const to of ['approved', 'posted', 'paid'] as const) await step(payroll, '2026-09', to);
		await step(payroll, '2026-10', 'approved');
		await type({ name: 'Mitali Ghosh', change: EmployeeEdit.shape.change.parse(CHANGE) });
		expect(await names('2026-09')).toEqual(['Mitali Roy', 'Arup']);
		expect(await names('2026-10')).toEqual(['Mitali Ghosh', 'Arup']);
		expect(await names('2026-11')).toEqual(['Mitali Ghosh', 'Arup']);
		expect(keep).toHaveBeenCalledWith(
			expect.objectContaining({
				subject: { kind: 'employee', id: 'emp_mitali' },
				present: { name: 'Mitali Roy' },
				next: { name: 'Mitali Ghosh' },
				change: expect.objectContaining(CHANGE),
				by: 'adm_head',
			}),
			expect.anything(),
		);
		// The line in the edit log: what it was and is, and which kind of change was said.
		expect(append.mock.calls.map(([line]) => line)).toContainEqual(
			expect.objectContaining({
				action: 'payroll.employee.details',
				diffs: [{ field: 'name', before: 'Mitali Roy', after: 'Mitali Ghosh' }],
				metadata: { name: 'Mitali Ghosh', change: 'day' },
			}),
		);
	});

	it('leaves a month they are not paid in, and asks nothing when something else is saved', async () => {
		const { stores, type, keep } = desk();
		const run = { month: '2026-09', status: 'draft', rows: [{ employeeId: 'emp_arup', name: 'Arup' }] };
		await stores.runs.save(run as never, null);
		await type({ designation: 'Weaver' });
		expect(keep).not.toHaveBeenCalled();
		await type({ name: 'Mitali Ghosh' });
		expect(await stores.runs.get('2026-09')).toMatchObject({ ...run, version: 0 });
	});

	it('is not saved when the answer is refused', async () => {
		const { type, keep } = desk();
		keep.mockRejectedValueOnce(new Error('detail_change_needed'));
		await expect(type({ name: 'Mitali Ghosh' })).rejects.toThrow('detail_change_needed');
	});
});
