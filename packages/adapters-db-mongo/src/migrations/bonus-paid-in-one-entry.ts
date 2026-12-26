import type { BonusPaid, ChartOfAccounts, Employee, JournalVoucher, PayrollRun } from '@saha-textile/contracts';
import {
	BONUS_2026,
	bonusDue,
	bonusInOneEntry,
	bonusPayments,
	bonusRulesOn,
	broughtInMonths,
	financialYearMonths,
	rolesOf,
	type BonusRules,
} from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';

import { EmployeeModel } from '../models/bank.model';
import { JournalVoucherModel } from '../models/ledger.model';
import { MongoGeneralLedgerRepository } from '../repositories/ledger.repository';
import {
	MongoEmployeeRepository,
	MongoPayrollRulesRepository,
	MongoPayrollRunRepository,
} from '../repositories/payroll.repository';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

const rupees = (paise: number) => `₹${(paise / 100).toFixed(2)}`;

/** One person's part of a year's bonus paid in one entry. */
export interface BonusPart {
	employeeId: string;
	paise: number;
	fromPayablePaise: number;
}

type EntryLine = Pick<JournalVoucher['lines'][number], 'locationId' | 'debitPaise' | 'creditPaise'>;

/** The lines a person's bonus was posted with, as Pay bonus wrote them: what was set aside, the difference, the money. */
function linesOf(locationId: string, duePaise: number, providedPaise: number): EntryLine[] {
	const more = duePaise - providedPaise;
	const line = (debitPaise: number, creditPaise: number) => ({ locationId, debitPaise, creditPaise });
	return [
		line(Math.min(providedPaise, duePaise), 0),
		line(Math.max(0, more), 0),
		line(Math.max(0, -more), 0),
		line(0, Math.max(0, -more)),
		line(0, duePaise),
	].filter((l) => l.debitPaise + l.creditPaise > 0);
}

/** Lines in one order, to compare two entries whatever order their people stand in. */
const inOrder = (lines: readonly EntryLine[]) =>
	lines
		.map((l) => `${l.locationId} ${l.debitPaise} ${l.creditPaise}`)
		.sort()
		.join('|');

/**
 * What each person got of a year's bonus paid in one entry: their bonus on the months posted by then, worked out again
 * from the runs. The entry doesn't say which months those were, so the year's months are tried from the last one back,
 * until the lines they give are the entry's own. Null when none does: the payroll of the year isn't what it was then.
 */
export function bonusParts(
	entry: { lines: readonly EntryLine[] },
	months: readonly { month: string; row: PayrollRun['rows'][number] }[],
	rules: BonusRules,
): BonusPart[] | null {
	const posted = inOrder(entry.lines);
	const oldestFirst = [...months].sort((a, b) => a.month.localeCompare(b.month));
	for (const last of [...new Set(oldestFirst.map((m) => m.month))].reverse()) {
		const people = new Map<string, { locationId: string; wages: number; provided: number; days: number }>();
		for (const { row } of oldestFirst.filter((m) => m.month <= last)) {
			const before = people.get(row.employeeId);
			people.set(row.employeeId, {
				// Each person's last location in the year's months, as the payment was booked.
				locationId: row.locationId,
				wages: (before?.wages ?? 0) + (row.bonusWagesPaise ?? 0),
				provided: (before?.provided ?? 0) + (row.bonusPaise ?? 0),
				days: (before?.days ?? 0) + row.paidDays,
			});
		}
		const covered = [...people]
			.filter(([, p]) => p.wages > 0)
			.map(([employeeId, p]) => ({ employeeId, ...p, due: bonusDue(p.wages, rules, p.days) }));
		if (inOrder(covered.flatMap((p) => linesOf(p.locationId, p.due, p.provided))) !== posted) continue;
		return covered
			.filter((p) => p.due || p.provided)
			.map((p) => ({ employeeId: p.employeeId, paise: p.due, fromPayablePaise: p.provided }));
	}
	return null;
}

/** Whether the entry's money left a cash ledger, found by the role of the group it is under. */
function paidInCash(entry: JournalVoucher, chart: ChartOfAccounts): boolean {
	const groups = new Map(chart.groups.map((g) => [g.id, g]));
	const isCash = (ledgerId: string) => {
		let at = groups.get(chart.ledgers.find((l) => l.id === ledgerId)?.groupId ?? '');
		while (at && !rolesOf(at).includes('cash_in_hand')) at = at.parentId ? groups.get(at.parentId) : undefined;
		return !!at;
	};
	return entry.lines.some((l) => l.creditPaise > 0 && isCash(l.ledgerId));
}

/**
 * Writes the parts on their people, all of them or none, while the entry still stands. Each person's version moves on, so
 * a form opened before is refused rather than saved over it. Whoever has their part already keeps it.
 */
async function keep(entry: JournalVoucher, parts: readonly BonusPart[], paid: Omit<BonusPaid, keyof BonusPart>) {
	return new MongoTransactionManager().withTransaction(async (context) => {
		// withTransaction always hands over its session.
		const session = sessionFrom(context) as ClientSession;
		if (!(await JournalVoucherModel.exists({ _id: entry.id, reversedById: null }).session(session).exec()))
			return false;
		let written = 0;
		for (const { employeeId, paise, fromPayablePaise } of parts) {
			const result = await EmployeeModel.updateOne(
				{ _id: employeeId, 'bonusPaid.paymentId': { $ne: paid.paymentId } },
				{ $push: { bonusPaid: { ...paid, paise, fromPayablePaise } }, $inc: { version: 1 } },
			)
				.session(session)
				.exec();
			written += result.modifiedCount;
		}
		return written > 0;
	});
}

/**
 * Migration 0128. A year's bonus was once paid in one entry for everyone (its key `bonusPay:<year>`), with nothing kept on
 * the people paid. A bonus is paid in parts now: what is left to pay, the year's income tax, the salary TDS return and
 * Form 16 read each person's own payments (`bonusPaid`), so such a year would read as not paid at all. This step gives
 * each person their part of every such entry that stands.
 *
 * Copied value: a person's part is worked out from the entry and the year's runs and kept as paid, on purpose; undoing
 * the payment marks it undone in the same transaction. No entry, run or month changes. An entry that was reversed counts
 * nothing. Where the runs don't give the entry's own lines any more, or the entry was edited since, the year is named and
 * nobody's record is touched: paying that year again stays refused until its entry is undone. Safe to run twice.
 */
export async function keepBonusesPaidInOneEntry(): Promise<string> {
	const books = new MongoGeneralLedgerRepository();
	const rows = await JournalVoucherModel.find(
		{ idempotencyKey: { $regex: /^bonusPay:\d{4}-\d{2}$/ } },
		{ idempotencyKey: 1 },
	)
		.sort({ idempotencyKey: 1 })
		.lean<{ idempotencyKey: string }[]>()
		.exec();
	const kept: string[] = [];
	const unclear: string[] = [];
	const again: string[] = [];
	for (const { idempotencyKey } of rows) {
		const year = idempotencyKey.slice('bonusPay:'.length);
		const paymentId = bonusInOneEntry(year);
		const first = (await books.findVoucherByKey(idempotencyKey)) as JournalVoucher;
		// An entry edited since is reversed by its own next version, which stands in its place.
		let entry = first;
		while (entry.supersededById) entry = (await books.getVoucher(entry.supersededById)) as JournalVoucher;
		if (entry.reversedById) continue;
		const people = await new MongoEmployeeRepository().list();
		if (people.some((e) => e.bonusPaid?.some((p) => p.paymentId === paymentId))) continue;
		const named = `${year} (${entry.number} of ${entry.ownDate ?? entry.date})`;
		const parts =
			entry.id === first.id ? bonusParts(entry, await monthsOf(year, people), await rulesOf(year)) : null;
		if (!parts) {
			unclear.push(named);
			continue;
		}
		const inCash = paidInCash(entry, await books.chart());
		const paid = { paymentId, year, paidOn: entry.ownDate ?? entry.date, ...(inCash ? { inCash } : {}) };
		if (!(await keep(entry, parts, paid))) continue;
		const got = parts.filter((p) => p.paise > 0);
		const total = got.reduce((sum, p) => sum + p.paise, 0);
		kept.push(`${named}: ${got.length === 1 ? '1 person' : `${got.length} people`}, ${rupees(total)}`);
		if (people.some((e) => bonusPayments(e).some((p) => p.year === year))) again.push(named);
	}
	return [
		kept.length
			? `the bonus paid in one entry is on each person's record now: ${kept.join('; ')}`
			: 'no bonus paid in one entry was left to put on the records of the people paid',
		...(again.length
			? [
					`FOR THE ACCOUNTANT: paid a second time since, check the bank and undo the payment that was not made on Payroll › Payroll runs: ${again.join('; ')}`,
				]
			: []),
		...(unclear.length
			? [
					`FOR THE ACCOUNTANT: what each person got can't be worked out, as the year's payroll or the entry was changed since: ${unclear.join('; ')}. Nothing was changed there, and that year's bonus can't be paid again until its payment is undone on Payroll › Payroll runs and entered again`,
				]
			: []),
	].join('. ');
}

/** The year's months: its posted and paid runs, and the pay brought in from before the books start. */
async function monthsOf(year: string, people: readonly Employee[]) {
	const inYear = new Set(financialYearMonths(year));
	const runs = (await new MongoPayrollRunRepository().list()).filter(
		(r) => r.status === 'posted' || r.status === 'paid',
	);
	return [
		...people.flatMap((e) => broughtInMonths(e, runs)),
		...runs.flatMap((r) => r.rows.map((row) => ({ month: r.month, row }))),
	].filter((m) => inYear.has(m.month));
}

/** The bonus figures of the version in force at the end of the year's last month. */
async function rulesOf(year: string): Promise<BonusRules> {
	const end = `${financialYearMonths(year).at(-1)}-31`;
	const version = (await new MongoPayrollRulesRepository().list()).filter((v) => v.from <= end).at(-1);
	return bonusRulesOn(version?.bonus ?? BONUS_2026, version?.from ?? end);
}
