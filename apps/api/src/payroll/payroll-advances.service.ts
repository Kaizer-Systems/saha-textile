import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	AdvanceGive,
	AdvanceSchedule,
	DocumentUndo,
	Employee,
	OverpaymentRecord,
	OverpaymentSettle,
	PayrollAdvance,
	PayrollOverpayment,
} from '@saha-textile/contracts';
import {
	advanceFromPay,
	advanceSchedule,
	advanceUndone,
	claimsOn,
	daysOnRoll,
	hasLeft,
	incomeTaxDeducted,
	istDay,
	paidOverAdvanceId,
	resolveRole,
	type EmployeeRepository,
	type PayrollAdvanceRepository,
	type PayrollRunRepository,
	roundMoney,
	type TransactionContext,
	type TransactionManagerPort,
	wasGiven,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { addingOnce } from '../common/once/adding-once';
import {
	EMPLOYEE_REPOSITORY,
	PAYROLL_ADVANCE_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { CashPayments } from '../cash/cash-payments';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { staffMoneyFacts, staffRepaidFacts } from '../date-rules/records-payroll';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { cashPaymentsOf, isCashOrBank, movesAsCash } from './money-ledger';
import { approvedRunAsking, payrollLedger, refuseAdvanceInRun } from './payroll.service';

const refuse = (code: string, params?: Record<string, string | number>) =>
	new BadRequestException(accountsRefusal(code, params));
const paise = (inr: number) => Math.round(inr * 100);
/** The key of an advance's payment in the books: one entry for each advance. */
const advanceKey = (id: string) => `payrollAdvance:${id}`;

/**
 * Advances and loans to employees (accounts brief S9). Giving one posts a payment (Staff advance Dr, the cash or bank
 * ledger Cr) and adds it to what the payroll recovers each month; the schedule shows each month's recovery, actual for
 * posted payrolls and planned after.
 */
@Injectable()
export class PayrollAdvancesService {
	constructor(
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: EmployeeRepository,
		@Inject(PAYROLL_ADVANCE_REPOSITORY) private readonly advances: PayrollAdvanceRepository,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<
			LedgerService,
			'chart' | 'post' | 'saveLedger' | 'addLedger' | 'undoHold' | 'undoByKeys'
		>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** Audit A-70: an advance in cash: the box's place, and the day's limit on cash to one person. */
		@Inject(CashPayments)
		private readonly cash: Pick<CashPayments, 'leaves' | 'answerFor'> | null = null,
		/** The date rules: the day an advance was given or paid back. The app always wires it. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/**
	 * The person saved inside a payment's transaction moved on since the form read them (a second press, or someone
	 * else's change at the same moment): the transaction has rolled back, and the screen is told to read them again.
	 */
	private inOne<T>(work: () => Promise<T>): Promise<T> {
		return work().catch((error: unknown) => {
			if (error instanceof Error && error.message === 'employee_changed')
				throw new ConflictException(accountsRefusal('employee_changed'));
			throw error;
		});
	}

	private async employee(id: string): Promise<Employee> {
		const employee = await this.employees.get(id);
		if (!employee) throw new NotFoundException(accountsRefusal('employee_not_found'));
		return employee;
	}

	/** A person's schedule, from the advances that stand; those undone are listed apart and count for nothing. */
	private async scheduleFor(employee: Employee, all: readonly PayrollAdvance[]): Promise<AdvanceSchedule> {
		const given = all.filter((a) => !a.undone);
		const first = given.map((g) => g.givenOn.slice(0, 7)).sort()[0] ?? '';
		const posted = (await this.runs.list()).filter((r) => r.status === 'posted' || r.status === 'paid');
		const recovered: Record<string, number> = {};
		for (const run of posted) {
			const row = run.rows.find((r) => r.employeeId === employee.id);
			// Taken before the first advance that stands (for one undone since): it comes off as money settled below.
			if (row?.advancePaise && run.month >= first) recovered[run.month] = row.advancePaise;
		}
		const postedThrough =
			posted
				.map((r) => r.month)
				.sort()
				.at(-1) ?? null;
		const leftPaise = paise(employee.advanceDueINR);
		const inCashPaise = leftPaise - advanceFromPay(employee);
		const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0);
		const rows = advanceSchedule({
			given: given.map((g) => ({ month: g.givenOn.slice(0, 7), paise: g.amountPaise })),
			recovered,
			postedThrough,
			perMonthPaise: paise(employee.advancePerMonthINR),
			leftOn: employee.leftOn ?? null,
			// Money received back or written off lowers what is due and nothing else: it is what the rest leaves over.
			settledPaise: Math.max(0, sum(given.map((g) => g.amountPaise)) - sum(Object.values(recovered)) - leftPaise),
			inCashPaise,
		});
		return {
			employeeId: employee.id,
			name: employee.name,
			perMonthPaise: paise(employee.advancePerMonthINR),
			leftPaise,
			inCashPaise,
			given,
			undone: all.filter((a) => !!a.undone),
			rows,
		};
	}

	/** Everyone who has been given an advance, with their schedule. */
	async list(): Promise<AdvanceSchedule[]> {
		const all = await this.advances.list();
		const out: AdvanceSchedule[] = [];
		for (const employee of await this.employees.list()) {
			const given = all.filter((a) => a.employeeId === employee.id);
			if (given.some((a) => !a.undone)) out.push(await this.scheduleFor(employee, given));
		}
		return out;
	}

	async schedule(employeeId: string): Promise<AdvanceSchedule> {
		const employee = await this.employee(employeeId);
		return this.scheduleFor(employee, await this.advances.list(employeeId));
	}

	/**
	 * F-20 (audit, 12 Dec 2026): people paid in a month already run for more days than they were employed in it (joined
	 * after its first day or left before its last and paid beyond). A month run is never worked out again: the money paid
	 * over is recorded for recovery (`recordOverpayment`). Newest month first.
	 */
	async overpayments(now = new Date()): Promise<PayrollOverpayment[]> {
		return (await this.overpaid(istDay(now))).map(({ locationId: _, ...row }) => row);
	}

	/** F-20: the overpaid rows, each with the location the run paid the person at (where the recovery is booked). */
	private async overpaid(today: string): Promise<(PayrollOverpayment & { locationId: string })[]> {
		const [runs, people, given] = await Promise.all([
			this.runs.list(),
			this.employees.list(),
			this.advances.list(),
		]);
		const byId = new Map(people.map((e) => [e.id, e]));
		const recorded = new Map(given.map((a) => [a.id, a.amountPaise]));
		return runs
			.filter((r) => r.status === 'posted' || r.status === 'paid')
			.sort((a, b) => b.month.localeCompare(a.month))
			.flatMap((run) =>
				run.rows.flatMap((row) => {
					const e = byId.get(row.employeeId);
					const days = e ? daysOnRoll(run.month, e) : null;
					return e && days !== null && row.paidDays > days
						? [
								{
									month: run.month,
									employeeId: e.id,
									name: e.name,
									paidDays: row.paidDays,
									daysEmployed: days,
									// The pay itself: a claim paid back beside it was never paid over.
									netPaise: row.netPaise - claimsOn(row),
									grossPaise: row.grossPaise,
									tdsPaise: incomeTaxDeducted(row),
									recordedPaise: recorded.get(paidOverAdvanceId(run.month, e.id)) ?? null,
									// Paid in no month to come: gone, or that month was their last.
									hasLeft: hasLeft(e, today) || e.leftOn?.slice(0, 7) === run.month,
									locationId: row.locationId,
								},
							]
						: [];
				}),
			);
	}

	/**
	 * F-20: the money paid over for a month already run, recorded once for recovery through the staff advance: Staff
	 * advance Dr, Salaries and wages Cr, on the day recorded (the month run is never posted again), at the person's
	 * location then. The payroll recovers it each month as it recovers an advance (within the deduction limit); from
	 * someone who has left it stays due.
	 */
	async recordOverpayment(
		month: string,
		employeeId: string,
		write: OverpaymentRecord,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<AdvanceSchedule> {
		const employee = await this.employee(employeeId);
		if (employee.version !== write.version) throw new ConflictException(accountsRefusal('employee_changed'));
		const found = (await this.overpaid(istDay(now))).find((o) => o.month === month && o.employeeId === employeeId);
		if (!found) throw new NotFoundException(accountsRefusal('payroll_overpayment_not_found'));
		if (found.recordedPaise !== null) throw new ConflictException(accountsRefusal('payroll_overpayment_recorded'));
		const amount = paise(write.amountINR);
		if (amount > found.netPaise) throw refuse('payroll_overpayment_over_net');
		const { locationId } = found;
		let staffAdvance: string;
		try {
			staffAdvance = resolveRole((await this.ledger.chart()).ledgers, 'staff_advance').id;
		} catch {
			throw refuse('books_not_set_up');
		}
		const by = principal?.userId ?? null;
		const salaries = await payrollLedger(this.ledger, 'salaries', by);
		const id = paidOverAdvanceId(month, employeeId);
		const keep = async (context: TransactionContext): Promise<void> => {
			const voucher = await this.ledger.post(
				{
					kind: 'journal',
					date: istDay(now),
					narration: `Paid over to ${employee.name} for ${month}, to recover: ${write.note}`,
					source: { type: 'payrollOverpayment', id, number: null },
					idempotencyKey: `payrollOverpayment:${id}`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					lines: [
						{ ledger: { id: staffAdvance }, locationId, debitPaise: amount },
						{ ledger: { id: salaries }, locationId, creditPaise: amount },
					],
				},
				context,
				by,
			);
			await this.advances.insert(
				{
					id,
					employeeId,
					givenOn: istDay(now),
					amountPaise: amount,
					ledgerId: salaries,
					voucherId: voucher.id,
					note: `Paid over for ${month}: ${write.note}`,
					createdBy: by,
					createdAt: now.toISOString(),
				},
				context,
			);
			await this.employees.save(
				{
					...employee,
					advanceDueINR: employee.advanceDueINR + write.amountINR,
					// Someone who has left is not paid again: nothing is recovered from pay; it stays due from them.
					advancePerMonthINR: found.hasLeft ? employee.advancePerMonthINR : write.perMonthINR,
					updatedAt: now.toISOString(),
				},
				employee.version,
				context,
			);
		};
		await this.inOne(() => addingOnce(this.transactions, 'payOverpaid', keep, () => ({ id })));
		return this.schedule(employeeId);
	}

	/**
	 * F-20: what someone who has left still owes (money paid over, or an advance their last pay did not cover), or what
	 * someone on the roll is to repay in cash (a cash shortage), settled: received back into a bank or cash, or written
	 * off with its reason to "Salary overpaid, written off" (made at first use). The rest of what someone on the roll
	 * owes is repaid through the payroll instead (`payroll_overpayment_on_roll`); never more than they still owe so.
	 */
	async settleOverpayment(
		employeeId: string,
		write: OverpaymentSettle,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<AdvanceSchedule> {
		const employee = await this.employee(employeeId);
		if (employee.version !== write.version) throw new ConflictException(accountsRefusal('employee_changed'));
		const inCashINR = employee.repayInCashINR ?? 0;
		const gone = hasLeft(employee, istDay(now));
		if (!gone && !inCashINR) throw refuse('payroll_overpayment_on_roll');
		if (write.amountINR > (gone ? employee.advanceDueINR : inCashINR) + 0.005)
			throw refuse('payroll_overpayment_over_due');
		const stamp = await checkDay(this.dates, 'payroll.advanceSettledOn', write.on, principal, {
			record: staffRepaidFacts(employee, await this.advances.list(employeeId)),
			now,
			path: 'on',
		});
		// What was to be repaid in cash goes first; what an approved run is about to take is not settled as well.
		const owed = {
			advanceDueINR: roundMoney(employee.advanceDueINR - write.amountINR),
			repayInCashINR: roundMoney(Math.max(0, inCashINR - write.amountINR)),
		};
		const run = await approvedRunAsking(this.runs, employeeId, advanceFromPay(owed));
		if (run) throw refuseAdvanceInRun(run);
		const chart = await this.ledger.chart();
		let staffAdvance: string;
		try {
			staffAdvance = resolveRole(chart.ledgers, 'staff_advance').id;
		} catch {
			throw refuse('books_not_set_up');
		}
		const by = principal?.userId ?? null;
		const money = write.ledgerId;
		if (money && !isCashOrBank(chart, money)) throw refuse('cash_move_needs_bank');
		// Money received back into a cash box goes into one at a location the person works at.
		if (money) await movesAsCash(this.cash, chart, money, principal);
		const other = money ?? (await payrollLedger(this.ledger, 'overpaymentWrittenOff', by));
		const amount = paise(write.amountINR);
		const id = `ovs_${randomUUID()}`;
		const keep = async (context: TransactionContext): Promise<void> => {
			await this.ledger.post(
				{
					kind: money ? 'receipt' : 'journal',
					date: write.on,
					narration: `${employee.name}: ${gone ? 'owed after leaving' : 'owed in cash'}, ${money ? 'received back' : 'written off'} · ${write.reason}`,
					source: { type: 'payrollOverpaymentSettle', id, number: null },
					idempotencyKey: `payrollOverpaymentSettle:${id}`,
					stamp,
					about: { party: employee.name, reason: write.reason },
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
					lines: [
						{ ledger: { id: other }, locationId: employee.locationId, debitPaise: amount },
						{ ledger: { id: staffAdvance }, locationId: employee.locationId, creditPaise: amount },
					],
				},
				context,
				by,
			);
			await this.employees.save(
				{
					...employee,
					...owed,
					updatedAt: now.toISOString(),
				},
				employee.version,
				context,
			);
		};
		await this.inOne(() => addingOnce(this.transactions, 'payOverpaidSettled', keep, () => ({ id })));
		return this.schedule(employeeId);
	}

	/**
	 * S9 Give an advance: a payment from cash or bank to Staff advance, recovered through payroll. The money leaves a
	 * cash or bank ledger and no other (`pay_from_cash_or_bank`), on a day from joining to today (`paid_in_future`); in cash,
	 * from a box at a location the giver works at and within the day's limit on cash to one person, or answered. The person
	 * is saved over the version the form read, inside the payment's transaction: a second press of the same form finds
	 * the version moved on and gives nothing (`employee_changed`), and two presses at once leave one advance, the
	 * other's payment rolled back with its refusal.
	 */
	async give(
		employeeId: string,
		write: AdvanceGive,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<AdvanceSchedule> {
		const employee = await this.employee(employeeId);
		if (employee.version !== write.version) throw new ConflictException(accountsRefusal('employee_changed'));
		// Someone working their notice is still paid, and their last pay recovers it.
		if (hasLeft(employee, istDay(now))) throw refuse('employee_has_left');
		const stamp = await checkDay(this.dates, 'payroll.advanceGivenOn', write.givenOn, principal, {
			record: staffMoneyFacts(employee),
			now,
			path: 'givenOn',
		});
		const chart = await this.ledger.chart();
		if (!isCashOrBank(chart, write.ledgerId)) throw refuse('pay_from_cash_or_bank');
		const inCash = await movesAsCash(this.cash, chart, write.ledgerId, principal);
		let staffAdvance: string;
		try {
			staffAdvance = resolveRole(chart.ledgers, 'staff_advance').id;
		} catch {
			throw refuse('books_not_set_up');
		}
		const by = principal?.userId ?? null;
		const id = `adv_${randomUUID()}`;
		const amount = paise(write.amountINR);
		const keep = async (context: TransactionContext): Promise<void> => {
			const overLimit = inCash
				? await cashPaymentsOf(this.cash).answerFor(
						{
							day: write.givenOn,
							to: { supplierId: null, employeeId, name: employee.name, pan: employee.pan },
							cashINR: write.amountINR,
							pick: write.cashOverLimit,
							by,
							at: now.toISOString(),
						},
						context,
					)
				: null;
			const voucher = await this.ledger.post(
				{
					kind: 'payment',
					date: write.givenOn,
					narration: `Advance to ${employee.name}`,
					source: { type: 'payrollAdvance', id, number: null },
					idempotencyKey: advanceKey(id),
					stamp,
					about: { party: employee.name },
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
					lines: [
						{ ledger: { id: staffAdvance }, locationId: employee.locationId, debitPaise: amount },
						{ ledger: { id: write.ledgerId }, locationId: employee.locationId, creditPaise: amount },
					],
				},
				context,
				by,
			);
			await this.advances.insert(
				{
					id,
					employeeId,
					givenOn: write.givenOn,
					amountPaise: amount,
					ledgerId: write.ledgerId,
					voucherId: voucher.id,
					note: write.note,
					// Kept as they were on purpose: undoing this advance puts the earlier amount back.
					perMonth: { setINR: write.perMonthINR, beforeINR: employee.advancePerMonthINR },
					...(inCash ? { inCash } : {}),
					...(overLimit ? { cashOverLimit: overLimit } : {}),
					createdBy: by,
					createdAt: now.toISOString(),
				},
				context,
			);
			await this.employees.save(
				{
					...employee,
					advanceDueINR: employee.advanceDueINR + write.amountINR,
					advancePerMonthINR: write.perMonthINR,
					updatedAt: now.toISOString(),
				},
				employee.version,
				context,
			);
		};
		await this.inOne(() => addingOnce(this.transactions, 'payAdvance', keep, () => ({ id })));
		return this.schedule(employeeId);
	}

	/**
	 * Undoes an advance given by mistake, with a reason. In one transaction its payment is turned round (keyed, so a
	 * second run posts nothing), the advance is marked undone and its amount comes off what the person owes, so the books
	 * and the payroll follow each other. A second press, and one of two at the same moment, answers with the one undo.
	 *
	 * Refused while part of it is no longer owed to the payroll (`advance_undo_taken_back`, with the amount) or an approved
	 * payroll is about to take it, and by what holds any payment's entry (`undoHold`). A shortage of a cash box and money
	 * paid over rest on other papers and have no undo here (`advance_undo_not_given`).
	 */
	async undo(
		employeeId: string,
		advanceId: string,
		write: DocumentUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<AdvanceSchedule> {
		const all = await this.advances.list(employeeId);
		const advance = all.find((a) => a.id === advanceId);
		if (!advance) throw new NotFoundException(accountsRefusal('advance_not_found'));
		if (!wasGiven(advance)) throw refuse('advance_undo_not_given');
		if (advance.undone) return this.schedule(employeeId);
		const employee = await this.employee(employeeId);
		const on = write.on ?? istDay(now);
		const hold = await this.ledger.undoHold([advanceKey(advanceId)], on, istDay(now));
		if (hold) throw refuse(hold);
		// Money put back into a cash box goes into one at a location the person works at.
		await movesAsCash(this.cash, await this.ledger.chart(), advance.ledgerId, principal);
		const { takenBackPaise, ...owed } = advanceUndone({
			advance,
			others: all.filter((a) => a.id !== advanceId && !a.undone),
			person: employee,
		});
		if (takenBackPaise) throw refuse('advance_undo_taken_back', { takenINR: takenBackPaise / 100 });
		const run = await approvedRunAsking(this.runs, employeeId, advanceFromPay({ ...employee, ...owed }));
		if (run) throw refuseAdvanceInRun(run);
		const by = principal?.userId ?? null;
		const undoing = this.inOne(() =>
			this.transactions.withTransaction(async (context) => {
				const reversal = await this.ledger.undoByKeys(
					[advanceKey(advanceId)],
					{ on, reason: `Advance to ${employee.name} undone: ${write.reason}` },
					context,
					by,
					!!principal?.permissions.includes('accounts.lock'),
				);
				const undone = {
					on,
					reason: write.reason,
					at: now.toISOString(),
					by,
					voucherId: reversal?.id ?? null,
				};
				if (!(await this.advances.markUndone(advanceId, undone, context))) throw new Error('employee_changed');
				await this.employees.save(
					{ ...employee, ...owed, updatedAt: now.toISOString() },
					employee.version,
					context,
				);
			}),
		);
		await undoing.catch(async (error: unknown) => {
			const theirs = (await this.advances.list(employeeId)).find((a) => a.id === advanceId);
			if (!theirs?.undone) throw error;
		});
		return this.schedule(employeeId);
	}
}
