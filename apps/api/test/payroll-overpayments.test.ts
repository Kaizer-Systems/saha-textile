import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Employee, PayrollAdvance } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/**
 * Audit F-20 with audit 2's C-09 (12 Dec 2026): a month already run is never worked out again. Someone paid for more
 * days than they were employed is listed with the month's figures (what Form 16 and the 24Q show, for the CA); the money
 * paid over is booked once as due from them (Staff advance Dr, Salaries and wages Cr, on the day recorded) and the
 * payroll recovers it like an advance within the deduction limit of the payroll rules; from someone who has left it is
 * received back or written off with the reason.
 */

const at = '2027-04-10T06:00:00.000Z';
const now = new Date(at);
const ca = { userId: 'adm_ca', permissions: ['accounts.post'] } as never;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;

const person = (id: string, name: string, over: Partial<Employee> = {}) =>
	({
		id,
		name,
		locationId: 'loc_bar',
		joinedOn: '2025-04-01',
		leftOn: null,
		advanceDueINR: 0,
		advancePerMonthINR: 0,
		version: 2,
		...over,
	}) as Employee;
/** Audit 2's leaver: left on 15 March, paid all 31 days; two April joiners paid 30 days; one paid right. */
const LEAVER = person('emp_e003', 'Ritu', { leftOn: '2027-03-15' });
const JOINER = person('emp_new', 'Sumon', { joinedOn: '2027-04-23', advanceDueINR: 500, advancePerMonthINR: 250 });
const RIGHT = person('emp_ok', 'Mitali');
const row = (employeeId: string, paidDays: number, over: Record<string, unknown> = {}) => ({
	employeeId,
	paidDays,
	locationId: 'loc_shop',
	netPaise: 70_000_00,
	grossPaise: 75_000_00,
	tdsPaise: 2_500_00,
	...over,
});
const RUNS = [
	{ month: '2027-03', status: 'paid', rows: [row('emp_e003', 31), row('emp_ok', 31), row('emp_gone', 31)] },
	{ month: '2027-04', status: 'posted', rows: [row('emp_new', 30, { netPaise: 30_000_00 })] },
	// A draft is worked out again before it is paid: never listed.
	{ month: '2027-05', status: 'draft', rows: [row('emp_new', 31)] },
];

function build(
	options: { employees?: Employee[]; given?: PayrollAdvance[]; ledgers?: unknown[]; runs?: unknown[] } = {},
) {
	const people = new Map((options.employees ?? [LEAVER, JOINER, RIGHT]).map((e) => [e.id, e]));
	const given = [...(options.given ?? [])];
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
	};
	const ledger = {
		chart: async () => ({
			groups: [
				{ id: 'g_ind', systemKey: 'indirect_expenses' },
				{ id: 'g_bank', systemKey: 'bank_accounts' },
				{ id: 'g_cash', systemKey: 'cash_in_hand' },
			],
			ledgers: options.ledgers ?? [
				{ id: 'led_staff_advance', roles: ['staff_advance'], active: true },
				{ id: 'led_salaries', groupId: 'g_ind', name: 'Salaries and wages', active: true },
				{ id: 'led_hdfc', groupId: 'g_bank', name: 'HDFC', active: true },
				{ id: 'led_till', groupId: 'g_cash', name: 'Cash', active: true },
			],
		}),
		post: vi.fn(async (_request: unknown, _context: unknown, _by: string | null) => ({ id: 'jv_over' })),
		saveLedger: vi.fn(),
		addLedger: vi.fn(async (write: { name: string }) => ({ id: `led_${write.name.length}` })),
	};
	const service = new PayrollAdvancesService(
		employees as never,
		advances as never,
		{ list: async () => options.runs ?? RUNS } as never,
		ledger as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		// The box is at a place the giver works at, and the payment within the day's limit (payroll-cash-limit.test.ts).
		{ leaves: async (id: string) => ({ id }), answerFor: async () => null } as never,
		dateRulesOver(),
	);
	return { service, employees, advances, ledger, people };
}

describe('people paid for days they were not employed (F-20)', () => {
	it('lists them from the months run, newest first, with the month’s figures for Form 16 and the 24Q', async () => {
		const { service } = build();
		expect(await service.overpayments()).toEqual([
			{
				month: '2027-04',
				employeeId: 'emp_new',
				name: 'Sumon',
				paidDays: 30,
				daysEmployed: 8,
				netPaise: 30_000_00,
				grossPaise: 75_000_00,
				tdsPaise: 2_500_00,
				recordedPaise: null,
				hasLeft: false,
			},
			{
				month: '2027-03',
				employeeId: 'emp_e003',
				name: 'Ritu',
				paidDays: 31,
				daysEmployed: 15,
				netPaise: 70_000_00,
				grossPaise: 75_000_00,
				tdsPaise: 2_500_00,
				recordedPaise: null,
				hasLeft: true,
			},
		]);
	});

	it('books the money paid over once, today, as due from them, recovered by the payroll like an advance', async () => {
		const { service, ledger, advances, people } = build();
		const write = { amountINR: 6_000, perMonthINR: 2_000, note: 'Paid 30 days, joined on the 23rd', version: 2 };
		const schedule = await service.recordOverpayment('2027-04', 'emp_new', write, ca, now);
		expect(ledger.post).toHaveBeenCalledWith(
			{
				kind: 'journal',
				date: '2027-04-10',
				narration: 'Paid over to Sumon for 2027-04, to recover: Paid 30 days, joined on the 23rd',
				source: { type: 'payrollOverpayment', id: 'adv_over_2027-04_emp_new', number: null },
				idempotencyKey: 'payrollOverpayment:adv_over_2027-04_emp_new',
				mayPostWhenClosed: false,
				lines: [
					{ ledger: { id: 'led_staff_advance' }, locationId: 'loc_shop', debitPaise: 6_000_00 },
					{ ledger: { id: 'led_salaries' }, locationId: 'loc_shop', creditPaise: 6_000_00 },
				],
			},
			{ session: 'tx' },
			'adm_ca',
		);
		expect(advances.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				id: 'adv_over_2027-04_emp_new',
				givenOn: '2027-04-10',
				amountPaise: 6_000_00,
				ledgerId: 'led_salaries',
				voucherId: 'jv_over',
				note: 'Paid over for 2027-04: Paid 30 days, joined on the 23rd',
			}),
			{ session: 'tx' },
		);
		// The run recovers ₹2,000 a month, within the payroll rules' deduction limit, on top of ₹500 owed already.
		expect(people.get('emp_new')).toMatchObject({ advanceDueINR: 6_500, advancePerMonthINR: 2_000 });
		expect(schedule.leftPaise).toBe(6_500_00);
		expect((await service.overpayments())[0]?.recordedPaise).toBe(6_000_00);
	});

	it('keeps a leaver’s money due without a monthly recovery: no later run pays them', async () => {
		const { service, people, ledger } = build();
		const write = { amountINR: 36_129, perMonthINR: 5_000, note: 'Left on 15 March, paid 31 days', version: 2 };
		await service.recordOverpayment('2027-03', 'emp_e003', write, undefined, now);
		expect(people.get('emp_e003')).toMatchObject({ advanceDueINR: 36_129, advancePerMonthINR: 0 });
		expect(ledger.post.mock.calls[0]?.[2]).toBeNull();
	});

	it('refuses a stale person, a month not overpaid, a second recording, more than was paid, and no staff advance', async () => {
		const write = { amountINR: 100, perMonthINR: 50, note: 'Paid over', version: 2 };
		const stale = await build()
			.service.recordOverpayment('2027-04', 'emp_new', { ...write, version: 1 }, ca, now)
			.catch((e: unknown) => e);
		expect([stale instanceof ConflictException, code(stale)]).toEqual([true, 'employee_changed']);
		const right = await build()
			.service.recordOverpayment('2027-03', 'emp_ok', write, ca, now)
			.catch((e: unknown) => e);
		expect([right instanceof NotFoundException, code(right)]).toEqual([true, 'payroll_overpayment_not_found']);
		const unknown = await build()
			.service.recordOverpayment('2027-03', 'emp_nobody', write, ca, now)
			.catch((e: unknown) => e);
		expect(code(unknown)).toBe('employee_not_found');
		const recorded = {
			id: 'adv_over_2027-04_emp_new',
			employeeId: 'emp_new',
			givenOn: '2027-04-09',
			amountPaise: 100,
			ledgerId: 'led_salaries',
			voucherId: 'jv_1',
			note: '',
			createdBy: null,
			createdAt: at,
		};
		const twice = await build({ given: [recorded] })
			.service.recordOverpayment('2027-04', 'emp_new', write, ca, now)
			.catch((e: unknown) => e);
		expect([twice instanceof ConflictException, code(twice)]).toEqual([true, 'payroll_overpayment_recorded']);
		const over = await build()
			.service.recordOverpayment('2027-04', 'emp_new', { ...write, amountINR: 30_000.01 }, ca, now)
			.catch((e: unknown) => e);
		expect([over instanceof BadRequestException, code(over)]).toEqual([true, 'payroll_overpayment_over_net']);
		const noBooks = await build({ ledgers: [] })
			.service.recordOverpayment('2027-04', 'emp_new', write, ca, now)
			.catch((e: unknown) => e);
		expect(code(noBooks)).toBe('books_not_set_up');
	});
});

describe('settling what someone who has left owes (F-20)', () => {
	const owing = person('emp_e003', 'Ritu', { leftOn: '2027-03-15', advanceDueINR: 36_129 });

	it('takes the money received back into a bank or cash, and leaves the rest owed', async () => {
		const { service, ledger, people } = build({ employees: [owing] });
		const write = {
			how: 'collected' as const,
			amountINR: 20_000,
			on: '2027-04-08',
			ledgerId: 'led_hdfc',
			reason: 'Repaid by bank transfer',
			version: 2,
		};
		const schedule = await service.settleOverpayment('emp_e003', write, ca, now);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			kind: 'receipt',
			date: '2027-04-08',
			narration: 'Ritu: owed after leaving, received back · Repaid by bank transfer',
			lines: [
				{ ledger: { id: 'led_hdfc' }, locationId: 'loc_bar', debitPaise: 20_000_00 },
				{ ledger: { id: 'led_staff_advance' }, locationId: 'loc_bar', creditPaise: 20_000_00 },
			],
		});
		expect(people.get('emp_e003')?.advanceDueINR).toBe(16_129);
		expect(schedule.leftPaise).toBe(16_129_00);
		const cash = build({ employees: [owing] });
		await cash.service.settleOverpayment('emp_e003', { ...write, ledgerId: 'led_till' }, undefined, now);
		expect(cash.ledger.post.mock.calls[0]?.[2]).toBeNull();
		expect(cash.ledger.post.mock.calls[0]?.[0]).not.toHaveProperty('late');
		const closed = build({ employees: [owing] });
		await closed.service.settleOverpayment('emp_e003', { ...write, bookOn: '2027-04-09' }, ca, now);
		expect(closed.ledger.post.mock.calls[0]?.[0]).toMatchObject({
			date: '2027-04-08',
			late: { bookOn: '2027-04-09' },
		});
	});

	it('writes off what will not come back, with its reason, to its own expense made at first use', async () => {
		const { service, ledger, people } = build({ employees: [owing] });
		await service.settleOverpayment(
			'emp_e003',
			{
				how: 'written_off',
				amountINR: 36_129,
				on: '2027-04-10',
				ledgerId: null,
				reason: 'Not traceable',
				version: 2,
			},
			ca,
			now,
		);
		expect(ledger.addLedger).toHaveBeenCalledWith(
			{ name: 'Salary overpaid, written off', groupId: 'g_ind', active: true, expectedUpdatedAt: null },
			'adm_ca',
			[],
			'led_payroll_overpaymentWrittenOff',
		);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			kind: 'journal',
			narration: 'Ritu: owed after leaving, written off · Not traceable',
		});
		expect(people.get('emp_e003')?.advanceDueINR).toBe(0);
	});

	it('receives back what someone on the roll is to repay in cash, and only that part', async () => {
		const short = person('emp_on', 'On roll', { advanceDueINR: 900, repayInCashINR: 400 });
		const write = {
			how: 'collected' as const,
			amountINR: 150,
			on: '2027-04-08',
			ledgerId: 'led_till',
			reason: 'Paid at the counter',
			version: 2,
		};
		const { service, people, ledger } = build({ employees: [short] });
		const schedule = await service.settleOverpayment('emp_on', write, ca, now);
		expect(people.get('emp_on')).toMatchObject({ advanceDueINR: 750, repayInCashINR: 250 });
		expect([schedule.leftPaise, schedule.inCashPaise]).toEqual([75_000, 25_000]);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			narration: 'On roll: owed in cash, received back · Paid at the counter',
		});
		const over = await build({ employees: [short] })
			.service.settleOverpayment('emp_on', { ...write, amountINR: 400.02 }, ca, now)
			.catch((e: unknown) => code(e));
		expect(over).toBe('payroll_overpayment_over_due');
	});

	it('is not settled below what an approved payroll is about to take of it: that payroll is posted first', async () => {
		const run = {
			month: '2027-04',
			status: 'approved',
			rows: [{ employeeId: 'emp_e003', advancePaise: 6_000_00 }],
		};
		const { service, ledger, people } = build({ employees: [owing], runs: [run] });
		const settle = (amountINR: number) =>
			service.settleOverpayment(
				'emp_e003',
				{ how: 'collected', amountINR, on: '2027-04-08', ledgerId: 'led_hdfc', reason: 'Repaid', version: 2 },
				ca,
				now,
			);
		// ₹36,129 is owed; ₹6,000 of it is in the approved run.
		await expect(settle(30_130)).rejects.toMatchObject({
			response: {
				message: 'employee_advance_in_run',
				issues: [{ params: { month: '2027-04', askedINR: 6_000 } }],
			},
		});
		expect(ledger.post).not.toHaveBeenCalled();
		await settle(30_129);
		expect(people.get('emp_e003')?.advanceDueINR).toBe(6_000);
	});

	it('counts someone as gone only once their last day is behind them', async () => {
		const settle = (leftOn: string) =>
			build({ employees: [{ ...owing, leftOn }] })
				.service.settleOverpayment(
					'emp_e003',
					{ how: 'written_off', amountINR: 1, on: '2027-04-08', ledgerId: null, reason: 'Kept', version: 2 },
					ca,
					now,
				)
				.then(() => 'settled')
				.catch((e: unknown) => code(e));
		// `now` is 10 April 2027 in India.
		expect(await Promise.all(['2027-04-09', '2027-04-10', '2027-05-31'].map(settle))).toEqual([
			'settled',
			'payroll_overpayment_on_roll',
			'payroll_overpayment_on_roll',
		]);
	});

	it('refuses someone still on the roll, more than is owed, a day it can’t be, a stale person, a ledger not money, no books', async () => {
		const write = {
			how: 'collected' as const,
			amountINR: 100,
			on: '2027-04-08',
			ledgerId: 'led_hdfc',
			reason: 'Repaid',
			version: 2,
		};
		const settle = (employees: Employee[], over: Record<string, unknown> = {}, ledgers?: unknown[]) =>
			build({ employees, ...(ledgers ? { ledgers } : {}) })
				.service.settleOverpayment(employees[0]?.id ?? 'x', { ...write, ...over }, ca, now)
				.catch((e: unknown) => code(e));
		expect(await settle([person('emp_on', 'On roll', { advanceDueINR: 500 })])).toBe('payroll_overpayment_on_roll');
		expect(await settle([owing], { amountINR: 36_129.02 })).toBe('payroll_overpayment_over_due');
		// It is 10 April 2027, and they joined on 1 April 2025: paid back on a day between the two.
		for (const [on, refused] of [
			['2027-04-11', 'paid_in_future'],
			['2025-03-31', 'date_before_event'],
		] as const)
			expect(
				await refusedDay(
					build({ employees: [owing] }).service.settleOverpayment(owing.id, { ...write, on }, ca, now),
				),
			).toEqual({
				code: refused,
				path: 'on',
				field: 'payroll.advanceSettledOn',
				sent: on,
				first: '2025-04-01',
				last: '2027-04-10',
			});
		// ₹20,000 given on 5 January and ₹20,000 on 8 March; ₹3,871 has come back, so January's is still open.
		const given = ['2027-01-05', '2027-03-08'].map(
			(givenOn) =>
				({ id: `adv_${givenOn}`, employeeId: owing.id, givenOn, amountPaise: 20_000_00 }) as PayrollAdvance,
		);
		const back = (on: string, person = owing) =>
			refusedDay(
				build({ employees: [person], given }).service.settleOverpayment(owing.id, { ...write, on }, ca, now),
			);
		expect(await back('2027-01-04')).toMatchObject({ code: 'date_before_event', first: '2027-01-05' });
		expect(await back('2027-01-05')).toBe('taken');
		// Once ₹20,000 has come back only March's is owed.
		const less = { ...owing, advanceDueINR: 20_000 };
		expect(await back('2027-03-07', less)).toMatchObject({ code: 'date_before_event', first: '2027-03-08' });
		expect(await back('2027-03-08', less)).toBe('taken');
		expect(await settle([owing], { version: 1 })).toBe('employee_changed');
		expect(await settle([owing], { ledgerId: 'led_salaries' })).toBe('cash_move_needs_bank');
		expect(await settle([owing], {}, [])).toBe('books_not_set_up');
	});
});
