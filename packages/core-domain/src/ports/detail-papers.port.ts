import type { DetailOpenWork, DetailPaper, DocumentKind } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Whose papers are meant: every one of ours, those of some locations, of a business or supplier, or of an employee. */
export type DetailPapersOf =
	| { kind: 'company' }
	/** `unplaced`: with the papers that keep no location, because these locations print as theirs. */
	| { kind: 'places'; ids: readonly string[]; unplaced: boolean }
	| { kind: 'party'; id: string }
	| { kind: 'employee'; id: string };

/** An issued paper as the list shows it. */
export interface CarryingPaper {
	/** What its kept details are named by (`<paper>:<record>`); null for one that no print of ours was made of. */
	key: string | null;
	paper: DocumentKind;
	number: string;
	/** The India day it is dated. */
	day: string;
	record: string | null;
	/** The page its number opens; not looked up inside a step, which only asks which papers they are. */
	opens: DetailPaper['opens'];
}

/** What isn't issued yet, and the orders a supplier already has. */
export type OpenWork = Omit<DetailOpenWork, 'igst'>;

/**
 * The papers that carry a detail, for the window asked when it changes ("When a detail changes", approved 31 Dec 2026):
 * ours that went to somebody (invoices, notes, receipts, vouchers, challans, sent orders, payslips), never the books'
 * own entries.
 */
export interface DetailPapersPort {
	/** Whether an issued paper dated from a day on carries it (null: any day). Read in the step that saves the change. */
	carried(of: DetailPapersOf, from: string | null, context?: TransactionContext): Promise<boolean>;
	/** How many issued papers carry it, and how many of those are dated from a day on. */
	count(of: DetailPapersOf, from: string | null): Promise<{ issued: number; since: number }>;
	/** How much isn't issued yet. */
	openCount(of: DetailPapersOf): Promise<number>;
	/** A business's open orders and a supplier's papers that aren't sent, and the orders the supplier already has. */
	openWork(partyId: string, context?: TransactionContext): Promise<{ work: OpenWork[]; sent: OpenWork[] }>;
	/** Issued papers, the newest day first, without those of the records named. */
	list(
		of: DetailPapersOf,
		page: { skip: number; limit: number; without: readonly string[] },
	): Promise<CarryingPaper[]>;
	/**
	 * The ones nobody has received: never printed or sent, and with no e-invoice or e-way bill. With `keys`, which of
	 * those papers that still holds for, read in the saving step.
	 */
	notHandedOut(
		of: DetailPapersOf,
		limit: number,
		only?: { keys: readonly string[]; context?: TransactionContext },
	): Promise<CarryingPaper[]>;
	/**
	 * Marks papers a slip puts right, in the step that saves it. A first print at the same moment either came first, and
	 * the step runs again and finds the paper handed out, or finds the mark and reads the details again.
	 */
	putRight(keys: readonly string[], context?: TransactionContext): Promise<void>;
	/** The ones whose e-invoice was acknowledged after a moment, still stands and has no e-way bill. */
	freshEInvoices(of: DetailPapersOf, after: string): Promise<(CarryingPaper & { ackDate: string })[]>;
}
