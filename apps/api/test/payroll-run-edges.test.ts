import type { Employee, ExpenseClaim, PayrollRow, PayrollRun, PayslipFacts } from '@saha-textile/contracts';
import {
	type CommissionRunPlan,
	SALES_COMMISSION_COUNTS_2026,
	financialYearMonths,
	istDay,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { approvedRunAsking } from '../src/payroll/payroll.service';
import { HEAD, NOW, countedBooks, memoryStores, payrollDesk, person, sheetOf, step } from './payroll-desk';
import { STEP } from './steps';

/**
 * A month's run beside everything it reads: Sales commission and staff claims paid with the salary, a login linked at
 * the same moment, a sheet no longer locked, the way back from a posted run, and a year's bonus undone.
 */

const MONTH = '2026-11';
const refusal = (code: string, status = 400) => ({ status, response: { message: code } });
/** ₹20,000 a month at Barasat; ₹2,000 of an advance comes off each month's pay. */
const ASHA = person('emp_asha', { advanceDueINR: 3_000, advancePerMonthINR: 2_000 });
const BINA = person('emp_bina', { locationId: 'loc_shop' });
/** The constructor's services after the first nine, by name. */
interface Beside {
	commission?: unknown;
	statutory?: unknown;
	salaryTds?: unknown;
	claims?: unknown;
}
const beside = ({ commission = null, statutory = null, salaryTds = null, claims = null }: Beside) => [
	null,
	null,
	commission,
	statutory,
	salaryTds,
	null,
	claims,
];

function desk(
	people: Employee[] = [ASHA, BINA],
	options: Beside & {
		/** Whose days the sheets hold, when that isn't the same as who is on record now. */
		counted?: Employee[];
		rules?: ReturnType<typeof rulesOf>;
		roles?: { id: string; groupId: string; name: string; roles: string[] }[];
	} = {},
) {
	const stores = memoryStores(
		people,
		['2026-10', MONTH, '2026-12'].map((month) => sheetOf(month, options.counted ?? people)),
	);
	const books = countedBooks(options.roles);
	const payroll = payrollDesk({
		stores,
		books,
		more: beside(options),
		...(options.rules ? { rules: options.rules } : {}),
	});
	const upTo = async (status: 'draft' | 'approved' | 'posted' | 'paid', month = MONTH) => {
		await payroll.prepare(month, NOW);
		for (const to of ['approved', 'posted', 'paid'] as const) {
			if (status === 'draft') break;
			await step(payroll, month, to);
			if (to === status) break;
		}
		return (await stores.runs.get(month)) as PayrollRun;
	};
	return { stores, books, payroll, upTo };
}
const amounts = (books: ReturnType<typeof countedBooks>, key: string) =>
	(books.entries.get(key)?.lines ?? []).map((l) => [
		l.ledger.id,
		l.locationId,
		(l.debitPaise ?? 0) - (l.creditPaise ?? 0),
	]);

describe('a run with nobody on it', () => {
	it('stays a draft: approved alone or with Publish it is refused, and it is prepared again once somebody is counted', async () => {
		const { payroll, stores } = desk([ASHA], { counted: [] });
		const empty = await payroll.prepare(MONTH, NOW);
		expect(empty.rows).toEqual([]);
		const approve = { to: 'approved', version: empty.version, bankLedgerId: null, paidOn: null } as const;
		for (const how of [approve, { ...approve, publish: { keepFigures: [] } }])
			await expect(payroll.step(MONTH, how, HEAD, NOW)).rejects.toMatchObject(refusal('payroll_wrong_step'));
		expect(await stores.runs.get(MONTH)).toEqual(empty);
		await stores.attendance.save(sheetOf(MONTH, [ASHA]), 0);
		expect((await payroll.prepare(MONTH, NOW)).rows).toHaveLength(1);
		expect((await step(payroll, MONTH, 'approved')).status).toBe('approved');
	});

	it('is never what a draft turns into on its way to the approval: with its people gone from the sheet it is prepared again', async () => {
		const { payroll, stores, upTo } = desk([ASHA]);
		const draft = await upTo('draft');
		await stores.attendance.save(sheetOf(MONTH, []), 0);
		await expect(step(payroll, MONTH, 'approved')).rejects.toMatchObject({
			response: { message: 'payroll_prepare_again' },
		});
		expect(await stores.runs.get(MONTH)).toEqual(draft);
	});
});

describe('a run that pays nobody anything', () => {
	it('is posted, undone, posted again and marked paid without an entry, each payslip with its number', async () => {
		const { payroll, stores, books } = desk();
		await stores.attendance.save(sheetOf(MONTH, [ASHA, BINA], { emp_asha: 0, emp_bina: 0 }), 0);
		expect((await payroll.prepare(MONTH, NOW)).rows.map((r) => r.netPaise)).toEqual([0, 0]);
		await step(payroll, MONTH, 'approved');
		const posted = await step(payroll, MONTH, 'posted');
		expect(posted).toMatchObject({ status: 'posted', voucherId: null });
		const undo = { reason: 'They worked', on: null, version: posted.version } as never;
		expect((await payroll.undoPosting(MONTH, undo, HEAD, NOW)).status).toBe('approved');
		await step(payroll, MONTH, 'posted');
		const paid = await step(payroll, MONTH, 'paid');
		expect(paid).toMatchObject({ status: 'paid', payVoucherId: null, paidOn: '2027-04-02' });
		expect(paid.rows.map((r) => r.payslipNo)).toEqual(paid.rows.map((r) => `PS/${paid.id}:${r.employeeId}`));
		expect(books.entries.size).toBe(0);
	});
});

describe('Sales commission in a month’s run', () => {
	const plan = (over: Partial<CommissionRunPlan> = {}): CommissionRunPlan => ({
		duePaise: 0,
		entries: [],
		takeBacks: [],
		onHold: [],
		finalSettlement: false,
		...over,
	});
	const DUE = plan({ duePaise: 1_500_00, entries: [{ entryId: 'cme_1', paise: 1_500_00 }] });

	it('is on the payslip also when it only waits for later months or is only taken back', async () => {
		const plans = new Map([
			['emp_asha', plan({ onHold: [{ month: '2026-12', paise: 900_00 }] })],
			['emp_bina', plan({ takeBacks: [{ entryId: 'cme_9', paise: 400_00 }] })],
		]);
		const { upTo } = desk([ASHA, BINA], { commission: { plans: async () => plans } });
		const { rows } = await upTo('draft');
		expect(rows[0]?.commission).toMatchObject({
			earnedPaise: 0,
			onHold: [{ month: '2026-12', paise: 900_00 }],
			pfWagesPaise: 0,
		});
		// Nothing earned this month covers it, so it comes off the salary.
		expect(rows[1]?.commission).toMatchObject({ earnedPaise: 0, deductionPaise: 400_00 });
		const plain = (await desk().upTo('draft')).rows[1] as PayrollRow;
		expect(plain.commission).toBeUndefined();
		expect((rows[1] as PayrollRow).netPaise).toBe(plain.netPaise - 400_00);
	});

	it('is asked for the people on record only: a sheet row left by someone else gets no payslip', async () => {
		const plans = vi.fn(async (_month: string, _people: Employee[]) => new Map<string, CommissionRunPlan>());
		const { upTo } = desk([ASHA], { counted: [ASHA, BINA], commission: { plans } });
		expect((await upTo('draft')).rows.map((r) => r.employeeId)).toEqual(['emp_asha']);
		expect(plans.mock.calls.map(([month, people]) => [month, people.map((e) => e.id)])).toEqual([
			[MONTH, ['emp_asha']],
		]);
	});

	it('counts for the year’s tax and the bonus only as the month’s rules say', async () => {
		const rich = person('emp_rich', {
			structure: { basic: 200_000, da: 0, hra: 0, special: 200_000, conveyance: 0, other: 0 },
		});
		const small = person('emp_small', {
			structure: { basic: 2_000, da: 0, hra: 0, special: 1_000, conveyance: 0, other: 0 },
		});
		const plans = new Map([
			['emp_rich', DUE],
			['emp_small', DUE],
		]);
		const draft = async (counts: object, commission: object = { plans: async () => plans }) => {
			const rules = rulesOf({
				...BUILT_IN_PAYROLL_RULES,
				bonusHeadcount: 1,
				earnings: { salesCommission: { ...SALES_COMMISSION_COUNTS_2026, ...counts } },
			});
			const { rows } = await desk([rich, small], { commission, rules }).upTo('draft');
			return rows as [PayrollRow, PayrollRow];
		};
		const taxed = await draft({ tds: true });
		const untaxed = await draft({ tds: false });
		const without = await draft({}, { plans: async () => new Map() });
		// The gross holds it either way; only the tax worked on it differs.
		expect(untaxed[0].grossPaise).toBe(taxed[0].grossPaise);
		expect(untaxed[0].tdsPaise).toBe(without[0].tdsPaise);
		expect(taxed[0].tdsPaise).toBeGreaterThan(without[0].tdsPaise);
		const inBonus = await draft({ bonusWages: true });
		expect(inBonus[1].bonusWagesPaise as number).toBeGreaterThan(without[1].bonusWagesPaise as number);
	});

	it('comes off what is held for it, shop by shop, when the run is posted', async () => {
		const clearing = [
			// Earned at Barasat; more taken back than paid at the shop; and one that a last settlement gave up.
			{ locationId: 'loc_bar', paidPaise: 1_500_00, recoveredPaise: 0, writtenOffPaise: 0 },
			{ locationId: 'loc_shop', paidPaise: 0, recoveredPaise: 300_00, writtenOffPaise: 0 },
			{ locationId: 'loc_old', paidPaise: 200_00, recoveredPaise: 0, writtenOffPaise: 200_00 },
		];
		const commission = {
			plans: async () => new Map([['emp_asha', DUE]]),
			claim: vi.fn(async () => undefined),
			clearing: vi.fn(async () => clearing),
		};
		const { upTo, books } = desk([ASHA, BINA], { commission });
		await upTo('posted');
		expect(commission.claim).toHaveBeenCalledOnce();
		const { ledgers } = await books.ledger.chart();
		const held = ledgers.find((l) => /hold/i.test(l.name))?.id;
		const expense = ledgers.find((l) => /commission/i.test(l.name) && l.id !== held)?.id;
		const lines = amounts(books, `payroll:${MONTH}`);
		expect(lines.filter(([ledger]) => ledger === held)).toEqual([
			[held, 'loc_bar', 1_500_00],
			[held, 'loc_shop', -300_00],
		]);
		expect(lines.filter(([ledger]) => ledger === expense)).toEqual([[expense, 'loc_old', 200_00]]);
	});
});

describe('staff claims paid back with the salary', () => {
	const claim = (id: string, paise: number, locationId: string) =>
		({
			id,
			number: `EXP/${id}`,
			headName: 'Travel',
			employeeId: 'emp_asha',
			locationId,
			amountPaise: paise,
			payrollMonth: MONTH,
			payrollRunId: null,
		}) as unknown as ExpenseClaim;
	const OWED = [{ id: 'led_owed', groupId: 'g_cl', name: 'Employee payable', roles: ['employee_payable'] }];
	const claims = (over: object = {}) => ({
		waitingForSalary: async () => [
			claim('1', 450_00, 'loc_bar'),
			claim('2', 50_00, 'loc_bar'),
			claim('3', 80_00, 'loc_shop'),
		],
		takenByRun: vi.fn(async () => undefined),
		paidByRun: vi.fn(async () => undefined),
		...over,
	});

	it('ride beside the wages, and the posting clears what is owed for them at each place', async () => {
		const plain = (await desk().upTo('draft')).rows[0] as PayrollRow;
		const taking = claims();
		const { upTo, books } = desk([ASHA, BINA], { claims: taking, roles: OWED });
		const run = await upTo('posted');
		expect(run.rows[0]?.claims?.map((c) => [c.number, c.paise])).toEqual([
			['EXP/1', 450_00],
			['EXP/2', 50_00],
			['EXP/3', 80_00],
		]);
		expect(run.rows[0]?.netPaise).toBe(plain.netPaise + 580_00);
		expect(run.rows[0]?.grossPaise).toBe(plain.grossPaise);
		expect(run.rows[1]?.claims).toBeUndefined();
		expect(taking.takenByRun).toHaveBeenCalledOnce();
		expect(amounts(books, `payroll:${MONTH}`).filter(([ledger]) => ledger === 'led_owed')).toEqual([
			['led_owed', 'loc_bar', 500_00],
			['led_owed', 'loc_shop', 80_00],
		]);
	});

	it('paid back another way at that very moment: the draft is prepared again, not approved', async () => {
		const taking = claims({
			takenByRun: async () => {
				throw new Error('expense_claim_changed');
			},
		});
		const { payroll, stores } = desk([ASHA, BINA], { claims: taking, roles: OWED });
		await payroll.prepare(MONTH, NOW);
		await expect(step(payroll, MONTH, 'approved')).rejects.toMatchObject(refusal('payroll_prepare_again', 409));
		expect((await stores.runs.get(MONTH))?.status).toBe('draft');
	});
});

describe('a login is one person’s', () => {
	const write = (over: Partial<Employee> = {}) => {
		const { id: _id, createdAt: _c, updatedAt: _u, version: _v, ...form } = person('Chitra', over);
		return form as never;
	};

	it('is refused for a second person, also when both save at the same moment', async () => {
		const linked = person('emp_asha', { userId: 'usr_asha' });
		const { payroll, stores } = desk([linked, BINA]);
		await expect(payroll.createEmployee(write({ userId: 'usr_asha' }))).rejects.toMatchObject(
			refusal('employee_login_taken', 409),
		);
		await expect(
			payroll.updateEmployee('emp_bina', { ...(write({ userId: 'usr_asha' }) as object), version: 0 } as never),
		).rejects.toMatchObject(refusal('employee_login_taken', 409));
		// Her own record saved again is hers.
		await payroll.updateEmployee('emp_asha', { ...(write({ userId: 'usr_asha' }) as object), version: 0 } as never);
		vi.spyOn(stores.employees, 'insert').mockRejectedValueOnce(new Error('employee_login_taken'));
		await expect(payroll.createEmployee(write({ userId: 'usr_new' }))).rejects.toMatchObject(
			refusal('employee_login_taken', 409),
		);
	});

	it('is logged with no name when nobody is signed in, as a script saves it', async () => {
		const stores = memoryStores([], []);
		const append = vi.fn(async (_entry: object) => undefined);
		const payroll = payrollDesk({ stores, books: countedBooks() });
		Object.assign(payroll, { audit: { append } });
		const saved = await payroll.createEmployee(write({ userId: 'usr_new' }));
		expect(append).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'payroll.employee.login',
				actorUserId: null,
				targetUserId: 'usr_new',
				entityId: saved.id,
			}),
			STEP,
		);
	});
});

describe('an advance that approved runs ask for', () => {
	const run = (month: string, status: string, advancePaise: number | null) =>
		({
			month,
			status,
			rows: advancePaise === null ? [] : [{ employeeId: 'emp_asha', advancePaise }],
		}) as unknown as PayrollRun;

	it('names the first month, oldest first, that would take more than may be left due', async () => {
		const runs = [
			run('2026-12', 'approved', 2_000_00),
			run('2026-10', 'approved', 2_000_00),
			run('2026-11', 'approved', null),
			run('2026-09', 'posted', 9_000_00),
		];
		const store = { list: async () => runs };
		expect(await approvedRunAsking(store, 'emp_asha', 3_000_00)).toEqual({ month: '2026-12', askedINR: 4_000 });
		expect(await approvedRunAsking(store, 'emp_asha', 1_000_00)).toEqual({ month: '2026-10', askedINR: 2_000 });
		expect(await approvedRunAsking(store, 'emp_asha', 4_000_00)).toBeNull();
	});

	it('is passed over at approval for someone taken off the register since', async () => {
		const { payroll, stores } = desk();
		await payroll.prepare(MONTH, NOW);
		const get = stores.employees.get;
		vi.spyOn(stores.employees, 'get').mockImplementation(async (id) => (id === 'emp_asha' ? null : get(id)));
		const save = vi.spyOn(stores.employees, 'save');
		expect((await step(payroll, MONTH, 'approved')).status).toBe('approved');
		expect(save).not.toHaveBeenCalled();
	});
});

describe('a draft whose attendance sheet is no longer locked', () => {
	it('says it is out of date with nobody named, and is not approved', async () => {
		const { payroll, stores } = desk();
		await payroll.prepare(MONTH, NOW);
		expect((await payroll.getRun(MONTH))?.outOfDate).toBeNull();
		const sheet = await stores.attendance.get(MONTH);
		await stores.attendance.save({ ...(sheet as NonNullable<typeof sheet>), lockedAt: null, lockedBy: null }, 0);
		expect((await payroll.getRun(MONTH))?.outOfDate).toEqual([]);
		await expect(step(payroll, MONTH, 'approved')).rejects.toMatchObject(refusal('payroll_attendance_not_locked'));
	});

	it('any other failure of the sheet’s save is passed on as it is', async () => {
		const { payroll, stores } = desk();
		await payroll.prepare(MONTH, NOW);
		vi.spyOn(stores.attendance, 'save').mockRejectedValueOnce(new Error('connection lost'));
		await expect(step(payroll, MONTH, 'approved')).rejects.toThrow('connection lost');
	});
});

describe('the way back from a posted run', () => {
	const undo = (version: number, over: object = {}) =>
		({ reason: 'Wrong attendance', on: null, version, ...over }) as never;

	it('turns its entry round, owes each recovered advance again, and posts afterwards under a new key', async () => {
		const { payroll, stores, books, upTo } = desk();
		const posted = await upTo('posted');
		expect((await stores.employees.get('emp_asha'))?.advanceDueINR).toBe(1_000);
		const undone = await payroll.undoPosting(MONTH, undo(posted.version), HEAD, NOW);
		expect(undone).toMatchObject({
			status: 'approved',
			voucherId: null,
			postRun: 1,
			postingsUndone: [{ on: istDay(NOW), reason: 'Wrong attendance', by: 'adm_head', voucherId: 'rev_1' }],
		});
		expect((await stores.employees.get('emp_asha'))?.advanceDueINR).toBe(3_000);
		expect(books.balance('led_advance')).toBe(0);
		await step(payroll, MONTH, 'posted');
		expect([...books.entries.keys()]).toEqual([`payroll:${MONTH}`, `payroll:${MONTH}:1`]);
		// Undone once more: the second posting's own key, on the day asked for. Nobody signed in, and nothing left to turn.
		books.ledger.undoByKeys = async (keys: string[]) => {
			books.undone.push(...keys);
			return null as never;
		};
		const again = (await stores.runs.get(MONTH)) as PayrollRun;
		const second = await payroll.undoPosting(MONTH, undo(again.version, { on: '2027-04-01' }), undefined, NOW);
		expect(books.undone).toEqual([`payroll:${MONTH}`, `payroll:${MONTH}:1`]);
		expect(second.postingsUndone?.[1]).toMatchObject({ on: '2027-04-01', by: null, voucherId: null });
		expect(second.postRun).toBe(2);
	});

	it('leaves out the advance of someone taken off the register since', async () => {
		const { payroll, stores, upTo } = desk();
		const posted = await upTo('posted');
		vi.spyOn(stores.employees, 'get').mockResolvedValue(null);
		const save = vi.spyOn(stores.employees, 'save');
		expect((await payroll.undoPosting(MONTH, undo(posted.version), HEAD, NOW)).status).toBe('approved');
		expect(save).not.toHaveBeenCalled();
	});

	it('is refused where there is nothing to undo, or the page read an older run', async () => {
		const { payroll, upTo } = desk();
		await expect(payroll.undoPosting(MONTH, undo(0), HEAD, NOW)).rejects.toMatchObject(
			refusal('payroll_run_not_found', 404),
		);
		const approved = await upTo('approved');
		await expect(payroll.undoPosting(MONTH, undo(approved.version + 1), HEAD, NOW)).rejects.toMatchObject(
			refusal('payroll_run_changed', 409),
		);
		await expect(payroll.undoPosting(MONTH, undo(approved.version), HEAD, NOW)).rejects.toMatchObject(
			refusal('payroll_wrong_step'),
		);
	});

	it('is refused once the salaries are paid, or a later month was worked out after it', async () => {
		const paid = desk();
		const run = await paid.upTo('paid');
		await expect(paid.payroll.undoPosting(MONTH, undo(run.version), HEAD, NOW)).rejects.toMatchObject(
			refusal('payroll_undo_paid'),
		);
		const later = desk();
		const posted = await later.upTo('posted');
		// A later draft is worked out again anyway; one approved stands on this month's tax and advances.
		await later.payroll.prepare('2026-12', NOW);
		await step(later.payroll, '2026-12', 'approved');
		await expect(later.payroll.undoPosting(MONTH, undo(posted.version), HEAD, NOW)).rejects.toMatchObject({
			response: { message: 'payroll_undo_later_run', issues: [{ params: { month: '2026-12' } }] },
		});
	});

	it('goes through beside a later draft', async () => {
		const { payroll, upTo } = desk();
		const posted = await upTo('posted');
		await payroll.prepare('2026-12', NOW);
		expect((await payroll.undoPosting(MONTH, undo(posted.version), HEAD, NOW)).status).toBe('approved');
	});

	it('is refused while a return of the month is filed or paid, its salary TDS is paid, or its books are held', async () => {
		const filing = { list: async () => [{ period: MONTH }], payments: async () => [] };
		const payment = { list: async () => [{ period: '2026-10' }], payments: async () => [{ period: MONTH }] };
		for (const [statutory, salaryTds, code] of [
			[filing, null, 'payroll_undo_statutory'],
			[payment, null, 'payroll_undo_statutory'],
			[null, { salaryTdsPaid: async (month: string) => month === MONTH }, 'payroll_undo_tds_paid'],
		] as const) {
			const { payroll, books, upTo } = desk([ASHA, BINA], { statutory, salaryTds });
			const posted = await upTo('posted');
			await expect(payroll.undoPosting(MONTH, undo(posted.version), HEAD, NOW)).rejects.toMatchObject(
				refusal(code),
			);
			expect(books.undone).toEqual([]);
		}
		const { payroll, books, upTo } = desk();
		const posted = await upTo('posted');
		books.ledger.undoHold = async () => 'period_locked' as never;
		await expect(payroll.undoPosting(MONTH, undo(posted.version), HEAD, NOW)).rejects.toMatchObject(
			refusal('period_locked'),
		);
		expect(books.undone).toEqual([]);
	});
});

describe('a year’s bonus beside changed records', () => {
	const YEAR = financialYearMonths('2026-27');
	const RULES = rulesOf({ ...BUILT_IN_PAYROLL_RULES, bonusHeadcount: 1 });
	const SMALL = person('emp_small', {
		structure: { basic: 10_500, da: 0, hra: 0, special: 10_500, conveyance: 0, other: 0 },
	});
	const PAYABLE = [{ id: 'led_payable', groupId: 'g_prov', name: 'Bonus payable', roles: [] as string[] }];

	async function year() {
		const stores = memoryStores(
			[SMALL],
			YEAR.map((month) => sheetOf(month, [SMALL])),
		);
		const books = countedBooks(PAYABLE);
		const payroll = payrollDesk({ stores, books, rules: RULES });
		for (const month of YEAR.slice(0, 2)) {
			await payroll.prepare(month, NOW);
			await step(payroll, month, 'approved');
			await step(payroll, month, 'posted');
		}
		const pay = async () => {
			const { restPaise } = await payroll.bonusYear('2026-27');
			return payroll.payBonus(
				'2026-27',
				{ requestKey: 'puja', bankLedgerId: 'led_bank', paidOn: '2026-10-10', restPaise },
				HEAD,
				NOW,
			);
		};
		return { stores, books, payroll, pay };
	}
	const write = { paymentId: 'puja', reason: 'Paid from the wrong bank' } as never;

	it('still counts the bonus of someone taken off the register', async () => {
		const { stores, payroll } = await year();
		const before = await payroll.bonusYear('2026-27');
		vi.spyOn(stores.employees, 'list').mockResolvedValue([]);
		expect(await payroll.bonusYear('2026-27')).toMatchObject({ duePaise: before.duePaise, paidPaise: 0 });
		expect(before.duePaise).toBeGreaterThan(0);
	});

	it('shows a payment whose entry is no longer in the books without a link to it', async () => {
		const { books, payroll, pay } = await year();
		expect((await pay()).payments[0]?.voucherId).toMatch(/^jv_/);
		books.undone.push('bonusPay:2026-27:puja');
		expect((await payroll.bonusYear('2026-27')).payments[0]).toMatchObject({ paymentId: 'puja', voucherId: null });
	});

	it('is undone with no name when a script does it, and refused while its books are held', async () => {
		const { stores, books, payroll, pay } = await year();
		await pay();
		const held = vi.spyOn(books.ledger, 'undoHold').mockResolvedValueOnce('period_locked' as never);
		await expect(payroll.undoBonus('2026-27', write, HEAD, NOW)).rejects.toMatchObject(refusal('period_locked'));
		expect(held).toHaveBeenCalledWith(['bonusPay:2026-27:puja'], istDay(NOW), istDay(NOW));
		vi.spyOn(books.ledger, 'undoByKeys').mockResolvedValueOnce(null as never);
		expect(await payroll.undoBonus('2026-27', write, undefined, NOW)).toMatchObject({ paidPaise: 0, toPay: true });
		expect((await stores.employees.get('emp_small'))?.bonusPaid?.[0]?.undone).toMatchObject({
			by: null,
			voucherId: null,
		});
	});

	it('paid in one entry that was edited since is found by the year’s own key', async () => {
		const { books, payroll } = await year();
		const lines = [
			{ ledger: { id: 'led_payable' }, locationId: 'loc_bar', debitPaise: 1_000_00 },
			{ ledger: { id: 'led_bank' }, locationId: 'loc_bar', creditPaise: 1_000_00 },
		];
		const first = await books.ledger.post({ idempotencyKey: 'bonusPay:2026-27', date: '2026-10-10', lines });
		const edited = await books.ledger.post({ idempotencyKey: 'edit-1', date: '2026-10-11', lines });
		Object.assign(first, { supersededById: edited.id });
		// The edited version keeps no key of its own.
		Object.assign(edited, { idempotencyKey: null });
		expect((await payroll.bonusYear('2026-27')).payments).toMatchObject([
			{ paymentId: 'whole-year-2026-27', paidOn: '2026-10-11', people: 1, paise: 1_000_00 },
		]);
		const undone = vi.spyOn(books.ledger, 'undoByKeys');
		await payroll.undoBonus(
			'2026-27',
			{ paymentId: 'whole-year-2026-27', reason: 'Wrong bank' } as never,
			HEAD,
			NOW,
		);
		expect(undone.mock.calls[0]?.[0]).toEqual(['bonusPay:2026-27']);
	});
});

describe('salaries paid to someone taken off the register', () => {
	it('go out with no PAN beside the name', async () => {
		const { payroll, stores, upTo } = desk();
		await upTo('posted');
		vi.spyOn(stores.employees, 'list').mockResolvedValue([]);
		const paid = await step(payroll, MONTH, 'paid');
		expect(paid.status).toBe('paid');
		expect(paid.rows.every((row) => !!row.payslipNo)).toBe(true);
	});

	it('keep nothing of the person for the payslip when the record itself is gone', async () => {
		const { payroll, stores, upTo } = desk();
		const posted = await upTo('posted');
		vi.spyOn(stores.employees, 'get').mockResolvedValue(null);
		const paid = await step(payroll, MONTH, 'paid');
		expect(paid.rows.map((row) => row.onPayslip)).toEqual(posted.rows.map((row) => row.onPayslip));
	});
});

describe('what the run keeps for its payslips', () => {
	it('is the salary and the post from its approval on, and the account from its payment on', async () => {
		const { payroll, stores, upTo } = desk([
			{ ...ASHA, designation: 'Sales', bankAccount: '50100012', ifsc: 'HDFC0000123' },
		]);
		const kept = async () => (await stores.runs.get(MONTH))?.rows[0]?.onPayslip;
		await upTo('draft');
		expect(await kept()).toBeUndefined();
		await step(payroll, MONTH, 'approved');
		const approved = await kept();
		expect(approved).toMatchObject({
			designation: 'Sales',
			ratesPaise: { basic: ASHA.structure.basic * 100 },
			workplace: 'Barasat warehouse',
			leftOn: null,
		});
		expect(approved?.paidTo).toBeUndefined();
		const asha = (await stores.employees.get(ASHA.id)) as Employee;
		await stores.employees.save({ ...asha, designation: 'Manager', bankAccount: '999911112222' }, asha.version);
		await step(payroll, MONTH, 'posted');
		await step(payroll, MONTH, 'paid');
		expect(await kept()).toEqual({ ...approved, paidTo: { account: 'XXXXXXXX2222', ifsc: 'HDFC0000123' } });
	});

	it('takes the workplace and the leaving date at its payment, when it was approved before they were kept', async () => {
		const { payroll, stores, upTo } = desk([{ ...ASHA, designation: 'Sales', department: 'Sarees' }]);
		const { rows, ...posted } = await upTo('posted');
		const [row, ...others] = rows as [PayrollRow, ...PayrollRow[]];
		const { workplace, leftOn, ...before } = row.onPayslip as PayslipFacts;
		expect([workplace, leftOn]).toEqual(['Barasat warehouse', null]);
		await stores.runs.save({ ...posted, rows: [{ ...row, onPayslip: before }, ...others] }, posted.version);
		const asha = (await stores.employees.get(ASHA.id)) as Employee;
		const raised = { ...asha.structure, basic: asha.structure.basic + 5_000 };
		const since = { designation: 'Manager', department: 'Silk', structure: raised, leftOn: `${MONTH}-28` };
		await stores.employees.save({ ...asha, ...since }, asha.version);
		const paid = await step(payroll, MONTH, 'paid');
		expect(paid.rows[0]?.onPayslip).toEqual({
			...before,
			workplace: 'Barasat warehouse',
			leftOn: `${MONTH}-28`,
			paidTo: null,
		});
		expect(before).toMatchObject({ designation: 'Sales', department: 'Sarees' });
		expect(before.ratesPaise['basic']).toBe(ASHA.structure.basic * 100);
	});
});
