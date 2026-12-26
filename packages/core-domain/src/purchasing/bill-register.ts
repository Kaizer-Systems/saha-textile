import type { NumberingYears } from '../orders/numbering';
import type { TransactionContext } from '../ports/transaction-manager.port';
import { gstYearOf } from '../templates/law-values';
import { type FinancialYearBounds, financialYearOfDay } from './fiscal-year';
import { normalizeBillNumber } from './purchase-rules';

/**
 * The register of supplier papers already in the books ("bill seen before"), one for every kind of document that books
 * a supplier's paper: a purchase entry, an expense bill, a provider's fee invoice, a GST bill paid from petty cash, a
 * supplier's note, a staff claim's bill photo, a bill still unpaid when the books started. CGST rule 46(b) makes a supplier's number unique within a financial year, so the same supplier,
 * number and year is the same paper again, whichever screen it is typed on. The database holds each key once
 * (`once-per.ts`), written in the same transaction as the document that claims it and freed in the same transaction
 * as its cancel, void, undo or delete.
 */

/** A bill and a note can share a number without being the same paper, so the paper's class is part of its key. */
export type SupplierPaperClass = 'bill' | 'credit_note' | 'debit_note';

/** The kinds of document that hold a key. */
export type BillKeyHolderKind =
	| 'purchaseEntry'
	| 'expenseBill'
	| 'expenseBillCreditNote'
	| 'feeInvoice'
	| 'pettyExpense'
	| 'expenseClaim'
	| 'supplierNote'
	| 'partyOpening';

/** The document holding a key: enough to name it in a refusal and link to it. */
export interface BillKeyHolder {
	kind: BillKeyHolderKind;
	id: string;
	/** The holder's own page when it is part of another document (a credit note sits on its expense bill). */
	parentId: string | null;
	/** How the refusal names it: its own number once it has one ("PE/26-27/000012"), else null (a draft). */
	number: string | null;
	/** The supplier's number as typed on it (empty for a photo-only holder). */
	paperNumber: string;
}

/** A supplier's paper as a document carries it. */
export interface SupplierPaper {
	paper: SupplierPaperClass;
	/** Our record of the party, when the document names one. */
	supplierId: string | null;
	/** The GSTIN on the paper (or the party's), when there is one. */
	supplierGstin: string | null;
	/** The number as typed. */
	number: string;
	/** The paper's own date: its financial year is part of the key. */
	date: string;
}

/**
 * The financial year a supplier's number must be unique in, by the paper's own date: the GST financial year by law
 * (General Clauses Act s.3(21)), from RS-YEARS as the company has it installed, never the books' own year. A paper
 * dated before any GST year (before July 2017) falls back to the books' year.
 */
export function supplierBillYear(day: string, years: NumberingYears): FinancialYearBounds {
	return gstYearOf(years.gstYears, day) ?? financialYearOfDay(day, years.booksStartMonth);
}

/**
 * The keys one paper claims. A party is known two ways, by our record of it and by its GSTIN, and a paper claims a
 * key under each it has: a purchase entry names the record, a petty cash bill only the GSTIN, and both must meet when
 * they are the same bill. A paper with no number (a hand bill without one) has no key here; its photo covers it.
 */
export function supplierPaperKeys(paper: SupplierPaper, years: NumberingYears): string[] {
	const number = normalizeBillNumber(paper.number);
	if (!number) return [];
	const year = supplierBillYear(paper.date, years).from;
	const parties = [
		paper.supplierId ? `supplier:${paper.supplierId}` : null,
		paper.supplierGstin ? `gstin:${paper.supplierGstin.toUpperCase()}` : null,
	];
	return parties.flatMap((party) => (party ? [`${paper.paper}|${party}|${number}|${year}`] : []));
}

/**
 * The keys a bill's photo claims: the stored file itself, and its content hash when the library kept one (the same
 * picture uploaded twice is two files with one hash).
 */
export function billPhotoKeys(photo: { id: string; sha256: string | null }): string[] {
	return [`photo|file:${photo.id}`, ...(photo.sha256 ? [`photo|sha256:${photo.sha256}`] : [])];
}

/** One key as the register keeps it. */
export interface BillKeyRow {
	key: string;
	holder: BillKeyHolder;
	claimedAt: string;
}

/** Raised by `hold` when another document holds one of the keys (the unique index's answer, or the check before it). */
export class BillSeenBeforeError extends Error {
	constructor(
		/** The keys asked for; the caller reads who holds them once its transaction has ended. */
		readonly keys: readonly string[],
	) {
		super('this supplier paper is already in the books');
		this.name = 'BillSeenBeforeError';
	}
}

export interface SupplierBillRegisterPort {
	/**
	 * Makes `keys` the keys this holder holds, in the caller's transaction: keys it held and no longer names are freed
	 * (a bill whose number or date was changed), new ones are claimed. Raises `BillSeenBeforeError` when another
	 * holder has one of them; the transaction then ends with nothing written.
	 */
	hold(holder: BillKeyHolder, keys: readonly string[], at: string, context?: TransactionContext): Promise<void>;
	/** Frees every key the holder holds (its cancel, void, undo, reject or delete), in the caller's transaction. */
	release(holder: Pick<BillKeyHolder, 'kind' | 'id'>, context?: TransactionContext): Promise<void>;
	/** The first of `keys` another holder has, with that holder (for the words of a refusal). */
	heldByAnother(keys: readonly string[], own: Pick<BillKeyHolder, 'kind' | 'id'> | null): Promise<BillKeyRow | null>;
}
