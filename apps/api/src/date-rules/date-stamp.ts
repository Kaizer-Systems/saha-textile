import type { DateStamp } from '@saha-textile/contracts';

/**
 * What Accounts › Keyed late says of an entry, taken with the entry. Kept as issued on purpose: the line tells what was
 * keyed that day, whatever is changed later; what is asked of today (undone, the day in the books) is read from the
 * entry's voucher.
 */
export interface LateFacts {
	/** The word for it: the document's kind, as the books name an entry's source, or a parcel's step. */
	what: string;
	/** The document it opens, when it has a page of its own. */
	documentId: string | null;
	number: string;
	party: string | null;
	amountPaise: number | null;
	/** Whose list it is on. */
	locationId: string | null;
	/** Its entry in the books; null for what posts none. */
	voucherId: string | null;
	reason: string | null;
}

/**
 * A write's audit row with the true day it recorded (`date`), how many days later it was keyed, and which level that is
 * judged by: what Accounts › Reports' "Backdated" and the accountant's list of late entries read. The route adds it to
 * its OWN row, inside the transaction of the save, so a save that fails leaves no line; nothing is kept on the record.
 * Kept as issued on purpose: the row says what was keyed that day, whatever is changed later (the change has its own row).
 */
export const stamped = <T extends Record<string, unknown>>(
	metadata: T,
	stamp: DateStamp | null,
	/** Of a day that has a level (`stamp.kind`): one keyed late is on the list with these. */
	late: LateFacts | null = null,
): T =>
	stamp
		? {
				...metadata,
				date: stamp.date,
				keyedLate: stamp.keyedLate,
				...(stamp.kind ? { lateKind: stamp.kind } : {}),
				...(stamp.kind && stamp.keyedLate && late ? { late } : {}),
			}
		: metadata;
