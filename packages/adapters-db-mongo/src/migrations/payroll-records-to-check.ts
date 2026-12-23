import { PenaltyMonthModel } from '../models/bank.model';
import { JournalLineModel } from '../models/ledger.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { MongoLocationRepository } from '../repositories/location.repository';
import { MongoEmployeeRepository, MongoPayrollRunRepository } from '../repositories/payroll.repository';

const rupees = (paise: number) => `₹${(paise / 100).toFixed(2)}`;

/**
 * Migration 0067. Marking a payroll run paid books the net pay location by location, as posting the run credited
 * Salary payable. Runs paid before were booked whole at the location of the run's first person, so for a company with
 * people at more than one location Salary payable is right in total but does not come to nothing at each location.
 * This step lists every paid run whose people worked at more than one location and whose payment voucher sits at one
 * location, with the amount each other location's Salary payable still shows, for the accountant to move with a
 * journal (Salary payable Dr at the location named, Cr at the location the payment was booked at).
 *
 * It changes nothing: no voucher, run, ledger or month, filed or not.
 *
 * Safe to run twice: it only reads.
 */
export async function listSalaryPaymentsBookedAtOneLocation(): Promise<string> {
	const [runs, locations] = await Promise.all([
		new MongoPayrollRunRepository().list(),
		new MongoLocationRepository().list(),
	]);
	const nameOf = (id: string) => locations.find((l) => l.id === id)?.name ?? id;
	const found: string[] = [];
	for (const run of runs.filter((r) => r.status === 'paid' && r.payVoucherId)) {
		const netAt = new Map<string, number>();
		for (const row of run.rows) netAt.set(row.locationId, (netAt.get(row.locationId) ?? 0) + row.netPaise);
		const paidAt = [...netAt].filter(([, paise]) => paise > 0);
		if (paidAt.length < 2) continue;
		const lines = await JournalLineModel.find({ voucherId: run.payVoucherId }).lean<AggregateDoc[]>().exec();
		const bookedAt = [...new Set(lines.map((line) => String(line.locationId)))];
		const [booked] = bookedAt;
		// A payment booked location by location is right as it stands; one with no lines left is not this step's to judge.
		if (bookedAt.length !== 1 || !booked) continue;
		const others = paidAt.filter(([id]) => id !== booked).map(([id, paise]) => `${nameOf(id)} ${rupees(paise)}`);
		found.push(`${run.month} (booked at ${nameOf(booked)}; still showing as payable at: ${others.join(', ')})`);
	}
	if (!found.length) return 'no paid payroll run of more than one location has its payment booked at one location';
	return `FOR THE ACCOUNTANT: Salary payable is right in total but not location by location for these paid months: ${found.sort().join('; ')}. A journal (Salary payable Dr at each location named, Cr at the location the payment was booked at) puts each right. Nothing was changed`;
}

/**
 * Migration 0068. The penalty rules measure a person's early outs and short hours against the shift their days are
 * marked by: their own times, else the named shift they work at their location, else the store's shift of the payroll
 * rules. Months locked before measured a person on a location's named shift against the store's shift of the payroll
 * rules instead, so where the two differ a locked month may have taken leave (or pay) for an early out or short hours
 * that was none, or missed one. This step lists the locked penalty months of everyone who works a location's named
 * shift, for a person to look at on Payroll › Attendance › Penalties, where a correction puts a month right.
 *
 * It changes nothing: no penalty, leave balance, attendance or payroll run.
 *
 * Safe to run twice: it only reads.
 */
export async function listPenaltyMonthsOnNamedShifts(): Promise<string> {
	const [employees, locations] = await Promise.all([
		new MongoEmployeeRepository().list(),
		new MongoLocationRepository().list(),
	]);
	const named = new Set(locations.filter((l) => l.shifts?.length).map((l) => l.id));
	// Someone with their own times was always measured against them.
	const people = new Map(employees.filter((e) => !e.shift && named.has(e.locationId)).map((e) => [e.id, e.name]));
	if (!people.size) return 'nobody works a named shift of their location: every locked penalty month stands';
	const months = await PenaltyMonthModel.find({ employeeId: { $in: [...people.keys()] }, taken: { $ne: null } })
		.sort({ month: 1 })
		.lean<AggregateDoc[]>()
		.exec();
	if (!months.length) return 'no penalty month is locked for anyone on a named shift of their location';
	const byPerson = new Map<string, string[]>();
	for (const record of months) {
		const id = String(record.employeeId);
		byPerson.set(id, [...(byPerson.get(id) ?? []), String(record.month)]);
	}
	const list = [...byPerson]
		.map(([id, each]) => `${people.get(id) ?? id} (${each.join(', ')})`)
		.sort()
		.join('; ');
	return `FOR A PERSON: these locked months measured early outs and short hours against the store shift of the payroll rules, not the location's named shift the person works; where the two differ, look at the month on Payroll › Attendance › Penalties and correct it there: ${list}. Nothing was changed`;
}
