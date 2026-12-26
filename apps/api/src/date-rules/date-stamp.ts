import type { DateStamp } from '@saha-textile/contracts';

/**
 * A write's audit row with the true day it recorded (`date`), how many days later it was keyed, and which level that is
 * judged by: what Accounts › Reports' "Backdated" and the accountant's list of late entries read. The route adds it to
 * its OWN row, inside the transaction of the save, so a save that fails leaves no line; nothing is kept on the record.
 * Kept as issued on purpose: the row says what was keyed that day, whatever is changed later (the change has its own row).
 */
export const stamped = <T extends Record<string, unknown>>(metadata: T, stamp: DateStamp | null): T =>
	stamp
		? {
				...metadata,
				date: stamp.date,
				keyedLate: stamp.keyedLate,
				...(stamp.kind ? { lateKind: stamp.kind } : {}),
			}
		: metadata;
