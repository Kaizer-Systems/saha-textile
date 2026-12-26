import type { NumberingYears } from '../orders/numbering';
import { supplierPaperKeys } from './bill-register';

/**
 * One supplier credit note settling purchase returns. A supplier often sends one note for several returns, so a note is
 * no return's own: each return keeps its own share (its settlement), and all the shares together never come to more than
 * the note's total. The note is known by the supplier, its number and the GST financial year of its own date, as every
 * supplier paper is. All amounts are in paise.
 */
export interface ReturnCreditNote {
	key: string;
	supplierId: string;
	/** The number as typed the first time. */
	number: string;
	/** The note's own date. */
	date: string;
	totalPaise: number;
	/** The shares of every return it settles, added up. */
	usedPaise: number;
}

/** The key a supplier credit note is known by; null when it has no number to know it by. */
export function returnCreditNoteKey(
	note: { supplierId: string; number: string; date: string },
	years: NumberingYears,
): string | null {
	return supplierPaperKeys({ paper: 'credit_note', supplierGstin: null, ...note }, years)[0] ?? null;
}

/** Raised when another return took a share of the credit note between its reading and this write: read it again. */
export class CreditNoteUsedMeanwhileError extends Error {
	constructor(readonly key: string) {
		super('this credit note was used by another return at the same moment');
		this.name = 'CreditNoteUsedMeanwhileError';
	}
}

export type CreditNoteShare =
	| { ok: true; totalPaise: number; usedPaise: number }
	| {
			ok: false;
			problem: 'credit_note_below_used' | 'credit_note_over_total';
			totalPaise: number;
			leftPaise: number;
	  };

/**
 * Whether a return's share fits its supplier's credit note, and what the note then stands at. The total is the one
 * typed now, else the one kept from an earlier share, else (a first share with no total typed) the note is for this
 * share alone. A total typed below what the note already settles is refused; one typed higher corrects it.
 */
export function creditNoteShare(input: {
	/** The total typed with this share; null when none was. */
	statedPaise: number | null;
	/** The total kept from an earlier share; null for a note not used yet. */
	keptPaise: number | null;
	usedPaise: number;
	sharePaise: number;
}): CreditNoteShare {
	const { statedPaise, keptPaise, usedPaise, sharePaise } = input;
	const totalPaise = statedPaise ?? keptPaise ?? usedPaise + sharePaise;
	const leftPaise = Math.max(0, totalPaise - usedPaise);
	if (totalPaise < usedPaise) return { ok: false, problem: 'credit_note_below_used', totalPaise, leftPaise };
	if (sharePaise > leftPaise) return { ok: false, problem: 'credit_note_over_total', totalPaise, leftPaise };
	return { ok: true, totalPaise, usedPaise: usedPaise + sharePaise };
}
