import { RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
	BiometricUploadWrite,
	type Attendance,
	type AttendanceDay,
	type BiometricColumns,
	type Employee,
} from '@saha-textile/contracts';
import { WEST_BENGAL_LEAVE } from '@saha-textile/core-domain';
import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AttendanceDaysController, AttendanceDaysService } from '../src/payroll/attendance-days';
import { inSteps, STEP } from './steps';

/**
 * Brief 26 B1: a store's month from its biometric machine's report. The report's headings are matched once to Machine
 * ID, Day, In and Out and kept on the location on Confirm; a preview marks nothing; Confirm marks each day from the
 * machine against the person's shift, keeping a day marked by hand unless it is replaced.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
/** 25 November 2026, India's morning. */
const now = new Date('2026-11-25T04:30:00.000Z');
const ist = (day: string, time: string) => new Date(Date.parse(`${day}T${time}:00+05:30`)).toISOString();

/** The machine at Gariahat writes its days as day/month/year. */
const COLUMNS: BiometricColumns = {
	machineId: 'emp no',
	day: 'Date',
	firstIn: 'First Punch',
	lastOut: 'Last Punch',
	dateOrder: 'dmy',
};
/** Salt Lake's machine, matched before: its columns are kept on the location. */
const SALT_COLUMNS: BiometricColumns = {
	machineId: 'ID',
	day: 'Day',
	firstIn: 'In',
	lastOut: 'Out',
	dateOrder: 'ymd',
};
const LOCATIONS = [
	{
		id: 'loc_gariahat',
		stateCode: '19',
		name: 'Gariahat store',
		active: true,
		updatedAt: '2026-11-01T06:00:00.000Z',
	},
	{
		id: 'loc_salt',
		stateCode: '19',
		name: 'Salt Lake store',
		active: true,
		biometricColumns: SALT_COLUMNS,
		updatedAt: '2026-11-02T06:00:00.000Z',
	},
];

const person = (id: string, over: Partial<Employee> = {}) =>
	({
		id,
		name: id,
		userId: `adm_${id}`,
		locationId: 'loc_gariahat',
		joinedOn: '2025-01-01',
		leftOn: null,
		...over,
	}) as Employee;
/**
 * Priya keeps her own times (10:00 to 19:00, no grace); Rina leaves at the month's end; one left on the 20th; one has
 * no machine ID; one works at Salt Lake.
 */
const PEOPLE = [
	person('priya', {
		machineId: '101',
		shift: { start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 0, weeklyOff: [0] },
	}),
	person('amit', { machineId: '102' }),
	person('rina', { machineId: '103', leftOn: '2026-11-30' }),
	person('gone', { machineId: '104', leftOn: '2026-11-20' }),
	person('new'),
	person('salt', { machineId: '105', locationId: 'loc_salt' }),
];

/** Gariahat's report for November: the machine ID is the second column. */
const REPORT = [
	'Name,Emp No,Date,First Punch,Last Punch',
	'Priya,101,02/11/2026,09:58,19:05',
	'Priya,101,03/11/2026,10:20,19:00',
	'Amit,102,02/11/2026,10:00,',
	'Amit,102,03/11/2026,10:00,19:00',
	'Rina,103,02/11/2026,09:55,19:10',
	'Gone,104,02/11/2026,10:00,19:00',
	// The day after the last one: somebody else may hold the number by then.
	'Gone,104,21/11/2026,10:00,19:00',
	'Salt,105,02/11/2026,10:00,19:00',
	// No machine ID, no day, a row cut short, and a day in December.
	'Nobody,,02/11/2026,10:00,19:00',
	'Priya,101,,10:00,19:00',
	'Visitor',
	'Priya,101,02/12/2026,10:00,19:00',
].join('\r\n');
const file = (text: string) => Buffer.from(text, 'utf8').toString('base64');

const record = (employeeId: string, day: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `${employeeId}_${day}`,
	employeeId,
	day,
	locationId: 'loc_gariahat',
	status: 'present',
	leaveKey: null,
	inAt: ist(day, '10:00'),
	outAt: ist(day, '19:00'),
	lateMinutes: 0,
	markedBy: `adm_${employeeId}`,
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
/** Amit marked the 3rd on his phone; the machine's own upload marked Rina's 2nd before, now at version 1. */
const SAVED = [
	record('amit', '2026-11-03'),
	record('rina', '2026-11-02', {
		status: 'absent',
		inAt: null,
		outAt: null,
		markedBy: 'adm_accountant',
		via: 'biometric',
		version: 1,
	}),
	// Another store's day is never read for Gariahat.
	record('salt', '2026-11-02', { locationId: 'loc_salt' }),
];

interface Options {
	locked?: boolean;
	worksAt?: string[] | 'all';
}

function build(options: Options = {}) {
	const store = new Map(SAVED.map((d) => [d.id, d]));
	const days = {
		month: vi.fn(async (month: string, f: { locationId?: string }) =>
			[...store.values()].filter((d) => d.day.startsWith(`${month}-`) && d.locationId === f.locationId),
		),
		save: vi.fn(async (d: AttendanceDay, expected: number | null) => {
			const saved = { ...d, version: expected === null ? 0 : expected + 1 };
			store.set(d.id, saved);
			return saved;
		}),
	};
	const locations = {
		adminUserLocations: async () =>
			options.worksAt === 'all'
				? { maySeeAll: true, worksAt: [] }
				: { worksAt: options.worksAt ?? ['loc_gariahat', 'loc_salt'] },
		list: async () => LOCATIONS,
		save: vi.fn(async (..._args: unknown[]) => undefined),
	};
	const rules = {
		forMonth: async () => ({
			states: [{ stateCode: '19', leaveTypes: WEST_BENGAL_LEAVE, holidays: [] }],
			shifts: [],
		}),
	};
	const locked: Attendance = {
		month: '2026-11',
		daysInMonth: 30,
		rows: [],
		lockedAt: '2026-12-01T06:00:00.000Z',
		lockedBy: 'adm_accountant',
		version: 2,
	};
	const months = { get: vi.fn(async () => (options.locked ? locked : null)) };
	const audit = { append: vi.fn(async (..._entry: unknown[]) => undefined) };
	const service = new AttendanceDaysService(
		days as never,
		{ list: vi.fn(async () => PEOPLE) } as never,
		locations as never,
		rules as never,
		months as never,
		{ get: async () => null } as never,
		inSteps,
		audit as never,
	);
	return { service, store, days, locations, audit };
}

const accountant = {
	userId: 'adm_accountant',
	permissions: ['attendance.index', 'attendance.edit'],
} as never;
const manager = { userId: 'adm_manager', permissions: ['attendance.index'] } as never;
const upload = (over: Record<string, unknown> = {}) =>
	BiometricUploadWrite.parse({
		locationId: 'loc_gariahat',
		month: '2026-11',
		fileName: 'Gariahat November.csv',
		fileBase64: file(REPORT),
		columns: COLUMNS,
		...over,
	});
const refused = (promise: Promise<unknown>) => promise.catch((e: unknown) => [status(e), code(e)]);

describe('who may upload the machine’s report (B1)', () => {
	it('refuses a store outside the user’s charge, someone signed out, and someone who may not change attendance', async () => {
		const { service } = build({ worksAt: ['loc_salt'] });
		expect(await refused(service.biometric(accountant, upload(), now))).toEqual([403, 'attendance_not_your_store']);
		expect(await refused(service.biometric(undefined, upload(), now))).toEqual([403, 'attendance_not_your_store']);
		expect(await refused(build().service.biometric(manager, upload(), now))).toEqual([
			403,
			'attendance_biometric_needs_edit',
		]);
	});

	it('refuses a locked month, a file it cannot read, and a location it doesn’t know', async () => {
		expect(await refused(build({ locked: true }).service.biometric(accountant, upload(), now))).toEqual([
			400,
			'attendance_locked',
		]);
		expect(await refused(build().service.biometric(accountant, upload({ fileName: 'November.pdf' }), now))).toEqual(
			[400, 'biometric_file_kind'],
		);
		const all = build({ worksAt: 'all' });
		expect(await refused(all.service.biometric(accountant, upload({ locationId: 'loc_gone' }), now))).toEqual([
			400,
			'location_unknown',
		]);
	});
});

describe('matching the report’s columns (B1)', () => {
	it('returns only the report’s headings while no columns are matched, here or on the location', async () => {
		const { service, days, locations } = build();
		const first = await service.biometric(accountant, upload({ columns: null, confirm: true }), now);
		expect(first).toEqual({
			headings: ['Name', 'Emp No', 'Date', 'First Punch', 'Last Punch'],
			columns: null,
			people: [],
			unknown: [],
			outsideMonth: 0,
			toMark: 0,
			marked: 0,
		});
		expect(days.month).not.toHaveBeenCalled();
		expect(days.save).not.toHaveBeenCalled();
		expect(locations.save).not.toHaveBeenCalled();
	});

	it('names a matched heading the report doesn’t have, and every heading of an empty report', async () => {
		const { service } = build();
		const renamed = { ...COLUMNS, lastOut: 'Out Time' };
		expect(await refused(service.biometric(accountant, upload({ columns: renamed }), now))).toEqual([
			400,
			'biometric_column_missing:Out Time',
		]);
		expect(await refused(service.biometric(accountant, upload({ fileBase64: file(' \r\n') }), now))).toEqual([
			400,
			'biometric_column_missing:emp no',
		]);
	});

	it('uses the columns kept on the location, and keeps them there unchanged on Confirm', async () => {
		const { service, days, locations } = build();
		const report = ['ID,Day,In,Out', '105,2026-11-04,10:00,19:00', '101,2026-11-04,10:00,19:00'].join('\n');
		const done = await service.biometric(
			accountant,
			upload({ locationId: 'loc_salt', columns: null, fileBase64: file(report), confirm: true }),
			now,
		);
		expect(done).toMatchObject({
			columns: SALT_COLUMNS,
			people: [{ employeeId: 'salt', machineId: '105', days: 1, late: 0, problems: [] }],
			// Priya's machine ID is Gariahat's: unknown at Salt Lake.
			unknown: [{ machineId: '101', days: 1 }],
			toMark: 1,
			marked: 1,
		});
		expect(days.save).toHaveBeenCalledOnce();
		expect(days.save.mock.calls[0]?.[0]).toMatchObject({
			id: 'salt_2026-11-04',
			locationId: 'loc_salt',
			status: 'present',
			via: 'biometric',
		});
		expect(locations.save).not.toHaveBeenCalled();
	});
});

describe('the preview (B1)', () => {
	it('lists each person’s days, late days and problems, machine IDs nobody has, and days outside the month', async () => {
		const { service, days, locations, audit } = build();
		const preview = await service.biometric(accountant, upload(), now);
		expect(preview).toEqual({
			headings: ['Name', 'Emp No', 'Date', 'First Punch', 'Last Punch'],
			columns: COLUMNS,
			people: [
				{ employeeId: 'priya', name: 'priya', machineId: '101', days: 2, late: 1, problems: [] },
				{
					employeeId: 'amit',
					name: 'amit',
					machineId: '102',
					days: 1,
					late: 0,
					problems: [
						{ day: '2026-11-02', kind: 'no_out' },
						{ day: '2026-11-03', kind: 'hand_kept' },
					],
				},
				{ employeeId: 'rina', name: 'rina', machineId: '103', days: 1, late: 0, problems: [] },
				// Left on the 20th: marked up to that day.
				{ employeeId: 'gone', name: 'gone', machineId: '104', days: 1, late: 0, problems: [] },
			],
			// The number of somebody who has left, the day after; and Salt Lake's person, nobody at Gariahat.
			unknown: [
				{ machineId: '104', days: 1 },
				{ machineId: '105', days: 1 },
			],
			outsideMonth: 1,
			toMark: 5,
			marked: 0,
		});
		expect(days.month).toHaveBeenCalledWith('2026-11', { locationId: 'loc_gariahat' });
		expect(days.save).not.toHaveBeenCalled();
		expect(locations.save).not.toHaveBeenCalled();
		expect(audit.append).not.toHaveBeenCalled();
	});
});

describe('Confirm (B1)', () => {
	it('marks each day from the machine, keeps the hand-marked day, saves the columns on the location, and logs it', async () => {
		const { service, store, days, locations, audit } = build();
		const done = await service.biometric(accountant, upload({ confirm: true }), now);
		expect([done.toMark, done.marked]).toEqual([5, 5]);
		expect(days.save.mock.calls.map(([d, expected]) => [d.id, expected])).toEqual([
			['amit_2026-11-02', null],
			['gone_2026-11-02', null],
			['priya_2026-11-02', null],
			['priya_2026-11-03', null],
			['rina_2026-11-02', 1],
		]);
		expect(store.get('priya_2026-11-03')).toEqual({
			id: 'priya_2026-11-03',
			employeeId: 'priya',
			day: '2026-11-03',
			locationId: 'loc_gariahat',
			status: 'present',
			leaveKey: null,
			inAt: ist('2026-11-03', '10:20'),
			outAt: ist('2026-11-03', '19:00'),
			lateMinutes: 20,
			markedBy: 'adm_accountant',
			changedBy: null,
			reason: null,
			pending: null,
			via: 'biometric',
			version: 0,
		});
		expect(store.get('amit_2026-11-02')).toMatchObject({ status: 'incomplete', outAt: null, version: 0 });
		// The machine's own day before is marked over, at its version.
		expect(store.get('rina_2026-11-02')).toMatchObject({
			status: 'present',
			inAt: ist('2026-11-02', '09:55'),
			outAt: ist('2026-11-02', '19:10'),
			version: 2,
		});
		// Amit's own mark on the 3rd is kept.
		expect(store.get('amit_2026-11-03')).toEqual(SAVED[0]);
		expect(locations.save).toHaveBeenCalledWith(
			{ ...LOCATIONS[0], biometricColumns: COLUMNS },
			'2026-11-01T06:00:00.000Z',
			{},
			STEP,
		);
		// The days, the columns and the line are one step.
		expect(days.save).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'rina_2026-11-02' }), 1, STEP);
		expect(audit.append).toHaveBeenCalledWith(expect.anything(), STEP);
		expect(audit.append).toHaveBeenCalledOnce();
		expect(audit.append.mock.calls[0]?.[0]).toMatchObject({
			actorUserId: 'adm_accountant',
			action: 'attendance.biometric.upload',
			entityType: 'attendanceMonth',
			entityId: 'loc_gariahat_2026-11',
			diffs: [],
			metadata: { fileName: 'Gariahat November.csv', marked: 5, replaceHand: false, via: 'biometric' },
			createdAt: now.toISOString(),
		});
	});

	it('replaces a day marked by hand when asked, over its version', async () => {
		const { service, store, days, audit } = build();
		const done = await service.biometric(accountant, upload({ confirm: true, replaceHand: true }), now);
		expect(done.marked).toBe(6);
		expect(done.people.find((p) => p.employeeId === 'amit')?.problems).toEqual([
			{ day: '2026-11-02', kind: 'no_out' },
		]);
		expect(days.save.mock.calls.find(([d]) => d.id === 'amit_2026-11-03')?.[1]).toBe(0);
		expect(store.get('amit_2026-11-03')).toMatchObject({
			status: 'present',
			markedBy: 'adm_accountant',
			via: 'biometric',
			version: 1,
		});
		expect(audit.append.mock.calls[0]?.[0]).toMatchObject({ metadata: { marked: 6, replaceHand: true } });
	});
});

describe('a request that waits on a day of the report', () => {
	const pending = {
		status: 'leave' as const,
		leaveKey: 'CL',
		inAt: null,
		outAt: null,
		reason: 'A wedding',
		askedBy: 'adm_priya',
		askedAt: '2026-11-01T06:00:00.000Z',
	};

	it('goes on waiting beside the machine’s marks, on a day nobody marked and on one that is replaced', async () => {
		for (const replaceHand of [false, true]) {
			const { service, store } = build();
			const blank = { status: 'absent' as const, inAt: null, outAt: null, markedBy: null, pending };
			store.set('priya_2026-11-02', record('priya', '2026-11-02', blank));
			store.set(
				'amit_2026-11-03',
				record('amit', '2026-11-03', { pending: { ...pending, askedBy: 'adm_amit' } }),
			);
			const done = await service.biometric(accountant, upload({ confirm: true, replaceHand }), now);
			expect(done.marked).toBe(replaceHand ? 6 : 5);
			expect(store.get('priya_2026-11-02')).toMatchObject({
				status: 'present',
				inAt: ist('2026-11-02', '09:58'),
				via: 'biometric',
				pending,
			});
			expect(store.get('amit_2026-11-03')?.pending?.askedBy).toBe('adm_amit');
			expect(store.get('amit_2026-11-03')?.via).toBe(replaceHand ? 'biometric' : undefined);
		}
	});
});

describe('a day the calendar doesn’t have', () => {
	it('is told as left out and marks nobody', async () => {
		const { service, days } = build();
		const rows = [
			'Name,Emp No,Date,First Punch,Last Punch',
			'Priya,101,31/11/2026,09:58,20:02',
			'Priya,101,,09:58,20:02',
			'Priya,101,24/11/2026,09:58,20:02',
			// Still to come on the 25th: the machine's clock is ahead.
			'Priya,101,27/11/2026,09:58,20:02',
		].join('\r\n');
		const done = await service.biometric(accountant, upload({ fileBase64: file(rows), confirm: true }), now);
		expect(done).toMatchObject({ outsideMonth: 2, toMark: 1, marked: 1, unknown: [] });
		expect(days.save).toHaveBeenCalledTimes(1);
		expect(days.save.mock.calls[0]?.[0]).toMatchObject({ employeeId: 'priya', day: '2026-11-24' });
		// The same day written the other way round begins like the month, and is no day of it either.
		const ymd = upload({
			fileBase64: file(
				rows
					.replace('31/11/2026', '2026-11-31')
					.replace('24/11/2026', '2026-11-24')
					.replace('27/11/2026', '2026-11-27'),
			),
			columns: { ...COLUMNS, dateOrder: 'ymd' },
		});
		expect(await build().service.biometric(accountant, ymd, now)).toMatchObject({ outsideMonth: 2, toMark: 1 });
	});
});

describe('the upload route (B1)', () => {
	it('is POST admin/attendance/biometric for those who may change attendance, handing the body on', () => {
		const attendance = { biometric: vi.fn(() => 'preview') };
		const controller = new AttendanceDaysController(attendance as never);
		const body = upload();
		expect(controller.biometric(body, accountant)).toBe('preview');
		expect(attendance.biometric).toHaveBeenCalledWith(accountant, body);
		const handler = AttendanceDaysController.prototype.biometric;
		expect(new Reflector().get(PERMISSIONS_KEY, handler)).toEqual(['attendance.edit']);
		expect([Reflect.getMetadata('path', handler), Reflect.getMetadata('method', handler)]).toEqual([
			'biometric',
			RequestMethod.POST,
		]);
		expect(Reflect.getMetadata('path', AttendanceDaysController)).toBe('admin/attendance');
	});
});

describe('an Excel report with a blank heading (B1)', () => {
	/** The machine's export leaves an unnamed column between the machine ID and the day. */
	async function report(): Promise<string> {
		const book = new ExcelJS.Workbook();
		const sheet = book.addWorksheet('Punches');
		sheet.addRow(['Emp No', null, 'Date', 'First Punch', 'Last Punch']);
		sheet.addRow(['101', null, '02/11/2026', '09:58', '19:05']);
		return Buffer.from(await book.xlsx.writeBuffer()).toString('base64');
	}

	it('shows the blank heading as empty, and matches the named ones around it', async () => {
		const { service, store } = build();
		const xlsx = { fileName: 'Gariahat November.xlsx', fileBase64: await report() };
		const first = await service.biometric(accountant, upload({ ...xlsx, columns: null }), now);
		expect(first.headings).toEqual(['Emp No', '', 'Date', 'First Punch', 'Last Punch']);
		const columns = { ...COLUMNS, machineId: 'Emp No' };
		const done = await service.biometric(accountant, upload({ ...xlsx, columns, confirm: true }), now);
		expect(done).toMatchObject({ toMark: 1, marked: 1, unknown: [], outsideMonth: 0 });
		expect(store.get('priya_2026-11-02')).toMatchObject({
			status: 'present',
			inAt: ist('2026-11-02', '09:58'),
			outAt: ist('2026-11-02', '19:05'),
			via: 'biometric',
		});
	});
});
