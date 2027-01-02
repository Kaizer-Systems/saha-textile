import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Attendance, Employee, PayrollRun } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PayrollService } from '../src/payroll/payroll.service';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { dateRulesOver, refusedDay } from './date-rules-memory';
import { STEP } from './steps';

/** Payroll (accounts brief S): employees, attendance, and the monthly run approved, posted and paid. */

const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
const refusal = (code: string) => ({ response: { message: code } });
const clerk = { userId: 'adm_clerk', permissions: ['accounts.edit'] } as never;
/** Someone who approves, posts and pays payroll, and may lock the books. */
const ca = { userId: 'adm_ca', permissions: ['payroll.approve', 'payroll.post', 'accounts.lock'] } as never;

const employee = (id: string, name: string, each: number, over: Partial<Employee> = {}): Employee => ({
	name,
	code: '',
	designation: '',
	department: '',
	userId: null,
	locationId: 'loc_bar',
	joinedOn: '2025-04-01',
	leftOn: null,
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'new',
	dateOfBirth: '1990-05-01',
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: true,
	esiOn: true,
	structure: { basic: each, da: 0, hra: 0, special: each, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	id,
	createdAt: at,
	updatedAt: at,
	version: 0,
	...over,
});
/** The approved S5 picture: four people, half basic and half special allowance. */
const S5 = [
	employee('emp_meera', 'Meera', 16_000, { aadhaar: '123456789012', bankAccount: '50100012345678' }),
	employee('emp_priya', 'Priya', 9_000, { advanceDueINR: 5_000, advancePerMonthINR: 1_000 }),
	employee('emp_rahul', 'Rahul', 8_000, { locationId: 'loc_shop' }),
	employee('emp_sudip', 'Sudip', 27_500),
];

const lockedAttendance = (rows: Attendance['rows'], month = '2026-11'): Attendance => ({
	month,
	daysInMonth: 30,
	rows,
	lockedAt: at,
	lockedBy: 'adm_clerk',
	version: 1,
});
const S5_ATTENDANCE = lockedAttendance([
	{ employeeId: 'emp_meera', paidDays: 30, leaveTaken: 0, note: '' },
	{ employeeId: 'emp_priya', paidDays: 29, leaveTaken: 1, note: 'One day unpaid' },
	{ employeeId: 'emp_rahul', paidDays: 30, leaveTaken: 0, note: '' },
	{ employeeId: 'emp_sudip', paidDays: 30, leaveTaken: 0, note: '' },
	// Someone removed from the roll since: no pay for them.
	{ employeeId: 'emp_gone', paidDays: 30, leaveTaken: 0, note: '' },
]);

interface Options {
	employees?: Employee[];
	attendance?: Attendance[];
	runs?: PayrollRun[];
	chart?: { groups: { id: string; systemKey: string }[]; ledgers: Record<string, unknown>[] };
	employeeFails?: unknown;
	attendanceFails?: unknown;
	runFails?: unknown;
	/** F-20: the leave record's rows (the daily attendance service); none: the days employed alone. */
	leaveRecord?: Attendance['rows'];
	locations?: { id: string; stateCode: string }[];
	/** The API's own check of days; none: the service as built by hand, which judges no day. */
	dateRules?: boolean;
}

function build(options: Options = {}) {
	const people = new Map((options.employees ?? S5).map((e) => [e.id, e]));
	const employees = {
		list: async () => [...people.values()].sort((a, b) => a.name.localeCompare(b.name)),
		get: vi.fn(async (id: string) => people.get(id) ?? null),
		insert: vi.fn(async (e: Employee) => {
			if (options.employeeFails !== undefined) throw options.employeeFails;
			people.set(e.id, e);
		}),
		save: vi.fn(async (e: Employee, expectedVersion: number, _context?: unknown) => {
			if (options.employeeFails !== undefined) throw options.employeeFails;
			if (people.get(e.id)?.version !== expectedVersion) throw new Error('employee_changed');
			const saved = { ...e, version: expectedVersion + 1 };
			people.set(e.id, saved);
			return saved;
		}),
	};
	const months = new Map((options.attendance ?? []).map((a) => [a.month, a]));
	const attendance = {
		get: async (month: string) => months.get(month) ?? null,
		save: vi.fn(async (a: Attendance, expectedVersion: number | null) => {
			if (options.attendanceFails !== undefined) throw options.attendanceFails;
			const saved = { ...a, version: expectedVersion === null ? 0 : expectedVersion + 1 };
			months.set(a.month, saved);
			return saved;
		}),
	};
	const runStore = new Map((options.runs ?? []).map((r) => [r.month, r]));
	const runs = {
		list: async () => [...runStore.values()],
		get: async (month: string) => runStore.get(month) ?? null,
		save: vi.fn(async (r: PayrollRun, expectedVersion: number | null, _context?: unknown) => {
			if (options.runFails !== undefined) throw options.runFails;
			const saved = { ...r, version: expectedVersion === null ? 0 : expectedVersion + 1 };
			runStore.set(r.month, saved);
			return saved;
		}),
	};
	const chart = options.chart ?? {
		groups: [
			{ id: 'g_ind', systemKey: 'indirect_expenses' },
			{ id: 'g_cl', systemKey: 'current_liabilities' },
			{ id: 'g_dt', systemKey: 'duties_and_taxes' },
			{ id: 'g_prov', systemKey: 'provisions' },
			{ id: 'g_bank', systemKey: 'bank_accounts' },
		],
		ledgers: [
			// The bank the net pay leaves from: money is paid only from a bank or cash ledger.
			{ id: 'led_hdfc', groupId: 'g_bank', name: 'HDFC current account', roles: [], active: true },
			{ id: 'led_salaries', groupId: 'g_ind', name: 'Salaries and wages', roles: [] },
			{ id: 'led_tds', groupId: 'g_cl', name: 'TDS payable', roles: ['tds_payable'] },
			{ id: 'led_advance', groupId: 'g_ca', name: 'Staff advances', roles: ['staff_advance'] },
		],
	};
	let posted = 0;
	const ledger = {
		chart: async () => chart,
		addLedger: vi.fn(
			async (
				write: { name: string; groupId: string },
				_by: string | null,
				_roles: readonly string[] = [],
				_onceId: string | null = null,
			) => {
				const made = {
					id: `led_${write.name.toLowerCase().replace(/\W+/g, '_')}`,
					groupId: write.groupId,
					name: write.name,
					roles: [],
				};
				chart.ledgers.push(made);
				return made;
			},
		),
		post: vi.fn(async (_request: unknown, _context: unknown, _by: string | null) => ({ id: `jv_${++posted}` })),
		postingHold: async () => null,
	};
	const audit = { append: vi.fn(async (_line: unknown, _context?: unknown) => undefined) };
	const service = new PayrollService(
		employees as never,
		attendance as never,
		runs as never,
		ledger as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		audit as never,
		{
			forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
			usedBy: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
		} as never,
		{ list: async () => options.locations ?? [] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
		null,
		options.leaveRecord ? ({ fromLeaveRecord: vi.fn(async () => options.leaveRecord) } as never) : null,
		null,
		null,
		null,
		null,
		null,
		null,
		options.dateRules ? dateRulesOver() : null,
	);
	return { service, employees, attendance, runs, ledger, audit, people, runStore, chart };
}

describe('employees (S3): personal numbers shown masked unless the person may lock the books', () => {
	it('masks Aadhaar and bank numbers to their last four, an empty one staying empty', async () => {
		const { service, audit } = build();
		for (const who of [clerk, undefined]) {
			const list = await service.listEmployees(who);
			expect(list.find((e) => e.id === 'emp_meera')).toMatchObject({
				aadhaar: '••••9012',
				bankAccount: '••••5678',
				masked: true,
			});
			expect(list.find((e) => e.id === 'emp_priya')).toMatchObject({
				aadhaar: '',
				bankAccount: '',
				masked: true,
			});
		}
		expect(audit.append).not.toHaveBeenCalled();
	});

	it('shows them whole to someone who may lock the books, and logs each full view', async () => {
		const { service, audit } = build();
		const list = await service.listEmployees(ca);
		expect(list.find((e) => e.id === 'emp_meera')).toMatchObject({ aadhaar: '123456789012', masked: false });
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				actorUserId: 'adm_ca',
				action: 'payroll.employee.view_full',
				entityType: 'employee',
				entityId: null,
				retentionTier: 'financial_security',
				metadata: { count: 4 },
			}),
		);
		const one = build({ employees: [S5[0] as Employee] });
		await one.service.listEmployees(ca);
		expect(one.audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ entityId: 'emp_meera', metadata: { count: 1 } }),
		);
		// Nothing to see whole: nothing logged.
		const plain = build({ employees: [S5[1] as Employee] });
		expect((await plain.service.listEmployees(ca))[0]?.masked).toBe(false);
		expect(plain.audit.append).not.toHaveBeenCalled();
	});

	it('answers a second press with the employee who was added, their numbers hidden as in the list', async () => {
		const { service } = build({ employees: [S5[0] as Employee] });
		const [listed] = await service.listEmployees(undefined);
		expect(await service.added('emp_meera', undefined)).toEqual(listed);
		await expect(service.added('emp_gone', undefined)).rejects.toMatchObject({ status: 404 });
	});

	it('adds an employee, refusing personal numbers when the sealing key isn’t set', async () => {
		const { service, employees } = build({ employees: [] });
		const { id: _id, createdAt: _c, updatedAt: _u, version: _v, ...write } = S5[0] as Employee;
		const added = await service.createEmployee(write, now);
		expect(added).toMatchObject({ name: 'Meera', createdAt: at, updatedAt: at, version: 0 });
		expect(added.id).toMatch(/^emp_/);
		expect(employees.insert).toHaveBeenCalledWith(added, { session: 'tx' });
		expect((await service.createEmployee(write)).name).toBe('Meera');
		const refused = build({ employeeFails: new Error('payroll_pii_key_missing') }).service.createEmployee(write);
		await expect(refused).rejects.toBeInstanceOf(BadRequestException);
		await expect(refused).rejects.toMatchObject(refusal('payroll_pii_key_missing'));
	});

	it('keeps the person’s State as their work location’s, the one sent only for a location no longer listed (owner lock)', async () => {
		const { id: _id, createdAt: _c, updatedAt: _u, version: _v, ptState: _p, ...write } = S5[0] as Employee;
		const places = [{ id: 'loc_bar', stateCode: '16' }];
		const added = await build({ employees: [], locations: places }).service.createEmployee(write);
		expect(added.ptState).toBe('16');
		const away = await build({ employees: [] }).service.createEmployee({ ...write, ptState: '27' });
		expect(away.ptState).toBe('27');
		await expect(build({ employees: [] }).service.createEmployee(write)).rejects.toMatchObject(
			refusal('employee_state_unknown'),
		);
		// A change keeps the State the location gives, else the one already kept.
		const { id: _i, createdAt: _cc, updatedAt: _uu, ptState: _pp, ...edit } = S5[0] as Employee;
		const moved = await build({ locations: places }).service.updateEmployee('emp_meera', edit);
		expect(moved.ptState).toBe('16');
		const kept = await build().service.updateEmployee('emp_meera', edit);
		expect(kept.ptState).toBe('19');
	});

	it('keeps the stored number when its masked form comes back, and takes a new one', async () => {
		const { service, audit } = build();
		const { id: _id, createdAt: _c, updatedAt: _u, ...edit } = S5[0] as Employee;
		const kept = await service.updateEmployee(
			'emp_meera',
			{ ...edit, aadhaar: '••••9012', bankAccount: '••••5678', name: 'Meera Das' },
			now,
		);
		expect(kept).toMatchObject({
			name: 'Meera Das',
			aadhaar: '123456789012',
			bankAccount: '50100012345678',
			updatedAt: at,
			version: 1,
		});
		// The edit log names what changed, and nothing of a number that came back masked.
		const line = (diffs: object[], name: string, by: string | null) => [
			expect.objectContaining({ action: 'payroll.employee.details', actorUserId: by, metadata: { name }, diffs }),
			STEP,
		];
		const named = line([{ field: 'name', before: 'Meera', after: 'Meera Das' }], 'Meera Das', null);
		expect(audit.append.mock.calls).toEqual([named]);
		// Another bank account ending in the same four digits, and another Aadhaar number: both are named, neither whole.
		const office = { userId: 'adm_office', permissions: [] } as never;
		const sent = { ...edit, name: 'Meera Das', aadhaar: '999988887777', bankAccount: '60200099995678', version: 1 };
		const changed = await service.updateEmployee('emp_meera', sent, now, office);
		expect(changed.aadhaar).toBe('999988887777');
		const numbers = [
			{ field: 'aadhaar', before: '••••9012', after: '••••7777' },
			{ field: 'bankAccount', before: '••••5678', after: '••••5678' },
		];
		expect(audit.append.mock.calls).toEqual([named, line(numbers, 'Meera Das', 'adm_office')]);
	});

	it('refuses an employee who isn’t there and a stale change, and passes on other failures', async () => {
		const { id: _id, createdAt: _c, updatedAt: _u, ...edit } = S5[1] as Employee;
		const { service } = build();
		await expect(service.updateEmployee('emp_gone', edit)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.updateEmployee('emp_gone', edit)).rejects.toMatchObject(refusal('employee_not_found'));
		const stale = service.updateEmployee('emp_priya', { ...edit, version: 7 });
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		await expect(stale).rejects.toMatchObject(refusal('employee_changed'));
		await expect(
			build({ employeeFails: new Error('payroll_pii_key_missing') }).service.updateEmployee('emp_priya', edit),
		).rejects.toMatchObject(refusal('payroll_pii_key_missing'));
		const diskFull = new Error('disk full');
		await expect(build({ employeeFails: diskFull }).service.updateEmployee('emp_priya', edit)).rejects.toBe(
			diskFull,
		);
		const odd = { code: 'not an error' };
		await expect(build({ employeeFails: odd }).service.updateEmployee('emp_priya', edit)).rejects.toBe(odd);
	});
});

describe('attendance (S8)', () => {
	it('starts a month not yet saved from each person’s days employed, never full days for a joiner or leaver (F-20)', async () => {
		const { service } = build({
			employees: [
				...S5.slice(0, 2),
				employee('emp_new', 'Joined in December', 9_000, { joinedOn: '2026-12-01' }),
				employee('emp_left', 'Left in October', 9_000, { leftOn: '2026-10-31' }),
				employee('emp_leaving', 'Leaving in November', 9_000, { leftOn: '2026-11-15' }),
			],
		});
		expect(await service.getAttendance('2026-11')).toEqual({
			month: '2026-11',
			daysInMonth: 30,
			rows: [
				// Left on the 15th: fifteen days, not thirty (audit 2 C-09 paid a leaver the whole month).
				{ employeeId: 'emp_leaving', paidDays: 15, leaveTaken: 0, note: '' },
				{ employeeId: 'emp_meera', paidDays: 30, leaveTaken: 0, note: '' },
				{ employeeId: 'emp_priya', paidDays: 30, leaveTaken: 0, note: '' },
			],
			lockedAt: null,
			lockedBy: null,
			version: 0,
		});
		const saved = build({ attendance: [S5_ATTENDANCE] });
		expect(await saved.service.getAttendance('2026-11')).toBe(S5_ATTENDANCE);
	});

	it('starts from the leave record when daily attendance is kept: leave without pay off, paid leave as leave (F-20)', async () => {
		const leaveRecord = [
			{ employeeId: 'emp_meera', paidDays: 28, leaveTaken: 3, note: 'EL 1 · LOP 2' },
			{ employeeId: 'emp_priya', paidDays: 30, leaveTaken: 0, note: '' },
		];
		const { service } = build({ leaveRecord });
		expect((await service.getAttendance('2026-11')).rows).toEqual(leaveRecord);
	});

	it('refuses paid days or an extra day outside the days employed, naming the row and the dates (F-20)', async () => {
		const people = [
			...S5.slice(0, 1),
			employee('emp_leaving', 'Leaving', 9_000, { leftOn: '2026-11-15' }),
			employee('emp_joining', 'Joining', 9_000, { joinedOn: '2026-11-23' }),
		];
		const row = (employeeId: string, paidDays: number, extra: string[] = []) => ({
			employeeId,
			paidDays,
			leaveTaken: 0,
			note: '',
			...(extra.length
				? {
						extraDays: extra.map((day) => ({
							day,
							reason: 'Sale',
							pay: { kind: 'multiple', times: 1 },
							share: 1,
						})),
					}
				: {}),
		});
		const save = (rows: unknown[]) =>
			build({ employees: people })
				.service.saveAttendance('2026-11', { rows, lock: false, version: 0 } as never, clerk)
				.catch((e: { response: unknown }) => e.response);
		expect(await save([row('emp_meera', 30), row('emp_leaving', 16)])).toMatchObject({
			message: 'attendance_days_outside_employment',
			issues: [
				{
					path: 'rows.1.paidDays',
					code: 'attendance_days_outside_employment',
					params: { days: 15, joinedOn: '2025-04-01', leftOn: '2026-11-15' },
				},
			],
		});
		expect(await save([row('emp_joining', 9)])).toMatchObject({
			issues: [{ path: 'rows.0.paidDays', params: { days: 8, joinedOn: '2026-11-23', leftOn: '' } }],
		});
		// An extra working day before joining is outside employment too; one inside it, or someone unknown, is not refused.
		expect(await save([row('emp_joining', 8, ['2026-11-22'])])).toMatchObject({
			message: 'attendance_days_outside_employment',
		});
		expect(
			await save([row('emp_joining', 8, ['2026-11-29']), row('emp_leaving', 15), row('emp_gone', 30)]),
		).toMatchObject({
			month: '2026-11',
			lockedAt: null,
		});
	});

	describe('takes the days of its own month only, up to today (date rules)', () => {
		/** Thu 10 Dec 2026, 11:00 in India. */
		const DEC_10 = new Date('2026-12-10T05:30:00.000Z');
		const DOUBLE = { reason: 'Puja sale', pay: { kind: 'multiple' as const, times: 2 }, share: 1 };
		const row = (employeeId: string, days: string[] = [], paidDays = 20) => ({
			employeeId,
			paidDays,
			leaveTaken: 0,
			note: '',
			extraDays: days.map((day) => ({ day, ...DOUBLE })),
		});
		const sheet = (month: string, rows: Attendance['rows']): Attendance => ({
			month,
			daysInMonth: 30,
			rows,
			lockedAt: null,
			lockedBy: null,
			version: 0,
		});
		const saving = (kept: Attendance[] = []) => {
			const { service, attendance } = build({ dateRules: true, attendance: kept });
			const save = (month: string, rows: Attendance['rows'], now = DEC_10) =>
				refusedDay(service.saveAttendance(month, { rows, lock: false, version: 0 }, clerk, now));
			return { save, attendance };
		};

		it('an extra day of another month, or one still to come, is refused and nothing is saved', async () => {
			const { save, attendance } = saving();
			expect(await save('2026-11', [row('emp_priya'), row('emp_meera', ['2026-11-08', '2026-09-20'])])).toEqual({
				code: 'date_before_event',
				path: 'rows.1.extraDays.1.day',
				field: 'attendance.extraDay',
				sent: '2026-09-20',
				first: '2026-11-01',
				last: '2026-11-30',
			});
			expect(await save('2026-11', [row('emp_meera', ['2026-12-06'])])).toMatchObject({
				code: 'date_after_event',
				last: '2026-11-30',
			});
			expect(await save('2026-12', [row('emp_meera', ['2026-12-13'], 10)])).toMatchObject({
				code: 'date_after_today',
				first: '2026-12-01',
				last: '2026-12-10',
			});
			expect(attendance.save).not.toHaveBeenCalled();
			// A day with two rules of pay stands twice, and two people worked the same day.
			const worked = [row('emp_meera', ['2026-12-06', '2026-12-06'], 10), row('emp_priya', ['2026-12-06'], 10)];
			expect(await save('2026-12', worked)).toBe('taken');
			expect(attendance.save.mock.calls[0]?.[0].rows).toEqual(worked);
		});

		it('a month still to come has no sheet, by India’s day', async () => {
			const { save } = saving();
			expect(await save('2027-01', [row('emp_meera', [], 0)])).toEqual({
				code: 'date_after_today',
				path: 'month',
				field: 'attendance.month',
				sent: '2027-01',
				first: undefined,
				last: '2026-12',
			});
			// 00:10 on 1 January in India, still December in UTC.
			expect(await save('2027-01', [row('emp_meera', [], 0)], new Date('2026-12-31T18:40:00.000Z'))).toBe(
				'taken',
			);
		});

		it('what a saved sheet already holds stays: it is put right without being judged again', async () => {
			const kept = [
				sheet('2026-11', [row('emp_meera', ['2026-09-20'])]),
				sheet('2027-05', [{ ...row('emp_meera', [], 0), extraDays: undefined }]),
			];
			expect(await saving(kept).save('2026-11', [row('emp_meera', ['2026-09-20'], 19)])).toBe('taken');
			expect(await saving(kept).save('2027-05', [row('emp_meera', [], 0)])).toBe('taken');
			// Another day of that kind, or the same one for somebody else, is new.
			expect(await saving(kept).save('2026-11', [row('emp_meera', ['2026-09-20', '2026-09-27'])])).toMatchObject({
				path: 'rows.0.extraDays.1.day',
				sent: '2026-09-27',
			});
			expect(await saving(kept).save('2026-11', [row('emp_priya', ['2026-09-20'])])).toMatchObject({
				path: 'rows.0.extraDays.0.day',
				sent: '2026-09-20',
			});
		});
	});

	it('refuses the first lock, and says which rows differ from the leave record when a locked month is put right (F-20)', async () => {
		const leaveRecord = [
			{ employeeId: 'emp_meera', paidDays: 28, leaveTaken: 2, note: 'LOP 2' },
			{ employeeId: 'emp_priya', paidDays: 30, leaveTaken: 0, note: '' },
		];
		const rows = [
			{ employeeId: 'emp_meera', paidDays: 30, leaveTaken: 0, note: '' },
			{ employeeId: 'emp_priya', paidDays: 30, leaveTaken: 0, note: '' },
			// Someone no longer on the roll: the leave record gives them nothing.
			{ employeeId: 'emp_rahul', paidDays: 0, leaveTaken: 1, note: '' },
		];
		const open = await build({ leaveRecord }).service.saveAttendance(
			'2026-11',
			{ rows, lock: false, version: 0 },
			clerk,
		);
		expect(open).not.toHaveProperty('leaveDifferences');
		// The sheet never takes the first lock (the daily attendance's, with its checks): nothing is saved.
		const unlocked = build({ leaveRecord });
		await expect(
			unlocked.service.saveAttendance('2026-11', { rows, lock: true, version: 0 }, clerk),
		).rejects.toMatchObject(refusal('attendance_lock_on_days'));
		expect(unlocked.attendance.save).not.toHaveBeenCalled();
		// A month the daily attendance locked, put right by someone who may change days: the answer says what differs.
		const editor = { userId: 'adm_hr', permissions: ['payroll.edit', 'attendance.edit'] } as never;
		const { service, attendance } = build({ leaveRecord, attendance: [lockedAttendance(rows)] });
		const locked = await service.saveAttendance('2026-11', { rows, lock: false, version: 1 }, editor);
		expect(locked.leaveDifferences).toEqual([
			{ employeeId: 'emp_meera', paidDays: 30, expectedPaidDays: 28, leaveTaken: 0, expectedLeaveTaken: 2 },
			{ employeeId: 'emp_rahul', paidDays: 0, expectedPaidDays: 0, leaveTaken: 1, expectedLeaveTaken: 0 },
		]);
		// The differences are the answer only, never kept with the month.
		expect(attendance.save.mock.calls.at(-1)?.[0]).not.toHaveProperty('leaveDifferences');
	});

	it('saves it first, then over its version, and never takes the first lock', async () => {
		const { service, attendance } = build();
		const rows = [{ employeeId: 'emp_meera', paidDays: 30, leaveTaken: 0, note: '' }];
		const first = await service.saveAttendance('2026-11', { rows, lock: false, version: 0 }, clerk);
		expect(attendance.save).toHaveBeenLastCalledWith(
			expect.objectContaining({ lockedAt: null, lockedBy: null, version: 0 }),
			null,
		);
		expect(first.version).toBe(0);
		const again = await service.saveAttendance('2026-11', { rows, lock: false, version: 0 }, clerk);
		expect(attendance.save).toHaveBeenLastCalledWith(expect.anything(), 0);
		expect(again).toMatchObject({ lockedAt: null, lockedBy: null, daysInMonth: 30, version: 1 });
		// Locking is the daily attendance's: asked for here it is refused, whoever asks, and nothing more is saved.
		for (const who of [clerk, undefined])
			await expect(
				service.saveAttendance('2026-11', { rows, lock: true, version: 1 }, who),
			).rejects.toMatchObject(refusal('attendance_lock_on_days'));
		expect(attendance.save).toHaveBeenCalledTimes(2);
	});

	it('puts a locked month right only with “Edit attendance” while its run is a draft, and keeps it locked (AT-D2, F-20)', async () => {
		const editor = { userId: 'adm_hr', permissions: ['accounts.edit', 'attendance.edit'] } as never;
		const rows = [{ employeeId: 'emp_meera', paidDays: 29, leaveTaken: 1, note: 'LOP 1' }];
		const write = { rows, lock: false, version: 1 };
		const put = await build({ attendance: [S5_ATTENDANCE] }).service.saveAttendance('2026-11', write, editor);
		expect(put).toMatchObject({ lockedAt: at, lockedBy: 'adm_clerk', rows });
		expect(put.leaveDifferences).toEqual([
			{ employeeId: 'emp_meera', paidDays: 29, expectedPaidDays: 30, leaveTaken: 1, expectedLeaveTaken: 0 },
		]);
		const draft = { month: '2026-11', status: 'draft' } as PayrollRun;
		expect(
			(
				await build({ attendance: [S5_ATTENDANCE], runs: [draft] }).service.saveAttendance(
					'2026-11',
					write,
					editor,
				)
			).lockedAt,
		).toBe(at);
		const approved = { month: '2026-11', status: 'approved' } as PayrollRun;
		await expect(
			build({ attendance: [S5_ATTENDANCE], runs: [approved] }).service.saveAttendance('2026-11', write, editor),
		).rejects.toMatchObject(refusal('attendance_run_not_draft'));
	});

	it('refuses a locked month, a stale version and more days than the month has', async () => {
		await expect(
			build({ attendance: [S5_ATTENDANCE] }).service.saveAttendance(
				'2026-11',
				{ rows: [], lock: false, version: 1 },
				clerk,
			),
		).rejects.toMatchObject(refusal('attendance_locked'));
		const open = { ...S5_ATTENDANCE, lockedAt: null, lockedBy: null };
		const stale = build({ attendance: [open] }).service.saveAttendance(
			'2026-11',
			{ rows: [], lock: false, version: 0 },
			clerk,
		);
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		await expect(stale).rejects.toMatchObject(refusal('attendance_changed'));
		await expect(
			build().service.saveAttendance(
				'2026-11',
				{ rows: [{ employeeId: 'emp_meera', paidDays: 31, leaveTaken: 0, note: '' }], lock: false, version: 0 },
				clerk,
			),
		).rejects.toMatchObject(refusal('attendance_days_over'));
	});

	it('says someone saved first when the store says so, and passes on other failures', async () => {
		const write = { rows: [], lock: false, version: 0 };
		await expect(
			build({ attendanceFails: new Error('attendance_changed') }).service.saveAttendance('2026-11', write, clerk),
		).rejects.toBeInstanceOf(ConflictException);
		const diskFull = new Error('disk full');
		await expect(build({ attendanceFails: diskFull }).service.saveAttendance('2026-11', write, clerk)).rejects.toBe(
			diskFull,
		);
		const odd = { code: 'not an error' };
		await expect(build({ attendanceFails: odd }).service.saveAttendance('2026-11', write, clerk)).rejects.toBe(odd);
	});
});

describe('the monthly run (S5)', () => {
	const netOf = (run: PayrollRun) => Object.fromEntries(run.rows.map((r) => [r.name, r.netPaise]));

	it('checks the locked days again against leaving dates entered after the lock, and holds approval until put right (F-20)', async () => {
		const people = [
			...S5,
			employee('emp_left', 'Left on the 15th', 9_000, { leftOn: '2026-11-15' }),
			employee('emp_joined', 'Joined on the 23rd', 9_000, { joinedOn: '2026-11-23' }),
		];
		const extra = { day: '2026-11-20', reason: 'Sale', pay: { kind: 'multiple', times: 1 }, share: 1 } as never;
		const attendance = lockedAttendance([
			...S5_ATTENDANCE.rows,
			{ employeeId: 'emp_left', paidDays: 30, leaveTaken: 0, note: '' },
			{ employeeId: 'emp_joined', paidDays: 8, leaveTaken: 0, note: '', extraDays: [extra] },
		]);
		const { service } = build({ employees: people, attendance: [attendance] });
		const run = await service.prepare('2026-11', now);
		expect(run.paidBeyondEmployment).toEqual(['emp_left', 'emp_joined']);
		const approve = { to: 'approved', version: 0, bankLedgerId: null, paidOn: null } as const;
		await expect(service.step('2026-11', approve, ca, now)).rejects.toMatchObject(
			refusal('payroll_paid_beyond_employment'),
		);
		expect(
			(await build({ attendance: [S5_ATTENDANCE] }).service.prepare('2026-11', now)).paidBeyondEmployment,
		).toEqual([]);
	});

	it('pays the approved picture from the locked attendance: Meera ₹30,050, Priya ₹15,095, Rahul ₹14,790, Sudip ₹53,000', async () => {
		const { service } = build({ attendance: [S5_ATTENDANCE] });
		const run = await service.prepare('2026-11', now);
		expect(netOf(run)).toEqual({ Meera: 3_005_000, Priya: 1_509_500, Rahul: 1_479_000, Sudip: 5_300_000 });
		expect(run.rows.find((r) => r.name === 'Priya')).toMatchObject({
			paidDays: 29,
			grossPaise: 1_740_000,
			advancePaise: 100_000,
		});
		expect(run).toMatchObject({
			month: '2026-11',
			status: 'draft',
			rulesFrom: '2026-04-01',
			createdAt: at,
			version: 0,
		});
		expect(run.id).toMatch(/^pay_/);
		expect((await service.listRuns()).map((r) => r.id)).toEqual([run.id]);
		expect(await service.getRun('2026-11')).toMatchObject({ id: run.id });
		expect(await service.getRun('2026-10')).toBeNull();
	});

	it('takes TDS by each person’s regime on the year (earlier pay, this month, the months left), and recovers no more advance than is still due', async () => {
		const big = { basic: 150_000, da: 0, hra: 0, special: 50_000, conveyance: 0, other: 0 };
		// Brief 25 TX1: ₹14 lakh paid (and ₹50,000 deducted) before these books, then ₹2 lakh a month to March.
		const before = {
			year: '2026-27',
			regime: 'new' as const,
			chosenOn: null,
			rentMonthlyINR: 0,
			metroCity: false,
			s80cINR: 0,
			s80dINR: 0,
			homeLoanInterestINR: 0,
			previousSalaryINR: 1_400_000,
			previousTdsINR: 50_000,
			proof: { rent: false, s80c: false, s80d: false, homeLoan: false },
		};
		const { service } = build({
			employees: [
				employee('emp_new', 'New regime', 0, { structure: big, taxDeclarations: [before] }),
				employee('emp_old', 'Old regime', 0, { structure: big, taxRegime: 'old' }),
				employee('emp_owing', 'Owing a little', 9_000, { advanceDueINR: 300, advancePerMonthINR: 1_000 }),
			],
			attendance: [
				lockedAttendance([
					{ employeeId: 'emp_new', paidDays: 30, leaveTaken: 0, note: '' },
					{ employeeId: 'emp_old', paidDays: 30, leaveTaken: 0, note: '' },
					{ employeeId: 'emp_owing', paidDays: 30, leaveTaken: 0, note: '' },
				]),
			],
		});
		const run = await service.prepare('2026-11');
		const of = (name: string) => run.rows.find((r) => r.name === name);
		// New: ₹24 lakh − ₹75,000 = ₹23,25,000 taxable → ₹2,81,250 + 4% cess = ₹2,92,500; less ₹50,000 over 5 months.
		expect(of('New regime')?.tax).toMatchObject({
			regime: 'new',
			yearSalaryPaise: 2_400_000_00,
			taxablePaise: 2_325_000_00,
			yearTaxPaise: 292_500_00,
			deductedBeforePaise: 50_000_00,
			monthsLeft: 5,
		});
		expect(of('New regime')?.tdsPaise).toBe(48_500_00);
		// Old: ₹10 lakh − ₹50,000 − PT ₹1,000 − own PF ₹9,000 (80C) = ₹9,40,000 → ₹1,00,500 + cess = ₹1,04,520; over 5.
		expect(of('Old regime')?.tax).toMatchObject({
			regime: 'old',
			taxablePaise: 940_000_00,
			yearTaxPaise: 104_520_00,
		});
		expect(of('Old regime')?.tdsPaise).toBe(20_904_00);
		expect(of('Owing a little')?.advancePaise).toBe(30_000);
	});

	it('works a draft out again keeping its id and day, and refuses an approved run or unlocked attendance', async () => {
		const draft = {
			id: 'pay_nov',
			month: '2026-11',
			status: 'draft',
			rows: [],
			rulesFrom: '2026-04-01',
			voucherId: null,
			payVoucherId: null,
			approvedBy: null,
			approvedAt: null,
			createdAt: '2026-11-30T06:00:00.000Z',
			updatedAt: '2026-11-30T06:00:00.000Z',
			version: 2,
		} as PayrollRun;
		const { service, runs } = build({ attendance: [S5_ATTENDANCE], runs: [draft] });
		const again = await service.prepare('2026-11', now);
		expect(runs.save).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'pay_nov', createdAt: '2026-11-30T06:00:00.000Z', updatedAt: at }),
			2,
			undefined,
		);
		expect(again.version).toBe(3);
		await expect(
			build({ attendance: [S5_ATTENDANCE], runs: [{ ...draft, status: 'approved' }] }).service.prepare('2026-11'),
		).rejects.toMatchObject(refusal('payroll_run_approved'));
		await expect(build().service.prepare('2026-11')).rejects.toMatchObject(
			refusal('payroll_attendance_not_locked'),
		);
		await expect(
			build({ attendance: [{ ...S5_ATTENDANCE, lockedAt: null }] }).service.prepare('2026-11'),
		).rejects.toMatchObject(refusal('payroll_attendance_not_locked'));
	});

	it('says someone saved first when the run store says so, and passes on other failures', async () => {
		const conflict = build({ attendance: [S5_ATTENDANCE], runFails: new Error('payroll_run_changed') });
		await expect(conflict.service.prepare('2026-11')).rejects.toBeInstanceOf(ConflictException);
		const diskFull = new Error('disk full');
		await expect(
			build({ attendance: [S5_ATTENDANCE], runFails: diskFull }).service.prepare('2026-11'),
		).rejects.toBe(diskFull);
		const odd = { code: 'not an error' };
		await expect(build({ attendance: [S5_ATTENDANCE], runFails: odd }).service.prepare('2026-11')).rejects.toBe(
			odd,
		);
	});
});

type Built = ReturnType<typeof build>;
/** A person's record saved again with something changed, as its form saves it. */
const change = (built: Built, id: string, over: Partial<Employee>) => {
	const e = built.people.get(id) as Employee;
	return built.employees.save({ ...e, ...over }, e.version);
};

describe('approving, posting and paying the run (S5)', () => {
	const prepared = async (options: Options = {}) => {
		const built = build({ attendance: [S5_ATTENDANCE], ...options });
		const run = await built.service.prepare('2026-11', now);
		return { ...built, run };
	};

	it('approves a draft only by someone who may lock the books, over the version read', async () => {
		const { service } = await prepared();
		await expect(
			service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, clerk),
		).rejects.toMatchObject(refusal('payroll_approver_only'));
		await expect(
			service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, undefined),
		).rejects.toMatchObject(refusal('payroll_approver_only'));
		const stale = service.step('2026-11', { to: 'approved', version: 9, bankLedgerId: null, paidOn: null }, ca);
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		const approved = await service.step(
			'2026-11',
			{ to: 'approved', version: 0, bankLedgerId: null, paidOn: null },
			ca,
			now,
		);
		expect(approved).toMatchObject({ status: 'approved', approvedBy: 'adm_ca', approvedAt: at, version: 1 });
		await expect(
			service.step('2026-11', { to: 'approved', version: 1, bankLedgerId: null, paidOn: null }, ca),
		).rejects.toMatchObject(refusal('payroll_wrong_step'));
		const missing = service.step('2026-10', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca);
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('payroll_run_not_found'));
	});

	it.each([
		[
			'paid days lowered on the sheet',
			({ service }: Built) =>
				service.saveAttendance(
					'2026-11',
					{
						rows: S5_ATTENDANCE.rows.map((r) =>
							r.employeeId === 'emp_meera' ? { ...r, paidDays: 10 } : r,
						),
						lock: false,
						version: S5_ATTENDANCE.version,
					},
					{ userId: 'adm_clerk', permissions: ['attendance.edit'] } as never,
				),
			['Meera'],
		],
		['a leaving date', (b: Built) => change(b, 'emp_sudip', { leftOn: '2026-11-05' }), ['Sudip']],
		[
			'a salary lowered',
			(b: Built) =>
				change(b, 'emp_rahul', {
					structure: { basic: 7_000, da: 0, hra: 0, special: 7_000, conveyance: 0, other: 0 },
				}),
			['Rahul'],
		],
		[
			'an advance given',
			(b: Built) => change(b, 'emp_meera', { advanceDueINR: 2_000, advancePerMonthINR: 500 }),
			['Meera'],
		],
		['a tax declaration', (b: Built) => change(b, 'emp_sudip', { taxRegime: 'old' }), ['Sudip']],
		['a scheme ticked off for one person', (b: Built) => change(b, 'emp_priya', { pfOn: false }), ['Priya']],
	] as [string, (built: Built) => unknown, string[]][])(
		'refuses a draft prepared before %s, names who it changes, and approves it once prepared again',
		async (_, changed, names) => {
			const built = await prepared();
			const { service } = built;
			expect((await service.getRun('2026-11'))?.outOfDate).toBeNull();
			await changed(built);
			expect((await service.getRun('2026-11'))?.outOfDate?.map((c) => c.name)).toEqual(names);
			const refused = service.step(
				'2026-11',
				{ to: 'approved', version: 0, bankLedgerId: null, paidOn: null },
				ca,
			);
			await expect(refused).rejects.toBeInstanceOf(ConflictException);
			await expect(refused).rejects.toMatchObject(refusal('payroll_prepare_again'));
			const again = await service.prepare('2026-11', now);
			expect((await service.getRun('2026-11'))?.outOfDate).toBeNull();
			const approve = service.step(
				'2026-11',
				{ to: 'approved', version: again.version, bankLedgerId: null, paidOn: null },
				ca,
				now,
			);
			// A leaving date leaves the locked sheet paying days not worked: that is put right on the sheet first.
			if (names[0] === 'Sudip' && again.paidBeyondEmployment?.length)
				await expect(approve).rejects.toMatchObject(refusal('payroll_paid_beyond_employment'));
			else await expect(approve).resolves.toMatchObject({ status: 'approved' });
		},
	);

	it('a change that moves no figure leaves the draft right, and an approved run is never called out of date', async () => {
		const built = await prepared();
		await change(built, 'emp_meera', { uan: '100200300400', department: 'Sarees' });
		expect((await built.service.getRun('2026-11'))?.outOfDate).toBeNull();
		await built.service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca, now);
		await change(built, 'emp_sudip', { leftOn: '2026-11-05' });
		expect((await built.service.getRun('2026-11'))?.outOfDate).toBeNull();
		expect(await built.service.getRun('2026-10')).toBeNull();
	});

	it('attendance put right at the same moment as the approval: one of the two is refused, never both kept', async () => {
		const { service, attendance, runStore } = await prepared();
		// The sheet is saved by someone else between the comparison and the approval's own save of it.
		attendance.save.mockRejectedValueOnce(new Error('attendance_changed'));
		await expect(
			service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca, now),
		).rejects.toMatchObject(refusal('payroll_prepare_again'));
		expect(runStore.get('2026-11')?.status).toBe('draft');
		// The approval saves the sheet over the version it compared, so a later save finds it moved on.
		await service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca, now);
		expect(attendance.save).toHaveBeenLastCalledWith(S5_ATTENDANCE, S5_ATTENDANCE.version, { session: 'tx' });
	});

	it('posts a month from its last day in India on, never dated a day to come', async () => {
		const { service, ledger, runStore } = await prepared();
		await service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca, now);
		const post = (at: string) =>
			service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, ca, new Date(at));
		// Half past eleven at night on the 29th in India.
		await expect(post('2026-11-29T18:00:00.000Z')).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'payroll_month_not_over', params: { month: '2026-11' } }] },
		});
		expect([ledger.post.mock.calls.length, runStore.get('2026-11')?.status]).toEqual([0, 'approved']);
		// One minute past midnight on the 30th, though it is still the 29th in London.
		expect(await post('2026-11-29T18:31:00.000Z')).toMatchObject({ status: 'posted' });
		expect(ledger.post).toHaveBeenCalledWith(
			expect.objectContaining({ date: '2026-11-30' }),
			expect.anything(),
			'adm_ca',
		);
	});

	it('posts one journal per location, making the payroll ledgers it lacks, and takes recovered advances off what is due', async () => {
		const { service, ledger, people, run } = await prepared();
		await expect(
			service.step('2026-11', { to: 'posted', version: 0, bankLedgerId: null, paidOn: null }, ca),
		).rejects.toMatchObject(refusal('payroll_wrong_step'));
		await service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca, now);
		const posted = await service.step(
			'2026-11',
			{ to: 'posted', version: 1, bankLedgerId: null, paidOn: null },
			ca,
			now,
		);
		expect(ledger.addLedger.mock.calls.map(([write]) => write.name)).toEqual([
			'Employer PF contribution',
			'Employer ESI contribution',
			'Salary payable',
			'PF payable',
			'ESI payable',
			'Professional tax payable',
		]);
		// The expense heads are made with their roles (owner, 29 Nov 2026), so the company statement lists them.
		expect(ledger.addLedger.mock.calls.map((call) => call[2])).toEqual([
			['employer_pf'],
			['employer_esi'],
			[],
			[],
			[],
			[],
		]);
		// Each under a fixed id, so that two first runs at the same moment make it once.
		expect(ledger.addLedger.mock.calls.map((call) => call[3])).toEqual([
			'led_role_employer_pf',
			'led_role_employer_esi',
			'led_payroll_salaryPayable',
			'led_payroll_pfPayable',
			'led_payroll_esiPayable',
			'led_payroll_ptPayable',
		]);
		const request = ledger.post.mock.calls[0]?.[0] as {
			lines: { ledger: { id: string }; locationId: string; debitPaise?: number; creditPaise?: number }[];
		};
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			kind: 'journal',
			date: '2026-11-30',
			narration: 'Payroll for 2026-11',
			source: { type: 'payroll', id: run.id, number: null },
			idempotencyKey: 'payroll:2026-11',
		});
		const at = (place: string) => request.lines.filter((l) => l.locationId === place);
		const sum = (place: string, pick: (r: PayrollRun['rows'][number]) => number) =>
			run.rows.filter((r) => r.locationId === place).reduce((s, r) => s + pick(r), 0);
		// The employer's EPF charges: ₹500 admin (the minimum; 0.5% of ₹46,700 capped wages is less) and ₹234 EDLI, ₹734
		// in all, shared by capped PF wages: the bar ₹608 (₹38,700), the shop, last, the remaining ₹126 (₹8,000).
		expect(run).toMatchObject({ pfAdminPaise: 50_000, edliPaise: 23_400 });
		const shopPfCharges = 12_600;
		// Rahul at the shop: no TDS and no advance, so those lines are left out.
		expect(at('loc_shop')).toEqual([
			{ ledger: { id: 'led_salaries' }, debitPaise: 1_600_000, locationId: 'loc_shop' },
			{
				ledger: { id: 'led_employer_pf_contribution' },
				debitPaise: sum('loc_shop', (r) => r.pfEmployerPaise) + shopPfCharges,
				locationId: 'loc_shop',
			},
			{ ledger: { id: 'led_employer_esi_contribution' }, debitPaise: 52_000, locationId: 'loc_shop' },
			{ ledger: { id: 'led_salary_payable' }, creditPaise: 1_479_000, locationId: 'loc_shop' },
			{
				ledger: { id: 'led_pf_payable' },
				creditPaise: sum('loc_shop', (r) => r.pfEmployeePaise + r.pfEmployerPaise) + shopPfCharges,
				locationId: 'loc_shop',
			},
			{ ledger: { id: 'led_esi_payable' }, creditPaise: 12_000 + 52_000, locationId: 'loc_shop' },
			{ ledger: { id: 'led_professional_tax_payable' }, creditPaise: 13_000, locationId: 'loc_shop' },
		]);
		expect(at('loc_bar').map((l) => l.ledger.id)).toContain('led_advance');
		expect(at('loc_bar').map((l) => l.ledger.id)).not.toContain('led_tds');
		const total = (side: 'debitPaise' | 'creditPaise') => request.lines.reduce((s, l) => s + (l[side] ?? 0), 0);
		expect(total('debitPaise')).toBe(total('creditPaise'));
		expect(people.get('emp_priya')?.advanceDueINR).toBe(4_000);
		expect(posted).toMatchObject({ status: 'posted', voucherId: 'jv_1', version: 2 });
	});

	it('never takes more of an advance than is due, and is posted only by someone who may pay payroll', async () => {
		const { service, people, ledger } = await prepared();
		await service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca);
		// Posting is the "Pay payroll" permission's: nobody, and someone who may only approve, post nothing.
		const approver = { userId: 'adm_owner', permissions: ['payroll.approve'] } as never;
		for (const who of [undefined, approver])
			await expect(
				service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, who),
			).rejects.toMatchObject(refusal('payroll_payer_only'));
		expect(ledger.post).not.toHaveBeenCalled();
		// Only ₹400 is due of the ₹1,000 the run takes: refused, naming her, and nothing is taken off it.
		const priya = people.get('emp_priya') as Employee;
		people.set('emp_priya', { ...priya, advanceDueINR: 400 });
		await expect(
			service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, ca),
		).rejects.toMatchObject({
			response: {
				message: 'payroll_advance_over',
				issues: [{ params: { name: 'Priya', askedINR: 1_000, dueINR: 400 } }],
			},
		});
		expect(people.get('emp_priya')?.advanceDueINR).toBe(400);
		people.set('emp_priya', { ...priya, advanceDueINR: 1_000 });
		await service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, ca);
		expect(ledger.post.mock.lastCall?.[2]).toBe('adm_ca');
		expect(people.get('emp_priya')?.advanceDueINR).toBe(0);
	});

	it('skips an employee recovering an advance who was removed since the run was made', async () => {
		const { service, people, employees } = await prepared();
		await service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca);
		people.delete('emp_priya');
		employees.save.mockClear();
		await service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, ca);
		expect(employees.save).not.toHaveBeenCalled();
	});

	it('refuses to post when a payroll group or the TDS or advance ledger isn’t in the books', async () => {
		const noGroup = await prepared({
			chart: { groups: [{ id: 'g_ind', systemKey: 'indirect_expenses' }], ledgers: [] },
		});
		await noGroup.service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca);
		await expect(
			noGroup.service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, ca),
		).rejects.toMatchObject(refusal('books_not_set_up'));
		const noRoles = await prepared({
			chart: {
				groups: [
					{ id: 'g_ind', systemKey: 'indirect_expenses' },
					{ id: 'g_cl', systemKey: 'current_liabilities' },
					{ id: 'g_dt', systemKey: 'duties_and_taxes' },
					{ id: 'g_prov', systemKey: 'provisions' },
				],
				ledgers: [],
			},
		});
		await noRoles.service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca);
		await expect(
			noRoles.service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, ca),
		).rejects.toMatchObject(refusal('books_not_set_up'));
	});

	it('finds an expense head by its role first, so a renamed one is still the same ledger, never a switched-off one', async () => {
		const groups = [
			{ id: 'g_ind', systemKey: 'indirect_expenses' },
			{ id: 'g_cl', systemKey: 'current_liabilities' },
			{ id: 'g_dt', systemKey: 'duties_and_taxes' },
			{ id: 'g_prov', systemKey: 'provisions' },
		];
		const { service, ledger } = await prepared({
			chart: {
				groups,
				ledgers: [
					{ id: 'led_salaries', groupId: 'g_ind', name: 'Salaries and wages', roles: [] },
					{ id: 'led_tds', groupId: 'g_cl', name: 'TDS payable', roles: ['tds_payable'] },
					{ id: 'led_advance', groupId: 'g_ca', name: 'Staff advances', roles: ['staff_advance'] },
					{ id: 'led_pf_old', groupId: 'g_ind', name: 'PF (old)', roles: ['employer_pf'], active: false },
					{ id: 'led_pf_renamed', groupId: 'g_ind', name: 'Provident fund, ours', roles: ['employer_pf'] },
				],
			},
		});
		await service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca, now);
		await service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, ca, now);
		const names = ledger.addLedger.mock.calls.map(([write]) => write.name);
		expect(names).not.toContain('Employer PF contribution');
		const lines = (ledger.post.mock.calls[0]?.[0] as { lines: { ledger: { id: string } }[] }).lines;
		expect(lines.some((l) => l.ledger.id === 'led_pf_renamed')).toBe(true);
		expect(lines.some((l) => l.ledger.id === 'led_pf_old')).toBe(false);
	});

	it('pays the net from the bank once posted, and needs the bank and the day', async () => {
		const { service, ledger, run } = await prepared();
		await service.step('2026-11', { to: 'approved', version: 0, bankLedgerId: null, paidOn: null }, ca);
		await expect(
			service.step('2026-11', { to: 'paid', version: 1, bankLedgerId: 'led_hdfc', paidOn: '2026-12-01' }, ca),
		).rejects.toMatchObject(refusal('payroll_wrong_step'));
		await service.step('2026-11', { to: 'posted', version: 1, bankLedgerId: null, paidOn: null }, ca);
		for (const missing of [
			{ bankLedgerId: null, paidOn: '2026-12-01' },
			{ bankLedgerId: 'led_hdfc', paidOn: null },
		])
			await expect(service.step('2026-11', { to: 'paid', version: 2, ...missing }, ca)).rejects.toMatchObject(
				refusal('payroll_bank_needed'),
			);
		const paid = await service.step(
			'2026-11',
			{ to: 'paid', version: 2, bankLedgerId: 'led_hdfc', paidOn: '2026-12-01' },
			ca,
			now,
		);
		// Location by location, as Post credited Salary payable: Meera, Priya and Sudip at the Barasat shop, Rahul at
		// the other.
		const atBar = 3_005_000 + 1_509_500 + 5_300_000;
		const atShop = 1_479_000;
		expect(ledger.post).toHaveBeenLastCalledWith(
			{
				kind: 'payment',
				date: '2026-12-01',
				narration: 'Salaries paid for 2026-11',
				source: { type: 'payrollPay', id: run.id, number: null },
				idempotencyKey: 'payrollPay:2026-11',
				mayPostWhenClosed: true,
				// No date rules in this test's service, so no day for the edit log's line.
				stamp: null,
				lines: [
					{ ledger: { id: 'led_salary_payable' }, locationId: 'loc_bar', debitPaise: atBar },
					{ ledger: { id: 'led_hdfc' }, locationId: 'loc_bar', creditPaise: atBar },
					{ ledger: { id: 'led_salary_payable' }, locationId: 'loc_shop', debitPaise: atShop },
					{ ledger: { id: 'led_hdfc' }, locationId: 'loc_shop', creditPaise: atShop },
				],
			},
			{ session: 'tx' },
			'adm_ca',
		);
		expect(paid).toMatchObject({ status: 'paid', payVoucherId: 'jv_2', version: 3 });
	});

	it('refuses to pay a run with nobody on it', async () => {
		const empty = {
			id: 'pay_empty',
			month: '2026-11',
			status: 'posted',
			rows: [],
			rulesFrom: '2026-04-01',
			voucherId: 'jv_1',
			payVoucherId: null,
			approvedBy: 'adm_ca',
			approvedAt: at,
			createdAt: at,
			updatedAt: at,
			version: 2,
		} as PayrollRun;
		await expect(
			build({ runs: [empty] }).service.step(
				'2026-11',
				{ to: 'paid', version: 2, bankLedgerId: 'led_hdfc', paidOn: '2026-12-01' },
				ca,
			),
		).rejects.toMatchObject(refusal('payroll_wrong_step'));
	});
});
