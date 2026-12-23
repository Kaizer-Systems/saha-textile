import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type {
	CommissionEntry,
	Employee,
	PayrollRowCommission,
	PayrollRun,
	PayslipCommissionSales,
} from '@saha-textile/contracts';
import {
	commissionRunPlan,
	roundMoney,
	takeBackLeftINR,
	type CommissionRepository,
	type CommissionRunPlan,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { COMMISSION_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { paiseOf } from './commission-sale';

/** What a run's posting moves on the commission ledgers at one shop (paise). */
export interface CommissionClearing {
	locationId: string;
	/** Commission paid: off the on-hold liability booked at the sale. */
	paidPaise: number;
	/** Take-backs recovered, from commission or from salary: off what the on-hold ledger was owed. */
	recoveredPaise: number;
	/** Take-backs a full and final settlement could not recover: from the on-hold ledger to the expense. */
	writtenOffPaise: number;
}

const changed = () => new ConflictException(accountsRefusal('payroll_commission_changed'));

/** Whole days from one `YYYY-MM-DD` day to a later one. */
const daysBetween = (from: string, to: string): number =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Sales commission in a payroll run (Salesman and commission brief, d3; decisions S6, S7, S8, R3-5). Prepare reads each
 * person's plan (what is due by the month's end, take-backs to recover, what stays on hold; everything in the leaving
 * month). Approve claims it: each entry is marked paid by this run, and each take-back gets its recovery, in the
 * approval's own transaction, over the version read. An entry is therefore paid once: a second approval, another
 * month's run prepared on the same entries, or a return that cut an entry since the run was prepared finds the entry
 * changed and is refused (`payroll_commission_changed`: prepare the run again). Commission earned before Sales
 * commission was switched off is still planned and paid.
 */
@Injectable()
export class CommissionPayrollService {
	constructor(@Inject(COMMISSION_REPOSITORY) private readonly repo: CommissionRepository) {}

	/** Each person's plan for the run of `month`; the leaving month's is the full and final settlement (S8). */
	async plans(
		month: string,
		people: ReadonlyArray<Pick<Employee, 'id' | 'leftOn'>>,
	): Promise<Map<string, CommissionRunPlan>> {
		const plans = new Map<string, CommissionRunPlan>();
		if (!people.length) return plans;
		const entries = await this.repo.entriesFor(people.map((person) => person.id));
		for (const person of people) {
			const own = entries.filter((entry) => entry.employeeId === person.id);
			if (own.length) plans.set(person.id, commissionRunPlan(own, month, person.leftOn?.slice(0, 7) === month));
		}
		return plans;
	}

	/**
	 * The sales behind the commission a run's row pays, for the payslip's small line (picture d3): each sale day once,
	 * oldest first, how many days after its sale each fell due, each number once in that order, and why what was taken
	 * back from the month's commission was taken back. Read from the entries the row names when the payslip is shown:
	 * an entry's sale day, pay date and reason never change once a run has paid or recovered it, so a reprint reads
	 * the same.
	 */
	async salesBehind(
		employeeId: string,
		commission: Pick<PayrollRowCommission, 'entries' | 'takeBacks' | 'takenBackPaise'>,
	): Promise<PayslipCommissionSales> {
		const paid = new Set(commission.entries.map((entry) => entry.entryId));
		// The take-backs netted from the month's commission (one deducted from salary is its own payslip line).
		const netted = new Set(commission.takeBacks.filter((back) => !back.deducted).map((back) => back.entryId));
		const own = paid.size || netted.size ? await this.repo.entriesFor([employeeId]) : [];
		const entries = own
			.filter((entry) => paid.has(entry.id))
			.sort((a, b) => a.saleDate.localeCompare(b.saleDate) || a.payDate.localeCompare(b.payDate));
		const waits = entries.map((entry) => daysBetween(entry.saleDate, entry.payDate)).filter((days) => days > 0);
		const backs = own.filter((entry) => netted.has(entry.id));
		const changes = backs.filter((entry) => entry.takesBack?.reason === 'salesmanChanged').length;
		return {
			saleDays: [...new Set(entries.map((entry) => entry.saleDate))],
			waitDays: [...new Set(waits)],
			takenBackPaise: commission.takenBackPaise,
			takenBackFor: { returns: backs.length - changes, salesmanChanges: changes },
		};
	}

	/**
	 * On approval, inside its transaction: every entry the run pays is marked paid by it, every take-back gets what the
	 * run recovers, and what a full and final settlement leaves unrecovered is written off. Each is checked against the
	 * entry as it is now and saved over the version read; any difference refuses the approval.
	 */
	async claim(run: Pick<PayrollRun, 'id' | 'month' | 'rows'>, context: TransactionContext): Promise<void> {
		const rows = run.rows.filter((row) => row.commission);
		if (!rows.length) return;
		const entries = await this.repo.entriesFor(
			rows.map((row) => row.employeeId),
			context,
		);
		const byId = new Map(entries.map((entry) => [entry.id, entry] as const));
		const save = async (entry: CommissionEntry): Promise<void> => {
			if (!(await this.repo.saveEntry(entry, entry.version, context))) throw changed();
		};
		for (const row of rows) {
			const commission = row.commission as NonNullable<typeof row.commission>;
			let due = 0;
			for (const paid of commission.entries) {
				const entry = byId.get(paid.entryId);
				const asPrepared =
					!!entry &&
					entry.employeeId === row.employeeId &&
					entry.kind === 'earned' &&
					entry.status === 'open' &&
					entry.paidMonth === null &&
					paiseOf(entry.amountINR) === paid.paise;
				if (!asPrepared) throw changed();
				due += paid.paise;
				await save({ ...entry, paidMonth: run.month, paidRunId: run.id });
			}
			if (due !== commission.duePaise) throw changed();
			const recoveredOf = new Map<string, number>();
			for (const back of commission.takeBacks)
				recoveredOf.set(back.entryId, (recoveredOf.get(back.entryId) ?? 0) + back.paise);
			// In a full and final settlement every open take-back of the person is settled: recovered or written off.
			const settled = commission.finalSettlement
				? entries.filter((e) => e.employeeId === row.employeeId && e.kind === 'takeBack' && e.status === 'open')
				: [...recoveredOf.keys()].map((id) => byId.get(id));
			let writtenOff = 0;
			for (const entry of settled) {
				if (entry?.employeeId !== row.employeeId || entry.kind !== 'takeBack' || entry.status !== 'open')
					throw changed();
				const recovered = recoveredOf.get(entry.id) ?? 0;
				const left = paiseOf(takeBackLeftINR(entry)) - recovered;
				if (left < 0) throw changed();
				recoveredOf.delete(entry.id);
				const lost = commission.finalSettlement ? left : 0;
				writtenOff += lost;
				if (recovered === 0 && lost === 0) continue;
				await save({
					...entry,
					recovered: recovered
						? [...entry.recovered, { month: run.month, amountINR: recovered / 100, runId: run.id }]
						: entry.recovered,
					...(lost > 0
						? {
								status: 'writtenOff' as const,
								writtenOffBy: { month: run.month, runId: run.id, amountINR: lost / 100 },
							}
						: {}),
				});
			}
			// A take-back the run recovers that is no longer the person's open one, or a different sum written off.
			if (recoveredOf.size > 0 || writtenOff !== commission.writtenOffPaise) throw changed();
		}
	}

	/**
	 * For the run's posting, after it was approved: what it pays, recovers and writes off, by the shop each entry was
	 * earned at (the on-hold liability was booked there on the sale day, so it is cleared there, wherever the person
	 * works now).
	 */
	async clearing(run: Pick<PayrollRun, 'id' | 'rows'>, context?: TransactionContext): Promise<CommissionClearing[]> {
		const rows = run.rows.filter((row) => row.commission);
		if (!rows.length) return [];
		const entries = await this.repo.entriesFor(
			rows.map((row) => row.employeeId),
			context,
		);
		const at = new Map<string, CommissionClearing>();
		const shop = (locationId: string): CommissionClearing => {
			const one = at.get(locationId) ?? { locationId, paidPaise: 0, recoveredPaise: 0, writtenOffPaise: 0 };
			at.set(locationId, one);
			return one;
		};
		for (const entry of entries) {
			if (entry.kind === 'earned' && entry.paidRunId === run.id)
				shop(entry.locationId).paidPaise += paiseOf(entry.amountINR);
			if (entry.kind !== 'takeBack') continue;
			const recovered = roundMoney(
				entry.recovered.filter((r) => r.runId === run.id).reduce((sum, r) => sum + r.amountINR, 0),
			);
			if (recovered > 0) shop(entry.locationId).recoveredPaise += paiseOf(recovered);
			if (entry.writtenOffBy?.runId === run.id)
				shop(entry.locationId).writtenOffPaise += paiseOf(entry.writtenOffBy.amountINR);
		}
		return [...at.values()];
	}
}
