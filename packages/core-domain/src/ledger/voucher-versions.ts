import type { JournalVoucher } from '@saha-textile/contracts';

/**
 * Editing posted entries (brief "Refunds, fees and draft entries" §4 and round 2: E1, E1b, E3, E8; owner-approved
 * 19 Dec 2026). Pure rules the API applies and the voucher page follows.
 */

/**
 * E3 (owner, 19 Dec 2026), as an allow-list (the audit chat's finding the same day): the source kinds whose document
 * has its own way to undo or correct it, so its entry follows the document and is never changed on the voucher page.
 * Each, with where its undo lives (apps/api/src):
 * - paymentVoucher: cancel (self-invoices/self-invoices.service.ts cancelPaymentVoucher)
 * - supplierPayment: reverse (purchasing/purchase-entries.service.ts reversePayment)
 * - stockAdjustment: reverse (purchasing/stock-adjustment-pages.ts reverse), but not a count's own rows
 * - selfInvoice: cancel (self-invoices/self-invoices.service.ts cancel)
 * - purchaseEntry: void (purchasing/purchase-entries.service.ts void)
 * - giftCard: the sale undone (gift-cards/gift-cards.service.ts undoSale)
 * - expenseBill: cancel (expense-bills/expense-bills.ts cancel)
 * - yearClose, profitShare: posted again (ledger/year-close.ts postClosing)
 * - import: undone (ledger/books-import.ts undo)
 * - creditNote, creditNoteInputTax: cancel or a debit note (returns/returns.service.ts cancel, debitNote)
 * - taxInvoice: corrected only by a credit note against it (returns/returns.service.ts)
 * - refundVoucher: never edited or cancelled; a refused refund is tried again or paid by hand on the refund voucher
 *   (returns/refund-vouchers.service.ts)
 * - creditNoteRefund: Reverse this refund, the money never went out or came back (returns/returns.service.ts
 *   undoRefund). B7-ED5, landed with its undo.
 * - purchaseReturn: cancelled while sent with nothing settled, the goods never left or came back
 *   (purchasing/purchase-return-undo.service.ts); a settlement's refund entry has no undo, so it stays the voucher
 *   page's to change. B7-ED5, landed with its undo.
 * - stockTransfer: cancelled in transit, the goods never left or returned to sender (transfers/transfers.service.ts
 *   undo); once received, a transfer back is a new transfer (sendBack). B7-ED5, landed with its undo.
 * Every other source (a bank line, a bank transfer, a cash move, a depreciation run, a petty refill…) has no undo of
 * its own, so its entry stays editable and reversible on its own voucher page.
 */
export const DOCUMENT_SOURCES: readonly string[] = [
	'paymentVoucher',
	'supplierPayment',
	'stockAdjustment',
	'selfInvoice',
	'purchaseEntry',
	'giftCard',
	'expenseBill',
	'yearClose',
	'profitShare',
	'import',
	'creditNote',
	'creditNoteInputTax',
	'taxInvoice',
	'refundVoucher',
	'stockTransfer',
	'purchaseReturn',
	'creditNoteRefund',
];

/**
 * E3: an entry a document posted is changed only through its document, never on its own page: its Edit and Reverse
 * are hidden there and the server refuses both. A stock count's own adjustment rows (`<countId>:<variantId>`) have no
 * reverse of their own, so they stay the voucher page's to change.
 */
export function postedByDocument(
	voucher: Pick<JournalVoucher, 'source'> & { idempotencyKey?: string | null },
): boolean {
	const source = voucher.source;
	if (!source || !DOCUMENT_SOURCES.includes(source.type)) return false;
	// A supplier's refund on a debit note (`purchaseReturn:<id>:refund:<settlement>`) has no undo of its own.
	if (source.type === 'purchaseReturn' && voucher.idempotencyKey?.includes(':refund:')) return false;
	return !(source.type === 'stockAdjustment' && source.id.includes(':'));
}

/** Why a voucher can't be edited into its next version, or null when it can (E1b's edge cases). */
export type EditRefusal =
	'voucher_posted_by_document' | 'voucher_not_editable' | 'voucher_changed' | 'voucher_problem:already_reversed';

type Editable = Pick<JournalVoucher, 'source' | 'reversalOfId' | 'reversedById' | 'supersededById' | 'version'> & {
	idempotencyKey?: string | null;
};

/**
 * E1b: a document's entry changes through its document (E3); a reversal is never edited; a save made on a version
 * someone has since replaced is refused ("changed by someone else, reload"); an entry already reversed can't be edited.
 */
export function editRefusal(voucher: Editable, expectedVersion: number): EditRefusal | null {
	if (postedByDocument(voucher)) return 'voucher_posted_by_document';
	if (voucher.reversalOfId) return 'voucher_not_editable';
	if (voucher.supersededById || voucher.version !== expectedVersion) return 'voucher_changed';
	if (voucher.reversedById) return 'voucher_problem:already_reversed';
	return null;
}

type Line = JournalVoucher['lines'][number];
type Diff = { field: string; before?: unknown; after?: unknown };
const LINE_FIELDS = ['ledgerId', 'locationId', 'debitPaise', 'creditPaise', 'narration'] as const;
const lineShape = (line: Line) => ({
	ledgerId: line.ledgerId,
	locationId: line.locationId,
	debitPaise: line.debitPaise,
	creditPaise: line.creditPaise,
});

/**
 * D5: exactly what a new version changed, field by field, for its history: the kind, date, narration, reversal date
 * and files, then each line by its place (`line:2:ledgerId`), with a line added or removed as a whole (`line:3`).
 */
export function versionDiffs(
	previous: Pick<JournalVoucher, 'kind' | 'date' | 'narration' | 'reverseOn' | 'attachments' | 'lines'>,
	next: Pick<JournalVoucher, 'kind' | 'date' | 'narration' | 'reverseOn' | 'attachments' | 'lines'>,
): Diff[] {
	const diffs: Diff[] = [];
	for (const field of ['kind', 'date', 'narration', 'reverseOn'] as const)
		if (previous[field] !== next[field]) diffs.push({ field, before: previous[field], after: next[field] });
	const files = (voucher: typeof previous) => voucher.attachments.map((file) => file.name).join(', ');
	if (files(previous) !== files(next))
		diffs.push({ field: 'attachments', before: files(previous), after: files(next) });
	for (let index = 0; index < Math.max(previous.lines.length, next.lines.length); index += 1) {
		const [before, after] = [previous.lines[index], next.lines[index]];
		if (!before) diffs.push({ field: `line:${index + 1}`, after: lineShape(after as Line) });
		else if (!after) diffs.push({ field: `line:${index + 1}`, before: lineShape(before) });
		else
			for (const field of LINE_FIELDS)
				if (before[field] !== after[field])
					diffs.push({ field: `line:${index + 1}:${field}`, before: before[field], after: after[field] });
	}
	return diffs;
}

/** What a voucher's lines move on one ledger: debit positive, credit negative. */
export function netOn(
	lines: readonly Pick<Line, 'ledgerId' | 'debitPaise' | 'creditPaise'>[],
	ledgerId: string,
): number {
	return lines.reduce((sum, line) => sum + (line.ledgerId === ledgerId ? line.debitPaise - line.creditPaise : 0), 0);
}

/**
 * E1b: a bank line matched to the entry stays matched to its new version while the version moves the same money on
 * that bank's ledger; otherwise (another amount, or another bank) the match is released.
 */
export function bankMatchKept(
	previous: Pick<JournalVoucher, 'lines'>,
	next: Pick<JournalVoucher, 'lines'>,
	bankLedgerId: string,
): boolean {
	return netOn(previous.lines, bankLedgerId) === netOn(next.lines, bankLedgerId);
}
