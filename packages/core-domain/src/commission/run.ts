import type { CommissionEntry } from '@saha-textile/contracts';
import { monthEnd } from '../days/days';

/**
 * Sales commission in a payroll run (Salesman and commission brief, d3; decisions S6–S8). The run of a month takes
 * every open commission whose pay date falls in it or before (and wasn't paid), and every take-back not yet recovered.
 * A take-back comes off the month's commission first; when there is not enough, the rest is a payslip deduction within
 * the limit on deductions (the payroll rules' dated limit), and what doesn't fit waits for the next month (S7). The
 * leaving month's run is the full and final settlement: everything still on hold is paid (S8), and a take-back it can't
 * recover is written off.
 */

const paiseOf = (inr: number): number => Math.round(inr * 100);

/** What a take-back still has to recover. */
export function takeBackLeftINR(entry: CommissionEntry): number {
	const recovered = entry.recovered.reduce((s, r) => s + r.amountINR, 0);
	return Math.max(0, Math.round((-entry.amountINR - recovered) * 100) / 100);
}

export interface CommissionRunPlan {
	duePaise: number;
	entries: Array<{ entryId: string; paise: number }>;
	/** Take-backs to recover, oldest first, with what each still has to recover. */
	takeBacks: Array<{ entryId: string; paise: number }>;
	/** Earned but not due yet, by the month each falls due (none in a full and final settlement). */
	onHold: Array<{ month: string; paise: number }>;
	finalSettlement: boolean;
}

/** One person's commission for the run of `month`, from their entries. */
export function commissionRunPlan(
	entries: readonly CommissionEntry[],
	month: string,
	finalSettlement: boolean,
): CommissionRunPlan {
	const end = monthEnd(month);
	const open = [...entries]
		.filter((e) => e.status === 'open')
		.sort((a, b) => a.payDate.localeCompare(b.payDate) || a.createdAt.localeCompare(b.createdAt));
	const earned = open.filter((e) => e.kind === 'earned' && e.paidMonth === null && e.amountINR > 0);
	const due = earned.filter((e) => finalSettlement || e.payDate <= end);
	const later = earned.filter((e) => !due.includes(e));
	const byMonth = new Map<string, number>();
	for (const e of later)
		byMonth.set(e.payDate.slice(0, 7), (byMonth.get(e.payDate.slice(0, 7)) ?? 0) + paiseOf(e.amountINR));
	const takeBacks = open
		.filter((e) => e.kind === 'takeBack' && (finalSettlement || e.payDate <= end))
		.map((e) => ({ entryId: e.id, paise: paiseOf(takeBackLeftINR(e)) }))
		.filter((t) => t.paise > 0);
	return {
		duePaise: due.reduce((s, e) => s + paiseOf(e.amountINR), 0),
		entries: due.map((e) => ({ entryId: e.id, paise: paiseOf(e.amountINR) })),
		takeBacks,
		onHold: [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([m, paise]) => ({ month: m, paise })),
		finalSettlement,
	};
}

export interface CommissionRunSettlement {
	/** The Sales commission earning inside the gross. */
	earnedPaise: number;
	/** Taken back from the month's commission. */
	takenBackPaise: number;
	/** Taken back as a payslip deduction. */
	deductionPaise: number;
	/** Left for next month (it didn't fit the limit). */
	carriedPaise: number;
	/** Not recovered in a full and final settlement: written off. */
	writtenOffPaise: number;
	takeBacks: Array<{ entryId: string; paise: number; deducted: boolean }>;
}

/** The month's commission less its take-backs; nothing deducted yet (the earning comes first, it changes the room). */
export function commissionEarning(plan: CommissionRunPlan): number {
	const owed = plan.takeBacks.reduce((s, t) => s + t.paise, 0);
	return Math.max(0, plan.duePaise - owed);
}

/**
 * Settles the take-backs: from the month's commission first, then a deduction of at most `roomPaise` (what the limit
 * on deductions leaves after PF, ESI, professional tax, TDS and the advance), the rest carried, or written off in a
 * full and final settlement.
 */
export function settleCommissionRun(plan: CommissionRunPlan, roomPaise: number): CommissionRunSettlement {
	let fromCommission = plan.duePaise;
	let fromSalary = Math.max(0, roomPaise);
	const takeBacks: CommissionRunSettlement['takeBacks'] = [];
	let takenBack = 0;
	let deducted = 0;
	let left = 0;
	for (const t of plan.takeBacks) {
		const off = Math.min(t.paise, fromCommission);
		fromCommission -= off;
		takenBack += off;
		if (off > 0) takeBacks.push({ entryId: t.entryId, paise: off, deducted: false });
		const rest = t.paise - off;
		const cut = Math.min(rest, fromSalary);
		fromSalary -= cut;
		deducted += cut;
		if (cut > 0) takeBacks.push({ entryId: t.entryId, paise: cut, deducted: true });
		left += rest - cut;
	}
	return {
		earnedPaise: plan.duePaise - takenBack,
		takenBackPaise: takenBack,
		deductionPaise: deducted,
		carriedPaise: plan.finalSettlement ? 0 : left,
		writtenOffPaise: plan.finalSettlement ? left : 0,
		takeBacks,
	};
}
