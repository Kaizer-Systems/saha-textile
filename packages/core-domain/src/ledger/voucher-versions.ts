import type { JournalVoucher } from '@saha-textile/contracts';

/**
 * Editing posted entries (brief "Refunds, fees and draft entries" §4 and round 2: E1, E1b, E3, E8; owner-approved
 * 19 Dec 2026). Pure rules the API applies and the voucher page follows.
 */

/**
 * Sources that only say where an entry came from (an entry made from a bank statement line, drafted and confirmed
 * by a person): the entry is still the person's own and is edited or reversed on its own page. Every other source is
 * a document (a receipt, a bill, a refund, a payroll run…) that posts and changes its own entry.
 */
export const ENTRY_SOURCES: readonly string[] = ['bankLine'];

/**
 * E3: an entry a document posted is changed only through its document, never on its own page: its Edit and Reverse
 * are hidden there and the server refuses both.
 */
export function postedByDocument(voucher: Pick<JournalVoucher, 'source'>): boolean {
	return !!voucher.source && !ENTRY_SOURCES.includes(voucher.source.type);
}
