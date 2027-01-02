import type { Employee, PayrollAdvance } from '@saha-textile/contracts';

import { advanceFromPay } from './payroll-statutory';

/**
 * What a staff member owes is kept as advances in their name, from three beginnings: an advance given, money paid over
 * for a month already run, and a cash box's shortage they answer for. The last two are one for each month and person,
 * and one for each time a cash sheet was settled (`settledAs`), so their ids are made from those.
 */
export const paidOverAdvanceId = (month: string, employeeId: string): string => `adv_over_${month}_${employeeId}`;
export const shortageAdvanceId = (settled: string): string => `adv_short_${settled}`;

/** Whether an advance is one given from cash or bank, the only kind with an undo of its own. */
export function wasGiven(advance: Pick<PayrollAdvance, 'id'>): boolean {
	return !['adv_over_', 'adv_short_'].some((start) => advance.id.startsWith(start));
}

/**
 * The day the oldest advance still owed was given. What comes off pay or is paid back clears the oldest advance first,
 * so what is owed now belongs to the newest ones. Null when nothing is owed, or more than the advances on file hold.
 */
export function oldestOpenAdvanceDay(
	advances: readonly Pick<PayrollAdvance, 'givenOn' | 'amountPaise' | 'undone'>[],
	owedPaise: number,
): string | null {
	if (owedPaise <= 0) return null;
	let newer = 0;
	const standing = advances.filter((a) => !a.undone).sort((a, b) => b.givenOn.localeCompare(a.givenOn));
	return standing.find((a) => (newer += a.amountPaise) >= owedPaise)?.givenOn ?? null;
}

/** What a person owes, and repays each month, once an advance given by mistake is undone. */
export interface AdvanceUndone {
	advanceDueINR: number;
	advancePerMonthINR: number;
	/** The part of the advance no longer owed (a payroll took it, or it was received back), in paise: 0 to undo it. */
	takenBackPaise: number;
}

/**
 * An advance given is undone whole or not at all: its amount comes off what the payroll may still take, and while part
 * of it is no longer owed there, that part is said (`takenBackPaise`). What is to be repaid in cash is another debt
 * and never pays for it. The monthly amount goes back to what it was before this advance, when this advance set the
 * amount in force and no advance came after it; otherwise it stays as it is.
 */
export function advanceUndone(input: {
	advance: Pick<PayrollAdvance, 'amountPaise' | 'createdAt' | 'perMonth'>;
	/** The person's other advances that stand. */
	others: readonly Pick<PayrollAdvance, 'createdAt'>[];
	person: Pick<Employee, 'advanceDueINR' | 'advancePerMonthINR' | 'repayInCashINR'>;
}): AdvanceUndone {
	const { advance, others, person } = input;
	const last = others.every((other) => other.createdAt < advance.createdAt);
	const set = last && advance.perMonth?.setINR === person.advancePerMonthINR ? advance.perMonth : null;
	return {
		advanceDueINR: (Math.round(person.advanceDueINR * 100) - advance.amountPaise) / 100,
		advancePerMonthINR: set ? set.beforeINR : person.advancePerMonthINR,
		takenBackPaise: Math.max(0, advance.amountPaise - advanceFromPay(person)),
	};
}
