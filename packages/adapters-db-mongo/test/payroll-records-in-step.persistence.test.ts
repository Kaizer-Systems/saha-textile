import {
	Attendance,
	AttendanceDay,
	CalendarDay,
	Employee,
	Location,
	PayrollRulesVersion,
	PayrollRun,
	PenaltyMonth,
	WageNotice,
} from '@saha-textile/contracts';
import { PAYROLL_RULES_2026, PAYROLL_SCHEMES_2026 } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { MongoLocationRepository } from '../src/repositories/location.repository';
import {
	MongoAttendanceDayRepository,
	MongoAttendanceRepository,
	MongoCalendarDayRepository,
	MongoEmployeeRepository,
	MongoPayrollRulesRepository,
	MongoPayrollRunRepository,
	MongoPenaltyMonthRepository,
	MongoWageNoticeRepository,
} from '../src/repositories/payroll.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { everything, ownDatabase } from './own-database';

/**
 * Payroll's records saved in a step: the step reads them as they stand in it, nobody else does before it is done, and
 * nothing of them is left when it is undone; saved over, the version read counts there as well:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/payroll-records-in-step.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('payroll’s records in a step (integration, rs0)', () => {
	ownDatabase('payroll_in_step');
	const at = '2026-12-02T06:00:00.000Z';
	const steps = new MongoTransactionManager();
	const [days, penalties, marks, months, runs, people, rules, notices, places] = [
		new MongoAttendanceDayRepository(),
		new MongoPenaltyMonthRepository(),
		new MongoCalendarDayRepository(),
		new MongoAttendanceRepository(),
		new MongoPayrollRunRepository(),
		new MongoEmployeeRepository(),
		new MongoPayrollRulesRepository(),
		new MongoWageNoticeRepository(),
		new MongoLocationRepository(),
	];
	const locationId = 'loc_hatibagan';
	const day = AttendanceDay.parse({
		id: 'emp_rina_2026-11-10',
		employeeId: 'emp_rina',
		day: '2026-11-10',
		locationId,
		status: 'present',
		pending: {
			status: 'absent',
			leaveKey: null,
			inAt: null,
			outAt: null,
			reason: 'Asked',
			askedBy: 'adm_mina',
			askedAt: at,
		},
	});
	const penalty = PenaltyMonth.parse({
		id: 'emp_rina_2026-11',
		employeeId: 'emp_rina',
		month: '2026-11',
		locationId,
	});
	const mark = CalendarDay.parse({
		id: `${locationId}_2026-11-15`,
		locationId,
		day: '2026-11-15',
		kind: 'closed',
		reason: 'Stock-taking',
		at,
	});
	const month = Attendance.parse({ month: '2026-11', daysInMonth: 30, rows: [], lockedAt: at });
	const run = PayrollRun.parse({
		id: 'run_2026-11',
		month: '2026-11',
		status: 'draft',
		rows: [],
		rulesFrom: '2026-04-01',
		version: 0,
		createdAt: at,
		updatedAt: at,
	});
	const rina = Employee.parse({
		id: 'emp_rina',
		name: 'Rina Das',
		locationId,
		joinedOn: '2026-04-01',
		ptState: '19',
		structure: { basic: 15_000 },
		version: 0,
		createdAt: at,
		updatedAt: at,
	});
	const version = PayrollRulesVersion.parse({
		...PAYROLL_RULES_2026,
		...PAYROLL_SCHEMES_2026,
		ptSlabs: [...PAYROLL_RULES_2026.ptSlabs],
		lwfMonths: [...PAYROLL_SCHEMES_2026.lwfMonths],
		from: '2026-11-01',
		id: 'prs_2026-11-01',
		createdAt: at,
	});
	const notice = WageNotice.parse({
		id: 'wn_19_2026-11-01',
		stateCode: '19',
		dated: '2026-11-20',
		number: '12/MW/2W-1/2026',
		from: '2026-11-01',
		levels: { unskilled: 10_400_00 },
		createdBy: null,
		createdAt: at,
	});
	const store = Location.parse({
		id: locationId,
		name: 'Hatibagan store',
		shortCode: 'HAT',
		stateCode: '19',
		createdAt: at,
		updatedAt: at,
	});
	/** Everything a step may ask these stores, the reads one after the other. */
	const seen = async (context?: { readonly [key: string]: unknown }) => [
		(await days.get('emp_rina', '2026-11-10'))?.version,
		(await days.month('2026-11', {})).length,
		(await days.pending(null)).length,
		(await days.range('emp_rina', '2026-11-01', '2026-11-30')).length,
		(await penalties.get('emp_rina', '2026-11'))?.version,
		(await penalties.range('emp_rina', '2026-04', '2026-11')).length,
		(await marks.get(locationId, '2026-11-15'))?.version,
		(await marks.month('2026-11')).length,
		(await months.get('2026-11', context))?.version,
		(await runs.get('2026-11', context))?.version,
	];
	/** Every row of the database, by collection; a collection without any is left out. */
	const kept = async () => Object.entries(await everything()).filter(([, rows]) => rows.length);
	const nothing = [undefined, 0, 0, 0, undefined, 0, undefined, 0, undefined, undefined];

	it('are seen in the step that saves them, by nobody else before it is done, and are gone with it when it is undone', async () => {
		const undone = steps.withTransaction(async (context) => {
			await days.save(day, null, context);
			await penalties.save(penalty, null, context);
			await marks.save(mark, null, context);
			await months.save(month, null, context);
			await runs.save(run, null, context);
			await people.insert(rina, context);
			await rules.insert(version, context);
			await notices.save(notice, context);
			await places.save(store, null, {}, context);
			expect(await seen(context)).toEqual([0, 1, 1, 1, 0, 1, 0, 1, 0, 0]);
			expect((await people.get('emp_rina', context))?.name).toBe('Rina Das');
			// A month and a run asked for without the step's context are read as they stand outside it.
			expect([await months.get('2026-11'), await runs.get('2026-11'), await places.get(locationId)]).toEqual([
				null,
				null,
				null,
			]);
			await days.save(day, 0, context);
			await penalties.save(penalty, 0, context);
			await marks.save(mark, 0, context);
			await places.save({ ...store, name: 'Hatibagan' }, at, {}, context);
			expect(await seen(context)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0, 0]);
			await marks.remove(locationId, '2026-11-15', context);
			expect(await marks.get(locationId, '2026-11-15')).toBeNull();
			throw new Error('undone');
		});
		await expect(undone).rejects.toThrow('undone');
		expect(await seen()).toEqual(nothing);
		expect(await kept()).toEqual([]);
	});

	it('saved over a version somebody else saved since, the step is refused and nothing of it stays', async () => {
		await days.save(day, null);
		await penalties.save(penalty, null);
		await marks.save(mark, null);
		const before = await kept();
		for (const [work, code] of [
			[(context) => days.save(day, 3, context), 'attendance_day_changed'],
			[(context) => days.save(day, null, context), 'attendance_day_changed'],
			[(context) => penalties.save(penalty, 3, context), 'penalty_month_changed'],
			[(context) => penalties.save(penalty, null, context), 'penalty_month_changed'],
			[(context) => marks.save(mark, 3, context), 'calendar_day_changed'],
			[(context) => marks.save(mark, null, context), 'calendar_day_changed'],
		] satisfies [Parameters<typeof steps.withTransaction>[0], string][])
			await expect(
				steps.withTransaction(async (context) => {
					await people.insert(rina, context);
					return work(context);
				}),
			).rejects.toThrow(code);
		expect(await kept()).toEqual(before);
	});
});
