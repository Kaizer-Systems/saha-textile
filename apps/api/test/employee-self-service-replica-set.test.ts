import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoAttendanceDayRepository, MongoAuditLogRepository } from '@saha-textile/adapters-db-mongo';
import { EmployeeWrite, LeaveAsk, PayrollRulesWrite } from '@saha-textile/contracts';
import { leaveStartFor } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { EmployeeLoginsService } from '../src/payroll/employee-logins';
import { LeaveRequestsService } from '../src/payroll/leave-requests';
import { PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { addStaff, bootOn, canRun, owner, refusal, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';

/**
 * Audit IB-6 on the real stores: a person with a login of their own, linked on their employee record, marks their day,
 * asks for leave and has it approved; unlinked, their pages close and what they marked stays theirs.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s28_login_test -- pnpm --filter @saha-textile/api exec vitest run test/employee-self-service-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s28_login_test';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('an employee with a login of their own', () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let rina: AuthenticatedPrincipal;
	const payroll = () => service(app, PayrollService);
	const attendance = () => service(app, AttendanceDaysService);
	const at = (time: string) => vi.setSystemTime(new Date(`${TODAY}T${time}:00.000Z`));
	const person = (name: string, userId: string | null) =>
		EmployeeWrite.parse({
			name,
			locationId: storeId,
			joinedOn: '2026-04-01',
			dateOfBirth: '1990-05-01',
			ptState: '19',
			structure: { basic: 15_000 },
			userId,
		});

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		at('04:30');
		({ storeId } = await oneStore(app, '2026-04-01'));
		// The State's own leave types, as Payroll › Rules starts them.
		const rules = service(app, PayrollRulesService);
		const [builtIn] = (await rules.list()).slice(-1);
		await rules.add(
			PayrollRulesWrite.parse({
				...builtIn,
				from: '2026-04-01',
				states: builtIn?.states.map((s) => ({ ...s, leaveTypes: leaveStartFor(s.stateCode) ?? [] })),
			}),
			owner,
		);
		rina = await addStaff(app, 'adm_rina', 'Rina Das', ['attendance.use'], [storeId]);
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('marks their day, asks for leave and gets it, once their login is linked, and never before', async () => {
		expect(await refusal(attendance().markIn(rina))).toBe('attendance_no_employee');
		const { id, version } = await payroll().createEmployee(person('Rina Das', null), new Date(), owner);
		await payroll().updateEmployee(id, { ...person('Rina Das', 'adm_rina'), version }, new Date(), owner);

		// The form's list names who the login is linked to; this account holds no role, so it is said to mark nothing.
		expect((await service(app, EmployeeLoginsService).choices()).find((c) => c.userId === 'adm_rina')).toEqual({
			userId: 'adm_rina',
			name: 'Rina Das',
			email: 'adm_rina@example.test',
			active: true,
			marksAttendance: false,
			employeeId: id,
			employeeName: 'Rina Das',
		});

		await attendance().markIn(rina);
		expect(await refusal(attendance().markIn(rina))).toBe('attendance_already_in');
		at('13:30');
		expect(await attendance().markOut(rina)).toMatchObject({
			employeeId: id,
			status: 'present',
			markedBy: 'adm_rina',
		});
		expect(await attendance().summary(rina)).toMatchObject({ name: 'Rina Das', today: TODAY });

		const form = await service(app, LeaveRequestsService).form(rina, null);
		expect(form).toMatchObject({ employee: { id }, outcome: 'self' });
		const leaveKey = form.types.find((t) => t.given === 'kept' && !t.noticeDays)?.key;
		await attendance().askLeave(
			rina,
			LeaveAsk.parse({ leaveKey, from: '2026-11-23', to: '2026-11-23', reason: 'A wedding' }),
		);
		expect((await attendance().pending(owner)).map((d) => [d.employeeId, d.day])).toEqual([[id, '2026-11-23']]);
		await attendance().decide(owner, id, '2026-11-23', true);
		expect((await attendance().mine(rina, '2026-11')).map((d) => [d.day, d.status])).toEqual([
			[TODAY, 'present'],
			['2026-11-23', 'leave'],
		]);
	});

	it('is taken off again: the pages close, the days stay on the person, and the log says who did it', async () => {
		const linked = (await payroll().listEmployees(owner)).find((e) => e.name === 'Rina Das');
		const { id, version } = linked as { id: string; version: number };
		await payroll().updateEmployee(id, { ...person('Rina Das', null), version }, new Date(), owner);
		expect(await refusal(attendance().summary(rina))).toBe('attendance_no_employee');
		const days = await new MongoAttendanceDayRepository().month('2026-11', { employeeIds: [id] });
		expect(days.map((d) => d.status)).toEqual(['present', 'leave']);
		const log = await new MongoAuditLogRepository().list({
			action: 'payroll.employee.login',
			page: 1,
			pageSize: 10,
		});
		const mine = log.items.filter((row) => row.entityId === id);
		expect(mine).toHaveLength(2);
		expect(mine.map((row) => [row.actorUserId, row.diffs])).toEqual(
			expect.arrayContaining([
				[owner.userId, [{ field: 'userId', before: null, after: 'adm_rina' }]],
				[owner.userId, [{ field: 'userId', before: 'adm_rina', after: null }]],
			]),
		);
	});
});
