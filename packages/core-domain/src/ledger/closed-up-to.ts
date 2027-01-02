import type { BookPart, PeriodLock, PeriodState } from '@saha-textile/contracts';

import { monthEnd, monthPlus } from '../days/days';
import { monthOf, monthsBetween, periodStateOf } from './ledger-rules';

/**
 * "Books closed up to" (Settings › Purchases and stock; developer, 26 Dec 2026): one store of locks. The day is read
 * from the month locks of Accounts › Periods and locks, and a day saved there shuts or opens those months.
 */

/** The parts of the books the day shuts together. */
export const CLOSED_UP_TO_PARTS = ['purchases', 'stock'] as const satisfies readonly BookPart[];

type Lock = Pick<PeriodLock, 'month' | 'part'>;

/**
 * The first month the day counts from: the one the books start in. Books with no start day go back to the oldest month
 * that holds an entry or a lock of these parts; null when there is none yet.
 */
export function closedFromMonth(input: {
	booksStartOn: string | null;
	oldestEntryOn: string | null;
	locks: readonly Lock[];
}): string | null {
	if (input.booksStartOn) return monthOf(input.booksStartOn);
	const months = input.locks
		.filter((lock) => CLOSED_UP_TO_PARTS.some((part) => part === lock.part))
		.map((lock) => lock.month);
	return [...(input.oldestEntryOn ? [monthOf(input.oldestEntryOn)] : []), ...months].sort()[0] ?? null;
}

/** The last day up to which both parts are locked with no month open between, counted from `first`; null when none is. */
export function closedUpTo(locks: readonly PeriodLock[], first: string | null, today: string): string | null {
	let closed: string | null = null;
	for (
		let month = first;
		month && CLOSED_UP_TO_PARTS.every((part) => periodStateOf(locks, month as string, part, today) === 'locked');
		month = monthPlus(month, 1)
	)
		closed = month;
	return closed && monthEnd(closed);
}

/**
 * The locks a new day asks for, part by part. A later day (or a first one) locks every month up to it that isn't locked
 * yet; an earlier one, or none, opens the months after it. A lock that already stands keeps its own reason.
 */
export function closeUpToPlan(input: {
	locks: readonly PeriodLock[];
	first: string | null;
	/** The day the locks say now (`closedUpTo`). */
	from: string | null;
	to: string | null;
	today: string;
}): { part: BookPart; months: string[]; state: Extract<PeriodState, 'locked' | 'open'> }[] {
	const { locks, first, from, to, today } = input;
	const back = !!from && (!to || to < from);
	const until = back ? from : to;
	if (!until) return [];
	const start = back && to ? monthPlus(monthOf(to), 1) : (first ?? monthOf(until));
	return CLOSED_UP_TO_PARTS.map((part) => ({
		part,
		months: monthsBetween(start, monthOf(until)).filter(
			(month) => (periodStateOf(locks, month, part, today) === 'locked') === back,
		),
		state: back ? ('open' as const) : ('locked' as const),
	})).filter(({ months }) => months.length > 0);
}
