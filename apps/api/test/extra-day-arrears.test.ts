import { SalaryRevisionInput } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { payslipData } from '../src/documents/payslip-print';
import { IncrementsService } from '../src/payroll/increments';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { SalaryRevisionsService } from '../src/payroll/salary-revisions';

import type { Attendance, Employee, PayrollRow, PayrollRun, SalaryVersion } from '@saha-textile/contracts';

/**
 * Extra-day arrears brief (approved 3 Dec 2026, XA-D1–D5): a pay rise dated back to months that paid an extra day from
 * a day of the old salary asks how to pay its arrears; the choice is kept on the new salary, and the next run tops the
 * extra days up to a day of the new salary, once, inside the gross and never in PF wages; the payslip names them.
 *
 * Rina: ₹16,000 → ₹17,000 a month from 1 Oct 2026. Sun 18 Oct paid a fixed ₹500; Sun 15 Nov paid 2× a day's pay,
 * ₹1,066.67 on the old salary and ₹1,133.33 on the new, so ₹66.66 more.
 */

const at = '2026-12-03T06:00:00.000Z';
const now = new Date(at);
const OLD = { basic: 8_000, da: 0, hra: 4_000, special: 4_000, conveyance: 0, other: 0 };
const NEW = { basic: 8_500, da: 0, hra: 4_250, special: 4_250, conveyance: 0, other: 0 };
const RULES = rulesOf({ ...BUILT_IN_PAYROLL_RULES });
const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;

const version = (from: string, structure: typeof OLD, over: Partial<SalaryVersion> = {}): SalaryVersion => ({
	from,
	structure,
	ctcYearINR: null,
	reason: '',
	decrease: false,
	acceptedBy: null,
	acceptedAt: at,
	arrearsPaidIn: null,
	...over,
});
const rina = (over: Partial<Employee> = {}): Employee => ({
	id: 'emp_rina',
	name: 'Rina Das',
	code: '',
	designation: '',
	department: '',
	userId: null,
	locationId: 'loc_gariahat',
	joinedOn: '2025-04-01',
	leftOn: null,
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'new',
	dateOfBirth: null,
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: false,
	esiOn: false,
	structure: OLD,
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: at,
	updatedAt: at,
	version: 0,
	...over,
});

/** The months already paid: September without an extra day, October and November with one each. */
const paidRow = (month: string, over: Partial<PayrollRow> = {}) =>
	({
		employeeId: 'emp_rina',
		paidDays: month === '2026-11' || month === '2026-09' ? 30 : 31,
		grossPaise: 1_600_000,
		pfWagesPaise: 800_000,
		...over,
	}) as PayrollRow;
const OCT = paidRow('2026-10', {
	grossPaise: 1_650_000,
	extraDayPaise: 50_000,
	extraDays: [{ day: '2026-10-18', reason: 'Stock count', paise: 50_000 }],
});
const NOV = paidRow('2026-11', {
	grossPaise: 1_706_667,
	extraDayPaise: 106_667,
	extraDays: [{ day: '2026-11-15', reason: 'Festival rush', paise: 106_667 }],
});
const run = (month: string, rows: PayrollRow[], s: PayrollRun['status'] = 'paid') =>
	({ month, status: s, rows }) as unknown as PayrollRun;
const RUNS = [run('2026-09', [paidRow('2026-09')]), run('2026-10', [OCT]), run('2026-11', [NOV])];

/** Each month's locked attendance keeps its extra days' rules and shares. */
const sheet = (month: string, daysInMonth: number, extraDays: NonNullable<Attendance['rows'][number]['extraDays']>) =>
	({
		month,
		daysInMonth,
		rows: [{ employeeId: 'emp_rina', paidDays: daysInMonth, leaveTaken: 0, note: '', extraDays }],
		lockedAt: at,
		lockedBy: 'adm_clerk',
		version: 1,
	}) as Attendance;
const SHEETS: Record<string, Attendance> = {
	'2026-10': sheet('2026-10', 31, [
		{ day: '2026-10-18', reason: 'Stock count', pay: { kind: 'fixed', amountINR: 500 }, share: 1 },
	]),
	'2026-11': sheet('2026-11', 30, [
		{ day: '2026-11-15', reason: 'Festival rush', pay: { kind: 'multiple', times: 2 }, share: 1 },
	]),
};

function revisions(
	person: Employee,
	runs = RUNS,
	sheets: Record<string, Attendance | null> = SHEETS,
	admins: unknown = null,
) {
	const saved: Employee[] = [];
	const audit = vi.fn(async () => undefined);
	const service = new SalaryRevisionsService(
		{ get: async () => person, save: vi.fn(async (e: Employee) => (saved.push(e), e)) } as never,
		{ get: async () => null } as never,
		{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
		{ list: async () => runs } as never,
		{ list: async () => [{ id: 'loc_gariahat', stateCode: '19' }] } as never,
		{ append: audit } as never,
		null,
		null,
		null,
		{ get: async (month: string) => sheets[month] ?? null } as never,
		admins as never,
	);
	return { service, saved, audit };
}
const rise = (over: Partial<Parameters<typeof SalaryRevisionInput.parse>[0]> = {}) =>
	SalaryRevisionInput.parse({
		way: { kind: 'heads', structure: NEW },
		from: '2026-10-01',
		reason: 'Annual increment',
		...over,
	});

describe('a rise dated back to months that paid extra days (XA)', () => {
	it('lists each extra day since the rise’s date, with what topping it up would add; fixed amounts add nothing', async () => {
		const { arrears } = await revisions(rina()).service.preview('emp_rina', rise());
		expect(arrears).toEqual({
			inr: 2_000,
			months: ['2026-10', '2026-11'],
			paidIn: '2026-12',
			extraDays: [
				{
					month: '2026-10',
					day: '2026-10-18',
					reason: 'Stock count',
					pays: [{ kind: 'fixed', amountINR: 500 }],
					paidINR: 500,
					nextINR: 500,
					differenceINR: 0,
				},
				{
					month: '2026-11',
					day: '2026-11-15',
					reason: 'Festival rush',
					pays: [{ kind: 'multiple', times: 2 }],
					paidINR: 1_066.67,
					nextINR: 1_133.33,
					differenceINR: 66.66,
				},
			],
			extraINR: 66.66,
		});
	});

	it('finds nothing to top up without the month’s attendance, a row for the person in it, or what the run paid', async () => {
		const extraOf = async (runs: PayrollRun[], sheets: Record<string, Attendance | null>) =>
			(await revisions(rina(), runs, sheets).service.preview('emp_rina', rise())).arrears?.extraINR;
		// No attendance kept for the months.
		expect(await extraOf(RUNS, {})).toBe(0);
		// The attendance has no row for her.
		expect(await extraOf(RUNS, { '2026-11': { ...SHEETS['2026-11'], rows: [] } as Attendance })).toBe(0);
		// The run kept the extra day's pay without its days.
		expect(await extraOf([run('2026-11', [{ ...NOV, extraDays: undefined }])], SHEETS)).toBe(0);
	});

	it('never asks for a decrease, which is never recovered as arrears', async () => {
		const down = await revisions(rina()).service.preview('emp_rina', rise({ way: { kind: 'percent', pct: -5 } }));
		expect(down.arrears).toBeNull();
	});

	it('asks before Accept, keeps the choice on the new salary and in the audit log, and never asks otherwise', async () => {
		const { service, saved, audit } = revisions(rina());
		const refused = await service.accept('emp_rina', rise(), undefined, now).catch((e: unknown) => e);
		expect([status(refused), code(refused)]).toEqual([400, 'revision_arrears_choice_needed']);
		await service.accept(
			'emp_rina',
			rise({ arrearsOn: 'heads_and_extra_days' }),
			{ userId: 'adm_owner' } as never,
			now,
		);
		expect(saved.at(-1)?.salaryHistory?.at(-1)).toMatchObject({
			from: '2026-10-01',
			acceptedBy: 'adm_owner',
			arrearsPaidIn: '2026-12',
			arrearsOn: 'heads_and_extra_days',
		});
		expect(audit).toHaveBeenLastCalledWith(
			expect.objectContaining({
				metadata: expect.objectContaining({ arrearsOn: 'heads_and_extra_days', extraINR: 66.66 }),
			}),
			{},
		);
		// No extra day to top up: the choice sent is not kept, as nobody was asked.
		const plain = revisions(rina(), [run('2026-10', [paidRow('2026-10')])]);
		await plain.service.accept('emp_rina', rise({ arrearsOn: 'heads' }), undefined, now);
		expect(plain.saved.at(-1)?.salaryHistory?.at(-1)?.arrearsOn).toBeUndefined();
	});
});

describe('who made the choice (XA-D4)', () => {
	it('keeps them named as Users names them: display name, else username, else email, else nothing', async () => {
		const nameKept = async (user: Record<string, unknown> | null, signedIn = true) => {
			const admins = { findById: vi.fn(async () => user) };
			const { service, saved } = revisions(rina(), RUNS, SHEETS, admins);
			await service.accept(
				'emp_rina',
				rise({ arrearsOn: 'heads' }),
				signedIn ? ({ userId: 'adm_1' } as never) : undefined,
				now,
			);
			return saved.at(-1)?.salaryHistory?.at(-1)?.acceptedByName;
		};
		expect(
			await nameKept({ displayName: 'Moulik Patra', username: 'moulik', email: 'owner@saha-textile.test' }),
		).toBe('Moulik Patra');
		expect(await nameKept({ displayName: '', username: 'moulik', email: 'owner@saha-textile.test' })).toBe(
			'moulik',
		);
		expect(await nameKept({ username: null, email: 'owner@saha-textile.test' })).toBe('owner@saha-textile.test');
		expect(await nameKept({ username: null, email: null })).toBe('');
		expect(await nameKept(null)).toBe('');
		expect(await nameKept({ displayName: 'Moulik Patra' }, false)).toBe('');
	});
});

describe('an increment cycle dated back (XA-D2)', () => {
	it('shows each row’s arrears and extra days, and passes the cycle’s one choice to every row', async () => {
		const stub = {
			preview: vi.fn(async () => ({
				now: { ctcMonthINR: 16_000 },
				next: { ctcMonthINR: 17_000 },
				changePct: 6.25,
				checks: [],
				arrears: {
					inr: 2_000,
					months: [],
					paidIn: '2026-12',
					extraDays: [{ day: '2026-11-15' }],
					extraINR: 66.66,
				},
			})),
			acceptRow: vi.fn(async () => undefined),
		};
		const service = new IncrementsService({} as never, stub as never, {} as never);
		const input = {
			from: '2026-10-01',
			reason: 'Annual increment',
			arrearsOn: 'heads_and_extra_days' as const,
			rows: [{ employeeId: 'emp_rina', way: { kind: 'percent' as const, pct: 6.25 }, rating: null }],
		};
		expect(await service.preview(input)).toMatchObject([
			{
				employeeId: 'emp_rina',
				arrearsINR: 2_000,
				extraDays: [{ day: '2026-11-15' }],
				extraINR: 66.66,
				paidIn: '2026-12',
			},
		]);
		await service.accept(input, undefined);
		expect(stub.acceptRow).toHaveBeenCalledWith(
			'emp_rina',
			expect.objectContaining({ arrearsOn: 'heads_and_extra_days' }),
			undefined,
			expect.any(Date),
		);
	});
});

describe('the run that pays them (XA)', () => {
	const DEC = (people: Employee[]) =>
		({
			month: '2026-12',
			daysInMonth: 31,
			rows: [
				...people.map((p) => ({ employeeId: p.id, paidDays: 31, leaveTaken: 0, note: '' })),
				// Someone who left the employees list keeps no row.
				{ employeeId: 'emp_gone', paidDays: 31, leaveTaken: 0, note: '' },
			],
			lockedAt: at,
			lockedBy: 'adm_clerk',
			version: 1,
		}) as Attendance;
	function payroll(month: string, people: Employee[], runs: PayrollRun[], sheets: Record<string, Attendance | null>) {
		return new PayrollService(
			{ list: async () => people } as never,
			{ get: async (m: string) => (m === month ? DEC(people) : (sheets[m] ?? null)) } as never,
			{ list: async () => runs, get: async () => null, save: vi.fn(async (r: PayrollRun) => r) } as never,
			{} as never,
			{} as never,
			{ append: async () => undefined } as never,
			{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
			{ list: async () => [{ id: 'loc_gariahat', stateCode: '19' }] } as never,
			{ issue: async () => 'PS/26-27/000001' } as never,
		);
	}
	const chose = (arrearsOn?: SalaryVersion['arrearsOn']) =>
		rina({
			structure: NEW,
			salaryHistory: [version('2025-04-01', OLD), version('2026-10-01', NEW, arrearsOn ? { arrearsOn } : {})],
		});

	it('tops up 15 Nov with the heads’ arrears, inside the gross and never in PF wages', async () => {
		const done = await payroll('2026-12', [chose('heads_and_extra_days')], RUNS, SHEETS).prepare('2026-12', now);
		const row = done.rows[0] as PayrollRow;
		expect(row).toMatchObject({
			arrearsPaise: 200_000,
			arrearsExtraPaise: 6_666,
			arrearsExtraDays: [{ month: '2026-11', day: '2026-11-15', paise: 6_666 }],
			grossPaise: 1_700_000 + 200_000 + 6_666,
			pfWagesPaise: 850_000 + 100_000,
		});
		expect(Object.values(row.headsPaise ?? {}).reduce((a, b) => a + b, 0)).toBe(1_700_000);
		expect(done.rows).toHaveLength(1);
	});

	it('pays a top-up once, and none for a rise that chose the heads only or was never asked', async () => {
		const dec = (await payroll('2026-12', [chose('heads_and_extra_days')], RUNS, SHEETS).prepare('2026-12', now))
			.rows[0] as PayrollRow;
		// January, with December paid: nothing more for 15 Nov, nor for October and November's heads.
		const jan = await payroll(
			'2027-01',
			[chose('heads_and_extra_days')],
			[...RUNS, run('2026-12', [{ ...dec, paidDays: 31 }])],
			SHEETS,
		).prepare('2027-01', now);
		expect([jan.rows[0]?.arrearsPaise, jan.rows[0]?.arrearsExtraPaise]).toEqual([undefined, undefined]);
		for (const person of [chose('heads'), chose()]) {
			const row = (await payroll('2026-12', [person], RUNS, SHEETS).prepare('2026-12', now)).rows[0];
			expect([row?.arrearsPaise, row?.arrearsExtraPaise]).toEqual([200_000, undefined]);
		}
	});

	it('skips a month without its attendance, a run before the first salary, and a person with one salary', async () => {
		const early = run('2025-03', [OCT]);
		const row = (
			await payroll('2026-12', [chose('heads_and_extra_days')], [early, ...RUNS], {}).prepare('2026-12', now)
		).rows[0];
		expect(row?.arrearsExtraPaise).toBeUndefined();
		const one = (await payroll('2026-12', [rina()], RUNS, SHEETS).prepare('2026-12', now)).rows[0];
		expect([one?.arrearsPaise, one?.arrearsExtraPaise]).toEqual([undefined, undefined]);
		// November's attendance without her row, or November's run row without its days: nothing to match.
		const noRow = (
			await payroll('2026-12', [chose('heads_and_extra_days')], RUNS, {
				'2026-11': { ...SHEETS['2026-11'], rows: [] } as Attendance,
			}).prepare('2026-12', now)
		).rows[0];
		const noDays = (
			await payroll(
				'2026-12',
				[chose('heads_and_extra_days')],
				[run('2026-11', [{ ...NOV, extraDays: undefined }])],
				SHEETS,
			).prepare('2026-12', now)
		).rows[0];
		expect([noRow?.arrearsExtraPaise, noDays?.arrearsExtraPaise]).toEqual([undefined, undefined]);
	});
});

describe('the payslip (XA-D3)', () => {
	it('prints the top-up on a line of its own, naming the days, and nothing when there is none', () => {
		const row = {
			employeeId: 'emp_rina',
			grossPaise: 1_906_666,
			arrearsPaise: 200_000,
			arrearsExtraPaise: 6_666,
			arrearsExtraDays: [
				{ month: '2026-11', day: '2026-11-15', paise: 6_000 },
				{ month: '2026-11', day: '2026-11-15', paise: 666 },
			],
		} as unknown as PayrollRow;
		const text = JSON.stringify(payslipData({ month: '2026-12', row, earlier: [], employee: rina() } as never));
		expect(text).toContain('"head":"Extra-day arrears (15 Nov 2026)"');
		const none = JSON.stringify(
			payslipData({
				month: '2026-12',
				row: { ...row, arrearsExtraPaise: undefined, arrearsExtraDays: undefined },
				earlier: [],
				employee: rina(),
			} as never),
		);
		expect(none).toContain('"head":"Extra-day arrears"');
	});
});
