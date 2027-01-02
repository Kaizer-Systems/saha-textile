import type { CommissionEntry, Order } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';
import { takeBackLeftINR } from './run';
import { entryStillEarnsINR, minusLinesOf, takeFromEntries, type CommissionTakeBackItem } from './take-back';

/**
 * A credit note undone on a bill whose salesman was changed (decisions S7 and S13). The commission belongs to the
 * bill's present salesman, who earns what the bill earns now: their entries are brought to the bill worked out again,
 * and the salesman before them, whose commission was taken back when the bill changed hands, gets nothing.
 */

/** When the bill's salesman was last changed; null: the bill still has the salesman it was made with. */
export function salesmanChangedAt(order: Pick<Order, 'history'>): string | null {
	return order.history.filter((entry) => entry.kind === 'salesman').at(-1)?.at ?? null;
}

/**
 * The entries of a bill's present salesman: their own, made since they were last put on the bill. Someone put back on
 * a bill starts again: what they earned the first time was taken back when the bill left them.
 */
export function entriesOfPresentSalesman<T extends Pick<CommissionEntry, 'employeeId' | 'createdAt'>>(
	order: Pick<Order, 'history' | 'salesman'>,
	entries: readonly T[],
): T[] {
	const since = salesmanChangedAt(order);
	return entries.filter(
		(entry) => entry.employeeId === order.salesman?.employeeId && (since === null || entry.createdAt >= since),
	);
}

export interface CommissionLevelled {
	/** Entries to save over: the unpaid ones worked again, and the undone note's minus lines dropped. */
	save: CommissionEntry[];
	/** New entries: for a line with none yet, and for what an entry already paid can't take in. */
	fresh: CommissionEntry[];
	/** Paid entries that earn less now, because the piece that is back takes their place or changes their rate. */
	back: CommissionTakeBackItem[];
	/** What the books owe the salesman more, in paise (below zero: less); what `back` takes is not in it. */
	paise: number;
}

const paiseOf = (inr: number): number => Math.round(inr * 100);
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/**
 * Brings a salesman's entries (`held`) to what the bill earns now (`now`: one entry for each line and step, as the
 * bill works out with this note's pieces back). Line by line and step by step:
 *
 * - an entry not yet paid is worked again as it stands: its amount, rule and pay date;
 * - of an entry already paid, the note's own minus line is dropped first, as far as payroll has not recovered it, and
 *   what is still missing becomes a new entry;
 * - where the entries hold more than the line earns now, an unpaid entry goes down and a paid one gives the rest back.
 *
 * A second run finds every line at what it earns and changes nothing.
 */
export function levelCommission(
	held: readonly CommissionEntry[],
	now: readonly CommissionEntry[],
	creditNoteId: string,
): CommissionLevelled {
	const out: CommissionLevelled = { save: [], fresh: [], back: [], paise: 0 };
	for (const line of now) {
		const rows = held.filter(
			(entry) => entry.kind === 'earned' && entry.lineId === line.lineId && entry.stepId === line.stepId,
		);
		const unpaid = rows.find((entry) => entry.paidMonth === null);
		const paid = rows.filter((entry) => entry.paidMonth !== null);
		// What the line has still to earn beyond what was paid for it and not taken back.
		let more = paiseOf(line.amountINR) - paiseOf(sum(paid.map((entry) => entryStillEarnsINR(held, entry))));
		const minus = paid.flatMap((entry) => minusLinesOf(held, entry.id));
		for (const own of minus.filter((entry) => entry.takesBack?.creditNoteId === creditNoteId)) {
			const dropped = Math.min(paiseOf(takeBackLeftINR(own)), Math.max(0, more));
			if (dropped === 0) continue;
			more -= dropped;
			const left = roundMoney(own.amountINR + dropped / 100);
			out.save.push(left < 0 ? { ...own, amountINR: left } : { ...own, status: 'cancelled' });
			// The books hold the whole of an open minus line; of one written off, only what payroll recovered.
			if (own.status === 'open') out.paise += dropped;
		}
		// Of the line's taxable value, what the entries already paid do not show.
		const taxableINR = roundMoney(Math.max(0, line.taxableINR - sum(paid.map((entry) => entry.taxableINR))));
		const amountINR = Math.max(0, more) / 100;
		if (unpaid) {
			const again = workedAgain(unpaid, { ...line, amountINR, taxableINR }, creditNoteId);
			if (again) out.save.push(again);
			out.paise += paiseOf(amountINR) - paiseOf(unpaid.amountINR);
		} else if (more > 0 || !rows.length) {
			out.fresh.push({ ...line, amountINR, earnedINR: amountINR, taxableINR });
			out.paise += paiseOf(amountINR);
		}
		if (more < 0) out.back.push(...takeFromEntries(held, paid, -more / 100));
	}
	return out;
}

/** An unpaid entry as the line works out now, without the undone note's cuts; null when that changes nothing. */
function workedAgain(entry: CommissionEntry, line: CommissionEntry, creditNoteId: string): CommissionEntry | null {
	const cuts = entry.cuts.filter((cut) => cut.creditNoteId !== creditNoteId);
	// Pieces that came back on another note stay in its taxable value, as they do on any entry that was cut.
	const taxableINR = Math.max(entry.taxableINR, line.taxableINR);
	const same =
		line.amountINR === entry.amountINR && taxableINR === entry.taxableINR && cuts.length === entry.cuts.length;
	if (same) return null;
	return {
		...entry,
		taxableINR,
		amountINR: line.amountINR,
		// What it earned before the cuts that stay.
		earnedINR: roundMoney(line.amountINR + sum(cuts.map((cut) => cut.amountINR))),
		trace: line.trace,
		payDate: line.payDate,
		cuts,
		status: line.amountINR > 0 || !cuts.length ? 'open' : 'cancelled',
	};
}
