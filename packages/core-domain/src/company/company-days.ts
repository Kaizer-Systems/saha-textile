import type { CompanyProfile, DateFieldId } from '@saha-textile/contracts';

import type { DateNeighbours, DateThing } from '../date-rules/check';
import { dayAfter } from '../days/days';
import type { BooksFacts } from './books-start';

/**
 * What limits the day the books start (DT-03): never after the first entry they hold, nor later than the day after their
 * opening balances (those would be left before the books), and a day already set moves earlier only by an Administrator.
 */
export function booksStartDays({
	current,
	superAdmin,
	earliestEntryOn,
	openingBalancesOn,
}: { current: string | null; superAdmin: boolean } & BooksFacts): { follows: DateThing[]; precedes: DateThing[] } {
	return {
		follows: superAdmin ? [] : [{ event: 'booksStartSet', on: current }],
		precedes: [
			{ event: 'firstEntry', on: earliestEntryOn },
			{ event: 'afterOpening', on: openingBalancesOn && dayAfter(openingBalancesOn) },
		],
	};
}

/** A new deed starts after the one in force began: that one keeps at least a day of its own. */
export const newDeedDays = (inForceFrom: string | null | undefined): { follows: DateThing[] } => ({
	follows: [{ event: 'afterDeed', on: inForceFrom && dayAfter(inForceFrom) }],
});

/** One day a save of Settings › Company changes: which it is, where it stands in the profile, and what limits it. */
export interface CompanyDay {
	field: Extract<DateFieldId, `company.${string}`>;
	value: string;
	path: string;
	record: DateNeighbours;
}

/**
 * The days a save changes besides the books' start, which has its own step (`booksStartMoveProblem`): the deed in force
 * and each director's first day. One sent as it was saved is not asked about again.
 */
export function companyDaysChanged(
	before: Pick<CompanyProfile, 'deedFrom' | 'directors'> | null,
	next: Pick<CompanyProfile, 'deedFrom' | 'earlierDeeds' | 'directors'>,
): CompanyDay[] {
	const days: CompanyDay[] = [];
	if (next.deedFrom && next.deedFrom !== before?.deedFrom)
		days.push({
			field: 'company.deedFrom',
			value: next.deedFrom,
			path: 'profile.deedFrom',
			record: newDeedDays(next.earlierDeeds.at(-1)?.from),
		});
	next.directors.forEach(({ id, since }, at) => {
		if (since !== before?.directors.find((one) => one.id === id)?.since)
			days.push({
				field: 'company.directorSince',
				value: since,
				path: `profile.directors.${at}.since`,
				record: {},
			});
	});
	return days;
}
