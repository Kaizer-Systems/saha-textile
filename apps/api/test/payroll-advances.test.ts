import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Employee, PayrollAdvance } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';

/** Advances and loans to employees (accounts brief S9): given from cash or bank, recovered through payroll. */

const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
const refusal = (code: string) => ({ response: { message: code } });
const clerk = { userId: 'adm_clerk', permissions: ['accounts.post'] } as never;

const person = (id: string, name: string, over: Partial<Employee> = {}) =>
	({
		id,
		name,
		locationId: 'loc_bar',
		leftOn: null,
		advanceDueINR: 0,
		advancePerMonthINR: 0,
		version: 4,
		...over,
	}) as Employee;
const PRIYA = person('emp_priya', 'Priya', { advanceDueINR: 3_000, advancePerMonthINR: 1_000 });
const GIVEN: PayrollAdvance = {
	id: 'adv_1',
	employeeId: 'emp_priya',
	givenOn: '2026-09-03',
	amountPaise: 500_000,
	ledgerId: 'led_cash',
	voucherId: 'jv_adv',
	note: 'For her sister’s wedding',
	createdBy: 'adm_clerk',
	createdAt: '2026-09-03T06:00:00.000Z',
};
const runOf = (month: string, status: string, advancePaise: number, employeeId = 'emp_priya') =>
	({ month, status, rows: [{ employeeId, advancePaise }] }) as never;
/** October posted and November paid, ₹1,000 each; December's draft doesn't count yet. */
const RUNS = [
	runOf('2026-10', 'posted', 100_000),
	runOf('2026-11', 'paid', 100_000),
	runOf('2026-12', 'draft', 100_000),
	// Someone else's run row, and a posted month with nothing recovered from her.
	runOf('2026-08', 'posted', 0),
];

function build(
	options: {
		employees?: Employee[];
		given?: PayrollAdvance[];
		runs?: unknown[];
		ledgers?: Record<string, unknown>[];
		/** What holds the advance's entry where it stands. */
		hold?: string;
	} = {},
) {
	const people = new Map((options.employees ?? [PRIYA, person('emp_meera', 'Meera')]).map((e) => [e.id, e]));
	const given = [...(options.given ?? [GIVEN])];
	const employees = {
		list: async () => [...people.values()],
		get: async (id: string) => people.get(id) ?? null,
		save: vi.fn(async (e: Employee, _version: number, _context?: unknown) => {
			people.set(e.id, e);
			return e;
		}),
	};
	const advances = {
		list: vi.fn(async (employeeId?: string) => given.filter((g) => !employeeId || g.employeeId === employeeId)),
		insert: vi.fn(async (advance: PayrollAdvance, _context?: unknown) => void given.push(advance)),
		markUndone: vi.fn(async (id: string, undone: PayrollAdvance['undone'], _context?: unknown) => {
			const row = given.find((g) => g.id === id && !g.undone);
			if (row) given[given.indexOf(row)] = { ...row, undone };
			return !!row;
		}),
	};
	const ledger = {
		// The cash box an advance is paid from sits under the group that plays "cash in hand", as in the real chart.
		chart: async () => ({
			groups: [{ id: 'g_cash', systemKey: 'cash_in_hand' }],
			ledgers: [
				...(options.ledgers ?? [{ id: 'led_staff_advance', roles: ['staff_advance'] }]),
				{ id: 'led_cash', groupId: 'g_cash', name: 'Shop cash', active: true },
			],
		}),
		post: vi.fn(async (_request: unknown, _context: unknown, _by: string | null) => ({ id: 'jv_new' })),
		undoHold: vi.fn(async (_keys: readonly string[], _on: string, _today?: string) => options.hold ?? null),
		undoByKeys: vi.fn(async (..._args: unknown[]): Promise<{ id: string } | null> => ({ id: 'jv_undo' })),
	};
	const cash = {
		leaves: vi.fn(async (id: string, _principal?: unknown) => ({ id })),
		answerFor: async () => null,
	};
	const service = new PayrollAdvancesService(
		employees as never,
		advances as never,
		{ list: async () => options.runs ?? RUNS } as never,
		ledger as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		// The box is at a place the giver works at, and the payment within the day's limit (payroll-cash-limit.test.ts).
		cash as never,
	);
	return { service, employees, advances, ledger, people, cash };
}

describe('an advance’s schedule (S9)', () => {
	it('shows what posted payrolls recovered, then the monthly amount planned until nothing is left', async () => {
		const schedule = await build().service.schedule('emp_priya');
		expect(schedule).toMatchObject({
			employeeId: 'emp_priya',
			name: 'Priya',
			perMonthPaise: 100_000,
			leftPaise: 300_000,
			given: [GIVEN],
		});
		expect(schedule.rows.map((r) => [r.month, r.how, r.leftPaise])).toEqual([
			['2026-09', 'none', 500_000],
			['2026-10', 'payroll', 400_000],
			['2026-11', 'payroll', 300_000],
			['2026-12', 'planned', 200_000],
			['2027-01', 'planned', 100_000],
			['2027-02', 'planned', 0],
		]);
	});

	it('plans from the first month when no payroll is posted yet, and refuses someone who isn’t on the books', async () => {
		const unposted = await build({ runs: [runOf('2026-10', 'draft', 100_000)] }).service.schedule('emp_priya');
		expect(unposted.rows[0]).toMatchObject({ month: '2026-09', how: 'planned', recoveredPaise: 100_000 });
		const missing = build().service.schedule('emp_gone');
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('employee_not_found'));
	});

	it('lists only the people who have been given an advance', async () => {
		expect((await build().service.list()).map((s) => s.employeeId)).toEqual(['emp_priya']);
	});
});

describe('giving an advance (S9)', () => {
	const give = (over: Record<string, unknown> = {}) =>
		({
			amountINR: 2_000,
			givenOn: '2026-12-01',
			ledgerId: 'led_cash',
			perMonthINR: 1_500,
			note: '',
			version: 4,
			...over,
		}) as never;

	it('pays it from cash or bank to Staff advance, records it and adds it to what payroll recovers, in one go', async () => {
		const { service, ledger, advances, employees, people } = build();
		const schedule = await service.give('emp_priya', give(), clerk, now);
		const request = ledger.post.mock.calls[0]?.[0] as { source: { id: string }; idempotencyKey: string };
		expect(request).toMatchObject({
			kind: 'payment',
			date: '2026-12-01',
			narration: 'Advance to Priya',
			source: { type: 'payrollAdvance', number: null },
			lines: [
				{ ledger: { id: 'led_staff_advance' }, locationId: 'loc_bar', debitPaise: 200_000 },
				{ ledger: { id: 'led_cash' }, locationId: 'loc_bar', creditPaise: 200_000 },
			],
		});
		expect(request.source.id).toMatch(/^adv_/);
		expect(request.idempotencyKey).toBe(`payrollAdvance:${request.source.id}`);
		expect(ledger.post.mock.calls[0]?.[1]).toEqual({ session: 'tx' });
		expect(ledger.post.mock.calls[0]?.[2]).toBe('adm_clerk');
		expect(advances.insert).toHaveBeenCalledWith(
			{
				id: request.source.id,
				employeeId: 'emp_priya',
				givenOn: '2026-12-01',
				amountPaise: 200_000,
				ledgerId: 'led_cash',
				voucherId: 'jv_new',
				note: '',
				inCash: true,
				perMonth: { setINR: 1_500, beforeINR: 1_000 },
				createdBy: 'adm_clerk',
				createdAt: at,
			},
			{ session: 'tx' },
		);
		expect(employees.save).toHaveBeenCalledWith(expect.objectContaining({ updatedAt: at }), 4, { session: 'tx' });
		expect(people.get('emp_priya')).toMatchObject({ advanceDueINR: 5_000, advancePerMonthINR: 1_500 });
		expect(schedule.given).toHaveLength(2);
		expect(schedule.perMonthPaise).toBe(150_000);
		const nobody = build();
		await nobody.service.give('emp_priya', give(), undefined);
		expect(nobody.ledger.post.mock.calls[0]?.[2]).toBeNull();
		expect(nobody.ledger.post.mock.calls[0]?.[0]).not.toHaveProperty('late');
	});

	it('hands the books the later day it is to be booked on, when its own month is closed', async () => {
		const { service, ledger } = build();
		await service.give('emp_priya', give({ bookOn: '2026-12-02' }), clerk, now);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({ date: '2026-12-01', late: { bookOn: '2026-12-02' } });
	});

	it('refuses a stale employee, someone who has left, and books without a staff advance ledger', async () => {
		const stale = build().service.give('emp_priya', give({ version: 3 }), clerk);
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		await expect(stale).rejects.toMatchObject(refusal('employee_changed'));
		const left = build({ employees: [person('emp_priya', 'Priya', { leftOn: '2026-11-30' })] }).service.give(
			'emp_priya',
			give(),
			clerk,
		);
		await expect(left).rejects.toBeInstanceOf(BadRequestException);
		await expect(left).rejects.toMatchObject(refusal('employee_has_left'));
		await expect(build({ ledgers: [] }).service.give('emp_priya', give(), clerk)).rejects.toMatchObject(
			refusal('books_not_set_up'),
		);
		await expect(build().service.give('emp_gone', give(), clerk)).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('undoing an advance given by mistake', () => {
	/** ₹12,000 given on 1 December at ₹2,000 a month, nothing taken back yet. */
	const MISTAKE: PayrollAdvance = {
		...GIVEN,
		id: 'adv_12000',
		givenOn: '2026-12-01',
		amountPaise: 1_200_000,
		voucherId: 'jv_12000',
		perMonth: { setINR: 2_000, beforeINR: 0 },
		createdAt: '2026-12-01T05:00:00.000Z',
	};
	const owing = (advanceDueINR: number, over: Partial<Employee> = {}) =>
		person('emp_priya', 'Priya', { advanceDueINR, advancePerMonthINR: 2_000, ...over });
	const undone = (over: Parameters<typeof build>[0] = {}) =>
		build({ employees: [owing(12_000)], given: [MISTAKE], runs: [], ...over });
	const why = { reason: 'Entered twice' };
	const accountant = { userId: 'adm_acc', permissions: ['payroll.post', 'accounts.lock'] } as never;

	it('turns its payment round, takes it off what the person owes and lists it apart, in one go', async () => {
		const { service, ledger, advances, employees, people, cash } = undone();
		const schedule = await service.undo('emp_priya', 'adv_12000', why, accountant, now);
		expect(ledger.undoHold).toHaveBeenCalledWith(['payrollAdvance:adv_12000'], '2026-12-01', '2026-12-01');
		expect(cash.leaves).toHaveBeenCalledWith('led_cash', accountant);
		expect(ledger.undoByKeys).toHaveBeenCalledWith(
			['payrollAdvance:adv_12000'],
			{ on: '2026-12-01', reason: 'Advance to Priya undone: Entered twice' },
			{ session: 'tx' },
			'adm_acc',
			true,
		);
		const record = { on: '2026-12-01', reason: 'Entered twice', at, by: 'adm_acc', voucherId: 'jv_undo' };
		expect(advances.markUndone).toHaveBeenCalledWith('adv_12000', record, { session: 'tx' });
		expect(employees.save).toHaveBeenCalledWith(expect.objectContaining({ updatedAt: at }), 4, { session: 'tx' });
		expect(people.get('emp_priya')).toMatchObject({ advanceDueINR: 0, advancePerMonthINR: 0 });
		expect(schedule).toMatchObject({ leftPaise: 0, perMonthPaise: 0, given: [], rows: [] });
		expect(schedule.undone).toEqual([{ ...MISTAKE, undone: record }]);
		// Nobody owes it, so the list of advances leaves the person out.
		expect(await service.list()).toEqual([]);
	});

	it('on the day asked, by someone unnamed, and when the entry was never in the books', async () => {
		const { service, ledger, advances } = undone();
		ledger.undoByKeys.mockResolvedValueOnce(null);
		await service.undo(
			'emp_priya',
			'adv_12000',
			{ ...why, on: '2026-12-10' },
			undefined,
			new Date('2026-12-20T06:00:00.000Z'),
		);
		expect(ledger.undoHold).toHaveBeenCalledWith(['payrollAdvance:adv_12000'], '2026-12-10', '2026-12-20');
		expect(ledger.undoByKeys.mock.calls[0]?.slice(1)).toEqual([
			{ on: '2026-12-10', reason: 'Advance to Priya undone: Entered twice' },
			{ session: 'tx' },
			null,
			false,
		]);
		expect(advances.markUndone.mock.calls[0]?.[1]).toMatchObject({ on: '2026-12-10', by: null, voucherId: null });
	});

	it('answers a second press with the one undo, and one of two at the same moment too', async () => {
		const { service, ledger, employees, advances, people } = undone();
		const first = await service.undo('emp_priya', 'adv_12000', why, accountant, now);
		expect(await service.undo('emp_priya', 'adv_12000', why, accountant, now)).toEqual(first);
		expect(ledger.undoByKeys).toHaveBeenCalledTimes(1);
		expect(employees.save).toHaveBeenCalledTimes(1);

		// The other copy undid it between this one's reading and its own transaction.
		const race = undone();
		race.advances.markUndone.mockImplementationOnce(async (id) => {
			await race.advances.markUndone(id, {
				on: '2026-12-01',
				reason: 'Theirs',
				at,
				by: 'adm_b',
				voucherId: 'jv_b',
			});
			race.people.set('emp_priya', owing(0, { version: 5 }));
			return false;
		});
		const theirs = await race.service.undo('emp_priya', 'adv_12000', why, accountant, now);
		expect(theirs.undone[0]?.undone?.reason).toBe('Theirs');
		expect(race.employees.save).not.toHaveBeenCalled();

		// Someone changed the person for another reason: nothing is undone, and the screen reads them again.
		const changed = undone();
		changed.advances.markUndone.mockResolvedValueOnce(false);
		await expect(changed.service.undo('emp_priya', 'adv_12000', why, accountant, now)).rejects.toMatchObject(
			refusal('employee_changed'),
		);
		expect([advances.markUndone.mock.calls.length, people.get('emp_priya')?.advanceDueINR]).toEqual([1, 0]);
	});

	it('refuses one partly taken back, one an approved payroll is about to take, and what holds its entry', async () => {
		const refused = async (options: Parameters<typeof build>[0], id = 'adv_12000') => {
			const { service, ledger, advances } = undone(options);
			const response = await service.undo('emp_priya', id, why, accountant, now).then(
				() => null,
				(error: { getResponse: () => unknown }) => error.getResponse(),
			);
			expect(ledger.undoByKeys).not.toHaveBeenCalled();
			expect(advances.markUndone).not.toHaveBeenCalled();
			return response;
		};
		// ₹2,000 taken by November's payroll: ₹10,000 left.
		expect(await refused({ employees: [owing(10_000)] })).toMatchObject({
			message: 'advance_undo_taken_back',
			issues: [{ params: { takenINR: 2_000 } }],
		});
		expect(await refused({ runs: [runOf('2026-12', 'approved', 200_000)] })).toMatchObject({
			message: 'employee_advance_in_run',
		});
		expect(await refused({ hold: 'undo_cash_sheet_closed' })).toMatchObject({ message: 'undo_cash_sheet_closed' });
		expect(await refused({}, 'adv_gone')).toMatchObject({ message: 'advance_not_found' });
		for (const id of ['adv_over_2026-11_emp_priya', 'adv_short_sheet_1'])
			expect(await refused({ given: [{ ...MISTAKE, id }] }, id)).toMatchObject({
				message: 'advance_undo_not_given',
			});
	});

	it('leaves the other advances’ schedule right after one of them is undone', async () => {
		// November's ₹12,000 undone; December's ₹5,000 stands with the ₹2,000 a payroll took before it: ₹3,000 left.
		const november = { ...MISTAKE, givenOn: '2026-10-05', createdAt: '2026-10-05T05:00:00.000Z' };
		const december: PayrollAdvance = {
			...MISTAKE,
			id: 'adv_5000',
			givenOn: '2026-12-05',
			amountPaise: 500_000,
			perMonth: { setINR: 1_000, beforeINR: 2_000 },
			createdAt: '2026-12-05T05:00:00.000Z',
		};
		const { service } = undone({
			employees: [owing(15_000, { advancePerMonthINR: 1_000 })],
			given: [november, december],
			runs: [runOf('2026-11', 'posted', 200_000)],
		});
		const schedule = await service.undo(
			'emp_priya',
			'adv_12000',
			why,
			accountant,
			new Date('2026-12-20T06:00:00.000Z'),
		);
		expect([schedule.leftPaise, schedule.perMonthPaise]).toEqual([300_000, 100_000]);
		expect(schedule.rows.map((r) => [r.month, r.givenPaise, r.recoveredPaise, r.leftPaise])).toEqual([
			['2026-12', 500_000, 100_000, 200_000],
			['2027-01', 0, 100_000, 100_000],
			['2027-02', 0, 100_000, 0],
		]);
		expect((await service.list()).map((s) => [s.given.length, s.undone.length])).toEqual([[1, 1]]);
	});
});
