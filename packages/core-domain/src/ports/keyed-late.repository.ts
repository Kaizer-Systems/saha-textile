import type { DateLateKind, KeyedLateChip, KeyedLateStatus } from '@saha-textile/contracts';

import type { LateLevels } from '../date-rules/keyed-late';
import type { PlaceSet } from '../locations/location-rules';
import type { TransactionContext } from './transaction-manager.port';

/** One line of the audit log keyed later than the levels allow for, with what became of its entry since. */
export interface KeyedLateEntry {
	id: string;
	kind: DateLateKind;
	what: string;
	documentId: string | null;
	number: string;
	/** Its entry in the books, of the version that stands; null for what posts none. */
	voucherId: string | null;
	party: string | null;
	amountPaise: number | null;
	locationId: string | null;
	reason: string | null;
	keyedAt: string;
	happenedOn: string;
	daysLate: number;
	byUserId: string | null;
	/** The day the books have that version on. */
	bookedOn: string | null;
	/** A parcel that left before these were made, and the GST of its pieces on them. */
	laterInvoices: { number: string; date: string }[];
	laterTaxINR: number;
	status: KeyedLateStatus;
	seenBy: string | null;
	seenAt: string | null;
}

/** Whose lines, by which levels. A line of a record with no location is seen by whoever sees any location. */
export interface KeyedLateScope {
	levels: Readonly<LateLevels>;
	places: PlaceSet;
}

export interface KeyedLateFilter extends KeyedLateScope {
	/** The moments the lines were keyed between: from the first, before the second. */
	from: string;
	before: string;
	chip: KeyedLateChip;
	search: string;
	page: number;
	pageSize: number;
}

export interface KeyedLateRepository {
	/** One page, the latest keyed first, with each kind's and status's number of lines. */
	page(filter: KeyedLateFilter): Promise<{
		items: KeyedLateEntry[];
		total: number;
		groups: { kind: DateLateKind; status: KeyedLateStatus; count: number }[];
	}>;
	/** The lines still to look at, whenever they were keyed; with `ids`, those among them. */
	waiting(scope: KeyedLateScope & { ids?: readonly string[] }): Promise<{ id: string; number: string }[]>;
	/** How many lines are still to look at, whenever they were keyed. */
	countWaiting(scope: KeyedLateScope): Promise<number>;
	/** Marks lines seen, once each: a line somebody else marked meanwhile keeps their mark. Answers those marked now. */
	markSeen(
		ids: readonly string[],
		seen: { by: string | null; at: string },
		context: TransactionContext,
	): Promise<string[]>;
}
