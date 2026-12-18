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

/** Why a voucher can't be edited into its next version, or null when it can (E1b's edge cases). */
export type EditRefusal =
	'voucher_posted_by_document' | 'voucher_not_editable' | 'voucher_changed' | 'voucher_problem:already_reversed';

type Editable = Pick<
	JournalVoucher,
	'source' | 'kind' | 'reversalOfId' | 'reversedById' | 'supersededById' | 'version'
>;

/**
 * E1b: a document's entry changes through its document (E3); a reversal, an opening entry or a document posting is
 * never edited; a save made on a version someone has since replaced is refused ("changed by someone else, reload");
 * an entry already reversed can't be edited.
 */
export function editRefusal(voucher: Editable, expectedVersion: number): EditRefusal | null {
	if (postedByDocument(voucher)) return 'voucher_posted_by_document';
	if (voucher.reversalOfId || voucher.kind === 'opening' || voucher.kind === 'document')
		return 'voucher_not_editable';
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
