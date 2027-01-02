import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoEmployeeRepository, MongoPayrollRunRepository } from '@saha-textile/adapters-db-mongo';
import {
	AuditLogListQuery,
	type DetailChange,
	type Employee,
	EmployeeEdit,
	EmployeeWrite,
} from '@saha-textile/contracts';
import type { AuditLogRepository, DetailPapersPort } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditLogsService } from '../src/admin/audit-logs.service';
import { AUDIT_LOG_REPOSITORY, DETAIL_PAPERS } from '../src/infra/tokens';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollService } from '../src/payroll/payroll.service';
import { bootOn, canRun, owner, refusal, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A new name of an employee whose payslips carry the old one, on the whole API and the replica set ("When a detail
 * changes", approved 31 Dec 2026, picture 8): the record, the months not paid yet and the line in the edit log are one
 * step, a second press changes nothing twice, and a payslip already given keeps its name.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_employee_name_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/employee-name-replica-set.test.ts
 */
const DATABASE = 'saha_textile_employee_name_test';
const TODAY = '2027-01-02';
const [OLD, NEW] = ['Mitali Roy', 'Mitali Ghosh'];

describe.skipIf(!canRun())('an employee’s new name', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let id: string;
	const payroll = () => service(app, PayrollService);
	const staff = new MongoEmployeeRepository();
	const runs = new MongoPayrollRunRepository();
	const now = async () => (await staff.get(id)) as Employee;
	const names = async () => {
		const held = await Promise.all(['2026-11', '2026-12'].map((month) => runs.get(month)));
		return held.map((run) => run?.rows.find((row) => row.employeeId === id)?.name);
	};
	const change = (on: string, reason = ''): DetailChange => ({
		...{ kind: 'day', on, reason, take: [], leave: [], putRight: [], sendAgain: [] },
	});
	const typed = async (more: Partial<EmployeeEdit>) => EmployeeEdit.parse({ ...(await now()), ...more });
	const save = (edit: EmployeeEdit) => payroll().updateEmployee(id, edit, new Date(), owner);
	const lines = async () => {
		const query = AuditLogListQuery.parse({ action: 'payroll.employee.details', entityId: id });
		return (await service(app, AuditLogsService).list(query)).items;
	};
	const month = async (name: string, days: number) => {
		const attendance = service(app, AttendanceDaysService);
		for (let n = 1; n <= days; n += 1)
			await attendance.markEveryone(owner, shop.storeId, `${name}-${String(n).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, name);
		await payroll().prepare(name);
	};
	const step = async (name: string, to: 'approved' | 'posted' | 'paid') => {
		const { version } = (await payroll().getRun(name)) as { version: number };
		const paid = to === 'paid' ? { bankLedgerId: shop.bankId, paidOn: '2026-12-31' } : {};
		await payroll().step(name, { ...{ to, bankLedgerId: null, paidOn: null, version }, ...paid }, owner);
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-11-01', TODAY);
		await shop.switches({ tax_invoices: true, business_accounts: true, payroll: true });
		const write = EmployeeWrite.parse({
			...{ name: OLD, locationId: shop.storeId, joinedOn: '2026-11-01', dateOfBirth: '1990-05-01' },
			structure: { basic: 12_000, special: 8_000 },
		});
		id = (await payroll().createEmployee(write)).id;
		await month('2026-11', 30);
		for (const to of ['approved', 'posted', 'paid'] as const) await step('2026-11', to);
		await month('2026-12', 31);
	}, 240_000);
	beforeEach(async () => {
		if ((await now()).name !== OLD) await save(await typed({ name: OLD, change: change(TODAY) }));
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('is asked about, and saved once however often Save is pressed; the paid month keeps the old one', async () => {
		expect(await refusal(save(await typed({ name: NEW })))).toBe('detail_change_needed');
		// From a day before the last payslip: with a reason only.
		const early = await typed({ name: NEW, change: change('2026-12-12') });
		expect(await refusal(save(early))).toBe('detail_reason_needed');
		const before = (await lines()).length;
		const edit = await typed({ name: NEW, change: change(TODAY) });
		const done = await Promise.allSettled([save(edit), save(edit)]);
		expect(done.filter((each) => each.status === 'fulfilled')).toHaveLength(1);
		const lost = done.find((each): each is PromiseRejectedResult => each.status === 'rejected');
		expect(await refusal(Promise.reject(lost?.reason as Error))).toBe('employee_changed');
		expect(await names()).toEqual([OLD, NEW]);
		const logged = await lines();
		expect(logged).toHaveLength(before + 1);
		expect(logged[0]).toMatchObject({
			diffs: [{ field: 'name', before: OLD, after: NEW }],
			metadata: { change: 'day', on: TODAY },
		});
	});

	it('leaves the record and the open month as they were when the save stops before its line in the edit log', async () => {
		const before = await now();
		const log = app.get<AuditLogRepository>(AUDIT_LOG_REPOSITORY, { strict: false });
		const edit = await typed({ name: NEW, change: change(TODAY) });
		vi.spyOn(log, 'append').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(save(edit)).rejects.toThrow('the server stopped');
		expect([await now(), await names()]).toEqual([before, [OLD, OLD]]);
	});

	it('is refused over what somebody else saved in the meantime', async () => {
		const edit = await typed({ name: NEW, change: change(TODAY) });
		const other = await now();
		// Each module makes its own store of the employees, so the save is met in what they share.
		const saves = meanwhile(MongoEmployeeRepository.prototype, 'save', 'before', () =>
			staff.save({ ...other, designation: 'Weaver' }, other.version),
		);
		expect(await refusal(save(edit))).toBe('employee_changed');
		expect(saves.calls()).toBe(2);
		expect(await now()).toMatchObject({ name: OLD, designation: 'Weaver' });
		expect(await names()).toEqual([OLD, OLD]);
	});

	it('leaves a month that is paid while the name is being saved: both write its run, so the save runs again', async () => {
		for (const to of ['approved', 'posted'] as const) await step('2026-12', to);
		const papers = app.get<DetailPapersPort>(DETAIL_PAPERS, { strict: false });
		const paying = meanwhile(papers, 'carried', 'after', () => step('2026-12', 'paid'));
		await save(await typed({ name: NEW, change: change(TODAY) }));
		expect(paying.calls()).toBe(2);
		expect([(await now()).name, await names()]).toEqual([NEW, [OLD, OLD]]);
	});
});
