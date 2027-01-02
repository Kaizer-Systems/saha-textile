import { randomBytes } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	MongoAttendanceDayRepository,
	MongoAttendanceRepository,
	MongoCalendarDayRepository,
	MongoEmployeeRepository,
	MongoLocationRepository,
	MongoPayrollRulesRepository,
	MongoPenaltyMonthRepository,
	MongoWageNoticeRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	BiometricUploadWrite,
	type CalendarDayWrite,
	DayChangeWrite,
	EmployeeWrite,
	LeaveAsk,
	LeaveRequestWrite,
	PayrollRulesWrite,
	WageNoticeWrite,
} from '@saha-textile/contracts';
import { leaveStartFor } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { AttendanceCalendarsService } from '../src/payroll/attendance-calendars';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { LeaveRequestsService } from '../src/payroll/leave-requests';
import { PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { WageNoticesService } from '../src/payroll/wage-notices';
import { WorklistService } from '../src/payroll/worklist';
import { addStaff, bootOn, canRun, OWNER_ID, owner, principal, refusal, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';
import { oneStore } from './accuracy/one-store';
import { raceAtOnce } from '../../../scripts/test-support/race.mjs';

/**
 * Attendance, leave, the payroll rules, a minimum-wage notice, a new employee and opening leave accepted: each save and
 * its line in the edit log are one step, on the whole API and the replica set (`oneWithItsLine`). In a locked month the
 * day, the person's penalties and the month counted again are that one step too: whatever fails, nothing of it is left,
 * and two changes at the same moment are both counted.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_attendance_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-attendance-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_attendance_test';
const TODAY = '2026-12-02';
const NOVEMBER = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
/** A day absent without leave costs one day's pay more. */
const PENALTIES = {
	key: 'std',
	name: 'Standard',
	isDefault: true,
	rules: [
		{
			key: 'absent',
			name: 'Absent without leave',
			counts: { events: ['absent'] },
			steps: [{ count: 1, window: { kind: 'month' }, action: { kind: 'without_pay', days: 1 } }],
		},
	],
};
/** Said of a day that was marked once, or of one not kept yet (null). */
const said = (status: 'present' | 'absent', reason: string, version: number | null = 0) =>
	DayChangeWrite.parse({ status, leaveKey: null, inAt: null, outAt: null, reason, version });

describe.skipIf(!canRun())('attendance and its line in the edit log', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let rina: AuthenticatedPrincipal;
	let manager: AuthenticatedPrincipal;
	const ids = { rina: '', amit: '' };
	const attendance = () => service(app, AttendanceDaysService);
	const days = new MongoAttendanceDayRepository();
	const penalties = new MongoPenaltyMonthRepository();
	const person = (name: string, over: Record<string, unknown> = {}) =>
		EmployeeWrite.parse({
			name,
			locationId: storeId,
			joinedOn: '2026-04-01',
			ptState: '19',
			dateOfBirth: '1990-05-14',
			structure: { basic: 15_000 },
			...over,
		});
	/** Someone's row of November as it was locked and counted since, and what their penalties took. */
	const november = async (employeeId: string) => ({
		paidDays: (await new MongoAttendanceRepository().get('2026-11'))?.rows.find((r) => r.employeeId === employeeId)
			?.paidDays,
		withoutPay: (await penalties.get(employeeId, '2026-11'))?.taken?.withoutPay ?? 0,
	});

	beforeAll(async () => {
		// Bank accounts are sealed: a key of this run's own.
		vi.stubEnv('PAYROLL_PII_KEY', randomBytes(32).toString('base64'));
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${TODAY}T04:30:00.000Z`));
		({ storeId } = await oneStore(app, '2026-04-01'));
		rina = await addStaff(app, 'adm_rina', 'Rina Das', ['attendance.use'], [storeId]);
		manager = await addStaff(app, 'adm_mina', 'Mina Sen', ['attendance.index', 'attendance.approve'], [storeId]);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		await shutDown(app);
	});

	it('a version of the payroll rules', async () => {
		const rules = service(app, PayrollRulesService);
		const [builtIn] = (await rules.list()).slice(-1);
		const write = PayrollRulesWrite.parse({
			...builtIn,
			from: '2026-04-01',
			states: builtIn?.states.map((s) => ({
				...s,
				leaveTypes: leaveStartFor(s.stateCode) ?? [],
				penaltySets: [PENALTIES],
			})),
		});
		const { done, line } = await oneWithItsLine('payroll.rules.add', () => rules.add(write, owner));
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: done.id, metadata: { from: '2026-04-01' } });
		expect((await new MongoPayrollRulesRepository().list()).map((v) => v.id)).toEqual([done.id]);
		expect(await refusal(rules.add(write, owner))).toBe('payroll_rules_from_taken');
	});

	it('a new employee with a login of their own', async () => {
		const payroll = service(app, PayrollService);
		const { done, line } = await oneWithItsLine('payroll.employee.login', () =>
			payroll.createEmployee(person('Rina Das', { userId: 'adm_rina', machineId: '101' }), new Date(), owner),
		);
		expect(line).toMatchObject({
			entityId: done.id,
			diffs: [{ field: 'userId', before: null, after: 'adm_rina' }],
		});
		ids.rina = done.id;
		ids.amit = (await payroll.createEmployee(person('Amit Roy'), new Date(), owner)).id;
		expect((await new MongoEmployeeRepository().list()).map((e) => e.name)).toEqual(['Amit Roy', 'Rina Das']);
		// Who changed where the pay is sent: named in the save's own step, the account as the form masks it.
		const { version } = await payroll.updateEmployee(
			ids.amit,
			{ ...person('Amit Roy', { bankAccount: '50100012345678' }), version: 0 },
			new Date(),
			owner,
		);
		const moved = await oneWithItsLine('payroll.employee.details', () =>
			payroll.updateEmployee(
				ids.amit,
				{ ...person('Amit Roy', { bankAccount: '60200099994321', designation: 'Cashier' }), version },
				new Date(),
				owner,
			),
		);
		expect(moved.line).toMatchObject({ actorUserId: OWNER_ID, entityId: ids.amit, metadata: { name: 'Amit Roy' } });
		expect(moved.line.diffs).toEqual([
			{ field: 'designation', before: '', after: 'Cashier' },
			{ field: 'bankAccount', before: '••••5678', after: '••••4321' },
		]);
	});

	it('everyone marked for a day, one day changed, and the month locked with its penalties', async () => {
		const { done, line } = await oneWithItsLine('attendance.day.everyone', () =>
			attendance().markEveryone(owner, storeId, '2026-11-02', { status: 'present', reason: 'All here' }),
		);
		expect([done, line.metadata['marked']]).toEqual([{ marked: 2 }, 2]);
		for (const day of NOVEMBER)
			await attendance().markEveryone(owner, storeId, day, { status: 'present', reason: 'All here' });
		const changed = await oneWithItsLine('attendance.day.change', () =>
			attendance().change(owner, ids.amit, '2026-11-10', said('absent', 'Did not come')),
		);
		expect(changed.done).toMatchObject({ status: 'absent', version: 1 });
		const locked = await oneWithItsLine('attendance.month.lock', () => attendance().lock(owner, '2026-11'));
		expect(locked.done.rows).toHaveLength(2);
		// Amit: the day he was absent, and the day's pay it costs him.
		expect(await november(ids.amit)).toEqual({ paidDays: 28, withoutPay: 1 });
		expect(await november(ids.rina)).toEqual({ paidDays: 30, withoutPay: 0 });
	});

	it('a day of a locked month: the day, its penalty and the month counted again, or none of them', async () => {
		const absent = () => attendance().change(owner, ids.amit, '2026-11-11', said('absent', 'Did not come'));
		const before = await days.get(ids.amit, '2026-11-11');
		// The penalties' save fails, then the month's: the day stays as it was.
		for (const store of [MongoPenaltyMonthRepository, MongoAttendanceRepository]) {
			vi.spyOn(store.prototype, 'save').mockRejectedValueOnce(new Error('the disk is full'));
			await expect(absent()).rejects.toThrow('the disk is full');
			expect(await days.get(ids.amit, '2026-11-11')).toEqual(before);
			expect(await november(ids.amit)).toEqual({ paidDays: 28, withoutPay: 1 });
		}
		const { line } = await oneWithItsLine('attendance.day.change', absent);
		expect(line).toMatchObject({ entityId: `${ids.amit}_2026-11-11`, metadata: { afterLock: true } });
		expect(await november(ids.amit)).toEqual({ paidDays: 26, withoutPay: 2 });
	});

	it('two people’s days of one locked month changed at the same moment are both counted', async () => {
		await Promise.all([
			attendance().change(owner, ids.amit, '2026-11-12', said('absent', 'Did not come')),
			attendance().change(owner, ids.rina, '2026-11-12', said('absent', 'Did not come')),
		]);
		expect(await november(ids.amit)).toEqual({ paidDays: 24, withoutPay: 3 });
		expect(await november(ids.rina)).toEqual({ paidDays: 28, withoutPay: 1 });
	});

	it('a penalty put right in a locked month, and one asked for and approved', async () => {
		const cancelled = await oneWithItsLine('attendance.penalty.correct', () =>
			attendance().correctPenalty(owner, ids.rina, '2026-11', {
				kind: 'cancel',
				penaltyId: 'absent_2026-11-12',
				reason: 'Was ill, papers seen',
			}),
		);
		expect(cancelled.done.corrections).toMatchObject([{ status: 'applied' }]);
		expect(await november(ids.rina)).toEqual({ paidDays: 29, withoutPay: 0 });
		const asked = await oneWithItsLine('attendance.penalty.ask', () =>
			attendance().correctPenalty(manager, ids.amit, '2026-12', {
				kind: 'add',
				leaveKey: null,
				days: 1,
				reason: 'Left without a word',
			}),
		);
		const [correction] = asked.done.corrections;
		const approved = await oneWithItsLine('attendance.penalty.approve', () =>
			attendance().decidePenalty(owner, ids.amit, '2026-12', correction?.id ?? '', true),
		);
		expect(approved.done.corrections).toMatchObject([{ status: 'applied', decidedBy: OWNER_ID }]);
	});

	it('a day marked closed at the store and taken off again, once however often it is pressed', async () => {
		const closed: CalendarDayWrite = {
			kind: 'closed',
			locationIds: [storeId],
			reason: 'Stock-taking',
			paid: true,
		};
		const marks = new MongoCalendarDayRepository();
		await oneWithItsLine('attendance.calendar.closed', () => attendance().markDay(owner, '2026-12-20', closed));
		expect(await marks.get(storeId, '2026-12-20')).toMatchObject({ kind: 'closed', version: 0 });
		await oneWithItsLine('attendance.calendar.remove', () => attendance().unmarkDay(owner, storeId, '2026-12-20'));
		expect(await marks.get(storeId, '2026-12-20')).toBeNull();
		// In a locked month: a Sunday closed without pay takes a day's pay from everyone there. Taken off twice at the
		// same moment, the second finds no mark: the month is counted again once, and one line is left.
		await attendance().markDay(owner, '2026-11-15', { ...closed, paid: false });
		expect([await november(ids.amit), await november(ids.rina)]).toEqual([
			{ paidDays: 23, withoutPay: 3 },
			{ paidDays: 28, withoutPay: 0 },
		]);
		const lines = await AuditLogModel.countDocuments({ action: 'attendance.calendar.remove' });
		const off = () => attendance().unmarkDay(owner, storeId, '2026-11-15');
		const both = await Promise.allSettled([off(), off()]);
		expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(await AuditLogModel.countDocuments({ action: 'attendance.calendar.remove' })).toBe(lines + 1);
		expect([await november(ids.amit), await november(ids.rina)]).toEqual([
			{ paidDays: 24, withoutPay: 3 },
			{ paidDays: 29, withoutPay: 0 },
		]);
	});

	it('a change asked for on one’s own day, taken back, asked again and approved', async () => {
		const calendars = service(app, AttendanceCalendarsService);
		const ask = () => calendars.askMine(rina, '2026-12-01', said('present', 'Forgot to mark'));
		const asked = await oneWithItsLine('attendance.day.ask', ask);
		expect(asked.done).toMatchObject({ pending: { status: 'present', askedBy: 'adm_rina' } });
		const back = await oneWithItsLine('attendance.day.withdraw', () => calendars.withdrawMine(rina, '2026-12-01'));
		expect(back.done.pending).toBeNull();
		await ask();
		const { done } = await oneWithItsLine('attendance.day.approve', () =>
			attendance().decide(owner, ids.rina, '2026-12-01', true),
		);
		expect(done).toMatchObject({ status: 'present', changedBy: OWNER_ID, pending: null });
	});

	it('leave of several days: asked for, taken back, and given for someone else', async () => {
		const leave = service(app, LeaveRequestsService);
		const leaveKey = 'LOP';
		const write = LeaveRequestWrite.parse({
			leaveKey,
			days: ['2026-12-10', '2026-12-11'].map((day) => ({ day, part: 'full' })),
			reason: 'A wedding',
		});
		const waiting = async () =>
			(await days.range(ids.rina, '2026-12-10', '2026-12-11')).filter((d) => d.pending).map((d) => d.day);
		const asked = await oneWithItsLine('attendance.leave.ask', () => leave.askMine(rina, write));
		expect(asked.done).toHaveLength(2);
		expect(await waiting()).toEqual(['2026-12-10', '2026-12-11']);
		const back = await oneWithItsLine('attendance.leave.withdraw', () => leave.withdrawMine(rina, '2026-12-10'));
		expect(back.done).toEqual({ withdrawn: 2 });
		expect(await waiting()).toEqual([]);
		const given = await oneWithItsLine('attendance.leave.apply', () =>
			attendance().leaveForOther(
				owner,
				ids.amit,
				LeaveAsk.parse({ leaveKey, from: '2026-12-14', to: '2026-12-15', reason: 'A wedding' }),
			),
		);
		expect(given.done.map((d) => [d.day, d.status])).toEqual([
			['2026-12-14', 'leave'],
			['2026-12-15', 'leave'],
		]);
	});

	it('a leave of several days is answered whole: stopped after its first day, none of it is answered', async () => {
		const worklist = service(app, WorklistService);
		const asked = ['2026-12-21', '2026-12-22'];
		await service(app, LeaveRequestsService).askMine(
			rina,
			LeaveRequestWrite.parse({
				leaveKey: 'LOP',
				days: asked.map((day) => ({ day, part: 'full' })),
				reason: 'A journey',
			}),
		);
		const now = async () =>
			(await days.range(ids.rina, '2026-12-21', '2026-12-22')).map((d) => [d.day, d.status, !!d.pending]);
		const before = await now();
		expect(before.map(([day, , waits]) => [day, waits])).toEqual(asked.map((day) => [day, true]));
		const answer = () => worklist.answer(owner, `leave_asked:${ids.rina}_${asked[0]}`, true);
		const { save } = MongoAttendanceDayRepository.prototype;
		vi.spyOn(MongoAttendanceDayRepository.prototype, 'save')
			.mockImplementationOnce(function (this: MongoAttendanceDayRepository, ...day) {
				return save.apply(this, day);
			})
			.mockRejectedValueOnce(new Error('the server stopped'));
		const lines = () => AuditLogModel.countDocuments({ action: 'attendance.day.approve' });
		const had = await lines();
		await expect(answer()).rejects.toThrow('the server stopped');
		expect([await now(), await lines()]).toEqual([before, had]);
		expect(await answer()).toEqual({ done: true });
		expect([await now(), await lines()]).toEqual([asked.map((day) => [day, 'leave', false]), had + 2]);
		// Pressed again, there is nothing left to answer.
		expect(await refusal(answer())).toBe('attendance_nothing_waiting');
		expect(await lines()).toBe(had + 2);
	});

	it('a machine’s report: its days, the columns kept on the store and the line', async () => {
		const upload = BiometricUploadWrite.parse({
			locationId: storeId,
			month: '2026-12',
			fileName: 'December.csv',
			fileBase64: Buffer.from('Emp No,Date,In,Out\r\n101,02/12/2026,10:00,19:00', 'utf8').toString('base64'),
			columns: { machineId: 'Emp No', day: 'Date', firstIn: 'In', lastOut: 'Out' },
			confirm: true,
		});
		const { done } = await oneWithItsLine('attendance.biometric.upload', () =>
			attendance().biometric(owner, upload),
		);
		expect(done.marked).toBe(1);
		expect(await days.get(ids.rina, '2026-12-02')).toMatchObject({ via: 'biometric', version: 0 });
		expect((await new MongoLocationRepository().get(storeId))?.biometricColumns).toMatchObject({ day: 'Date' });
		// The store was saved by somebody else since it was read: the days are not marked either.
		vi.spyOn(MongoLocationRepository.prototype, 'save').mockRejectedValueOnce(new Error('saved meanwhile'));
		const next = {
			...upload,
			fileBase64: Buffer.from('Emp No,Date,In,Out\r\n101,01/12/2026,10:00,19:00').toString('base64'),
		};
		await expect(attendance().biometric(owner, { ...next, replaceHand: true })).rejects.toThrow('saved meanwhile');
		expect((await days.get(ids.rina, '2026-12-01'))?.via).not.toBe('biometric');
	});

	it('a minimum-wage notice, and opening leave accepted above its cap', async () => {
		const notices = service(app, WageNoticesService);
		const notice = WageNoticeWrite.parse({
			stateCode: '19',
			dated: '2026-11-20',
			number: '12/MW/2W-1/2026',
			from: '2026-11-01',
			levels: { unskilled: 10_400_00 },
		});
		const { line } = await oneWithItsLine('payroll.wage_notice.save', () => notices.save(notice, owner));
		expect(line).toMatchObject({ entityId: 'wn_19_2026-11-01', metadata: { before: null } });
		expect((await new MongoWageNoticeRepository().get('wn_19_2026-11-01'))?.number).toBe(notice.number);
		const accept = (key: string) =>
			service(app, WorklistService).answer(owner, `opening_leave_over_cap:${ids.amit}_${key}`, true);
		await oneWithItsLine('payroll.opening_leave.accept', () => accept('EL'));
		// Two more at the same moment: the second is added to the first, never put in its place.
		await Promise.all([accept('SL'), accept('CL')]);
		const amit = await new MongoEmployeeRepository().get(ids.amit);
		expect([...(amit?.openingLeaveAccepted ?? [])].sort()).toEqual(['CL', 'EL', 'SL']);
	});

	it('one’s own day, for somebody who may change other people’s: asked for once, and answered by somebody else', async () => {
		const employee = person('Mina Sen', { userId: 'adm_mina' });
		const { id: mina } = await service(app, PayrollService).createEmployee(employee, new Date(), owner);
		const editor = principal('adm_mina', ['attendance.index', 'attendance.edit', 'attendance.approve']);
		// Everyone marked for a day: the others at once and the editor's own asked for, all of it or nothing.
		const all = await oneWithItsLine('attendance.day.ask', () =>
			attendance().markEveryone(editor, storeId, TODAY, { status: 'present', reason: 'All here' }),
		);
		// Rina's day is the machine's already: Amit alone is marked.
		expect(all.done).toEqual({ marked: 1 });
		expect(all.line).toMatchObject({ entityId: `${mina}_${TODAY}`, metadata: { asked: 'present' } });
		expect(await days.get(ids.amit, TODAY)).toMatchObject({ status: 'present', changedBy: 'adm_mina' });
		expect(await days.get(mina, TODAY)).toMatchObject({ changedBy: null, pending: { askedBy: 'adm_mina' } });
		expect(await refusal(attendance().decide(editor, mina, TODAY, true))).toBe('attendance_own_request');

		// Asked for twice at the same moment: one request and one line.
		const day = '2026-12-01';
		const lines = () => AuditLogModel.countDocuments({ action: 'attendance.day.ask', entityId: `${mina}_${day}` });
		const ask = (status: 'present' | 'absent', version: number | null) =>
			attendance().change(editor, mina, day, said(status, 'Forgot to mark', version));
		const twice = await Promise.allSettled([ask('present', null), ask('present', null)]);
		expect(twice.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect([await lines(), (await days.get(mina, day))?.version]).toEqual([1, 0]);

		// Answered while it is asked for anew: whichever is saved first stands, and the other is refused.
		const beside = await Promise.allSettled([attendance().decide(owner, mina, day, true), ask('absent', 0)]);
		expect(beside.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		const answered = beside[0].status === 'fulfilled';
		expect(await days.get(mina, day)).toMatchObject(
			answered
				? { status: 'present', changedBy: OWNER_ID, pending: null, version: 1 }
				: { changedBy: null, pending: { status: 'absent' }, version: 1 },
		);
		expect(await lines()).toBe(answered ? 1 : 2);
	});

	it('a month locked while its days change: each day is in what was locked, or finds the month locked', async () => {
		const october = Array.from({ length: 31 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
		for (const day of october)
			await attendance().markEveryone(owner, storeId, day, { status: 'present', reason: 'All here' });
		// Changed and asked for after the lock has read the days, and before it has saved the month.
		let begun = () => {};
		const reading = new Promise<void>((resolve) => (begun = resolve));
		const asks = principal('adm_asks', ['attendance.index', 'accounts.post']);
		await addStaff(app, 'adm_asks', 'Asha Dey', ['attendance.index', 'accounts.post'], [storeId]);
		const leave = LeaveRequestWrite.parse({
			leaveKey: 'CL',
			days: [{ day: '2026-10-14', part: 'full' }],
			reason: 'A wedding',
		});
		const beside = [
			reading.then(() => attendance().change(owner, ids.amit, '2026-10-12', said('absent', 'Did not come'))),
			reading.then(() => attendance().change(asks, ids.rina, '2026-10-13', said('absent', 'Did not come'))),
			reading.then(() => service(app, LeaveRequestsService).askFor(asks, ids.rina, leave)),
		];
		const read = MongoAttendanceDayRepository.prototype.month;
		vi.spyOn(MongoAttendanceDayRepository.prototype, 'month').mockImplementationOnce(async function (
			this: MongoAttendanceDayRepository,
			...asked
		) {
			const found = await read.apply(this, asked);
			begun();
			await new Promise((resolve) => setTimeout(resolve, 300));
			return found;
		});
		const [locked, changed, ...asked] = await Promise.allSettled([attendance().lock(owner, '2026-10'), ...beside]);
		expect([locked.status, changed?.status]).toEqual(['fulfilled', 'fulfilled']);
		const refused = { status: 'rejected', reason: { response: { message: 'attendance_locked' } } };
		expect(asked).toMatchObject([refused, refused]);
		for (const day of ['2026-10-13', '2026-10-14']) expect((await days.get(ids.rina, day))?.pending).toBeNull();
		const row = async (employeeId: string) =>
			(await new MongoAttendanceRepository().get('2026-10'))?.rows.find((r) => r.employeeId === employeeId);
		// Amit: the day he was absent, and the day's pay it costs him.
		expect([(await row(ids.amit))?.paidDays, (await row(ids.rina))?.paidDays]).toEqual([29, 31]);

		// Locked twice at the same moment: one lock and one line.
		const september = Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`);
		for (const day of september)
			await attendance().markEveryone(owner, storeId, day, { status: 'present', reason: 'All here' });
		const twice = await raceAtOnce(2, () => attendance().lock(owner, '2026-09'));
		expect(twice.filter((one) => one.ok)).toHaveLength(1);
		const entry = { action: 'attendance.month.lock', entityId: '2026-09' };
		expect(await AuditLogModel.countDocuments(entry)).toBe(1);
	});
});
