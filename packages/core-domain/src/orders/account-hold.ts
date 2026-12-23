import type { LedgerEntry } from '@saha-textile/contracts';

import { fromPaise, toPaise } from '../purchasing/money';

/**
 * An order on account and the business's own account (OS-09, audit verdict 23 Dec 2026; lead's decision): the business
 * is charged from its tax invoices. The order's own row (`orderOnAccount`, written when it is placed on account) is
 * only a hold against the credit limit; it is let go of as invoices are made, pieces are left out, or the order is
 * cancelled, each time with an `orderHoldRelease` row (entries are never edited). So "credit used" is always the hold
 * still standing plus the invoices not yet paid, and a piece left out is never owed.
 *
 * Pure, in whole paise.
 */

type HoldRow = Pick<LedgerEntry, 'id' | 'kind' | 'amountINR' | 'documentType' | 'documentId' | 'reversalOf'>;

/**
 * What an order still holds of its buyer's credit limit: its on-account rows not reversed, less every release. Rows
 * of other documents, and the order's own receipts, count for nothing here.
 */
export function holdLeftPaise(entries: readonly HoldRow[], orderId: string): number {
	const own = entries.filter((row) => row.documentType === 'order' && row.documentId === orderId);
	const reversed = new Set(own.flatMap((row) => (row.reversalOf ? [row.reversalOf] : [])));
	const held = own
		.filter((row) => row.kind === 'orderOnAccount' && !reversed.has(row.id))
		.reduce((sum, row) => sum + toPaise(row.amountINR), 0);
	const released = own
		.filter((row) => row.kind === 'orderHoldRelease')
		.reduce((sum, row) => sum - toPaise(row.amountINR), 0);
	return Math.max(0, held - released);
}

/**
 * How much of the hold to let go of now. An invoice lets go of its own total (never more than is held); once every
 * piece of the order is decided (on an invoice or left out), or the order is cancelled, all that is left goes.
 */
export function holdReleasePaise(input: { holdLeftPaise: number; invoicePaise?: number; allDecided: boolean }): number {
	const left = Math.max(0, input.holdLeftPaise);
	return input.allDecided ? left : Math.min(left, Math.max(0, input.invoicePaise ?? 0));
}

/** The two rows an invoice of an on-account order writes, in rupees: the hold let go of, and the charge. */
export function invoiceOnAccount(input: { holdLeftPaise: number; invoiceTotalINR: number; allDecided: boolean }): {
	releaseINR: number;
	chargeINR: number;
} {
	const invoicePaise = toPaise(input.invoiceTotalINR);
	return {
		releaseINR: fromPaise(
			holdReleasePaise({ holdLeftPaise: input.holdLeftPaise, invoicePaise, allDecided: input.allDecided }),
		),
		chargeINR: fromPaise(invoicePaise),
	};
}
