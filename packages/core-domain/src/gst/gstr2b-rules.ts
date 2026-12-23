import type { TaxRuleEntry } from '@saha-textile/contracts';

import { normalizeBillNumber } from '../purchasing/purchase-rules';
import { financialYear } from './gst-calendar';

/**
 * GSTR-2B against our purchases (accounts brief G5). Pure: the 2B file downloaded from the GST portal is read into
 * lines, each supplier invoice is matched to our posted purchase bill by the supplier's GSTIN and the bill number,
 * and the input credit GSTR-3B may claim is the credit of the lines accepted on the portal (IMS) that our books agree
 * with (rule 36(4): only what 2B shows, and never more than our bill). Amounts are paise.
 *
 * - Matched: same GSTIN and bill number, taxable value and each tax within ₹1.
 * - Different: same GSTIN and bill number, amounts apart; credit is the lower of the two per tax.
 * - Only in 2B: the supplier reported a bill we have not entered; enter it, then accept.
 * - Only in our books: posted with credit, not yet in any 2B; the credit is held until the supplier files.
 * - A credit or debit note from a supplier changes credit by its own amount.
 */

/** Taxes in paise. */
export interface TaxHeads {
	igst: number;
	cgst: number;
	sgst: number;
}

export type Gstr2bKind = 'invoice' | 'credit' | 'debit';

/** A supplier's document as GSTR-2B shows it. */
export interface Gstr2bLine {
	/** `<supplier GSTIN>|<kind>|<normalized number>`: one per document. */
	key: string;
	kind: Gstr2bKind;
	supplierGstin: string;
	supplierName: string;
	number: string;
	/** `YYYY-MM-DD`. */
	date: string;
	/** The supplier's GSTR-1 period, `YYYY-MM`, and the day they filed it. */
	supplierPeriod: string | null;
	filedOn: string | null;
	taxable: number;
	igst: number;
	cgst: number;
	sgst: number;
	reverseCharge: boolean;
	/** 2B's own "ITC available" flag; a line marked not available is never claimed. */
	itcAvailable: boolean;
	reason: string | null;
	/**
	 * Audit 2 C-15: an amended invoice (2B's B2BA) names the number it amends; null for every other line. It is matched
	 * to our bill by its own number or by the one it amends.
	 */
	amends?: string | null;
}

export interface Gstr2bFile {
	gstin: string;
	/** `YYYY-MM`. */
	month: string;
	generatedOn: string | null;
	lines: Gstr2bLine[];
	/** Sections read but not matched here (amendments, ISD, imports), with how many documents each held. */
	notRead: { section: string; count: number }[];
}

/** One of our posted purchase bills that claims credit. */
export interface BooksBill {
	entryId: string;
	entryNumber: string;
	supplierGstin: string;
	supplierName: string;
	billNumber: string;
	billDate: string;
	taxable: number;
	igst: number;
	cgst: number;
	sgst: number;
}

export type Gstr2bResult = 'matched' | 'different' | 'only_2b' | 'only_books' | 'note';
/** What was done on the portal's Invoice Management System, or `held` for a bill the supplier has not reported. */
export type ImsAction = 'accept' | 'reject' | 'pending' | 'held';

export interface Gstr2bRow {
	key: string;
	result: Gstr2bResult;
	kind: Gstr2bKind;
	supplierGstin: string;
	supplierName: string;
	number: string;
	date: string;
	reverseCharge: boolean;
	itcAvailable: boolean;
	books: (TaxHeads & { taxable: number }) | null;
	twoB: (TaxHeads & { taxable: number }) | null;
	entryId: string | null;
	entryNumber: string | null;
	action: ImsAction;
}

const SECTIONS_NOT_READ = ['cdnra', 'isd', 'isda', 'impg', 'impgsez', 'ecom', 'ecoma'] as const;
const TOLERANCE_PAISE = 100;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const money = (value: unknown): number =>
	typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : 0;
/** `dd-mm-yyyy` → `yyyy-mm-dd`; anything else is unreadable. */
const isoDay = (value: unknown): string | null => {
	const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text(value));
	return match ? `${match[3]}-${match[2]}-${match[1]}` : null;
};
/** `MMYYYY` → `YYYY-MM`. */
const isoMonth = (value: unknown): string | null => {
	const match = /^(0[1-9]|1[0-2])(\d{4})$/.exec(text(value));
	return match ? `${match[2]}-${match[1]}` : null;
};

/** A document's money: its own totals, or the sum of its items when the totals are left out. */
function amounts(doc: Record<string, unknown>): { taxable: number } & TaxHeads {
	const items = list(doc['items']);
	const sum = (field: string) => items.reduce((total, item) => total + money(item[field]), 0);
	const pick = (field: string) => (field in doc ? money(doc[field]) : sum(field));
	return { taxable: pick('txval'), igst: pick('igst'), cgst: pick('cgst'), sgst: pick('sgst') };
}

/**
 * The key a supplier's bill is matched by: its GSTIN, its normalized number and the GST financial year of its date, since
 * a supplier's numbers need only be unique within a financial year (rule 46(b); audit MC-03): a bill numbered "1" this
 * April is never taken for last year's "1".
 */
export const billMatchKey = (
	supplierGstin: string,
	number: string,
	day: string,
	law: readonly TaxRuleEntry[],
): string =>
	`${supplierGstin.toUpperCase()}|invoice|${normalizeBillNumber(number)}|${financialYear(day.slice(0, 7), law)?.label ?? ''}`;

/**
 * The document's line, or null when its number or day can't be read. An amended invoice (`amends`, the number it
 * amends) has a key of its own, so it never shares one with an original line of the same file.
 */
function lineOf(
	supplier: Record<string, unknown>,
	doc: Record<string, unknown>,
	kind: Gstr2bKind,
	number: string,
	amends: string | null = null,
): Gstr2bLine | null {
	const date = isoDay(doc['dt']);
	const supplierGstin = text(supplier['ctin']).toUpperCase();
	if (!number || !date || !supplierGstin) return null;
	return {
		key: `${supplierGstin}|${amends === null ? kind : 'amended'}|${normalizeBillNumber(number)}`,
		kind,
		supplierGstin,
		supplierName: text(supplier['trdnm']),
		number,
		date,
		supplierPeriod: isoMonth(supplier['supprd']),
		filedOn: isoDay(supplier['supfildt']),
		...amounts(doc),
		reverseCharge: text(doc['rev']).toUpperCase() === 'Y',
		itcAvailable: text(doc['itcavl']).toUpperCase() !== 'N',
		reason: text(doc['rsn']) || null,
		amends,
	};
}

/**
 * The 2B file as the portal gives it (with or without its `data` wrapper) for one GSTIN and month. Refused with
 * `gstr2b_file_unreadable` when it isn't a 2B file, and with `gstr2b_line_unreadable` when a document has no number
 * or day.
 */
export function parseGstr2b(file: unknown): Gstr2bFile {
	const root = isRecord(file) && isRecord(file['data']) ? file['data'] : file;
	if (!isRecord(root)) throw new Error('gstr2b_file_unreadable');
	const gstin = text(root['gstin']).toUpperCase();
	const month = isoMonth(root['rtnprd']);
	const docs = root['docdata'];
	if (!gstin || !month || !isRecord(docs)) throw new Error('gstr2b_file_unreadable');
	const lines: Gstr2bLine[] = [];
	const add = (line: Gstr2bLine | null) => {
		if (!line) throw new Error('gstr2b_line_unreadable');
		lines.push(line);
	};
	for (const supplier of list(docs['b2b']))
		for (const invoice of list(supplier['inv'])) add(lineOf(supplier, invoice, 'invoice', text(invoice['inum'])));
	for (const supplier of list(docs['cdnr']))
		for (const note of list(supplier['nt']))
			add(
				lineOf(
					supplier,
					note,
					text(note['typ']).toUpperCase() === 'D' ? 'debit' : 'credit',
					text(note['ntnum']),
				),
			);
	// Audit 2 C-15: an invoice the supplier amended (B2BA), with the number it amends (the original's when unchanged).
	for (const supplier of list(docs['b2ba']))
		for (const invoice of list(supplier['inv'])) {
			const number = text(invoice['inum']);
			add(lineOf(supplier, invoice, 'invoice', number, text(invoice['oinum']) || number));
		}
	const notRead = SECTIONS_NOT_READ.map((section) => ({
		section,
		count: list(docs[section]).reduce(
			(total, supplier) =>
				total +
				Math.max(1, list(supplier['inv']).length + list(supplier['nt']).length + list(supplier['boe']).length),
			0,
		),
	})).filter((s) => s.count > 0);
	return { gstin, month, generatedOn: isoDay(root['gendt']), lines, notRead };
}

const within = (a: TaxHeads & { taxable: number }, b: TaxHeads & { taxable: number }) =>
	(['taxable', 'igst', 'cgst', 'sgst'] as const).every((field) => Math.abs(a[field] - b[field]) <= TOLERANCE_PAISE);

/** The action a row starts with before anyone records what was done on the portal. */
export function defaultAction(result: Gstr2bResult, itcAvailable: boolean): ImsAction {
	if (result === 'only_books') return 'held';
	if (!itcAvailable) return 'reject';
	return result === 'matched' || result === 'note' ? 'accept' : 'pending';
}

/**
 * 2B's lines against our bills. Each 2B invoice finds the bill with the same supplier GSTIN and normalized number (an
 * amended invoice its own number's, else the one it amends; audit 2 C-15), each bill once; bills left over are only in
 * our books. Recorded actions (`decisions`, by row key) replace the defaults; a bill only in our books stays held
 * whatever was recorded.
 */
export function reconcile2b(
	lines: readonly Gstr2bLine[],
	bills: readonly BooksBill[],
	decisions: Readonly<Record<string, ImsAction>>,
	law: readonly TaxRuleEntry[],
): Gstr2bRow[] {
	const byKey = new Map(
		bills.map((bill) => [billMatchKey(bill.supplierGstin, bill.billNumber, bill.billDate, law), bill]),
	);
	const used = new Set<string>();
	const open = (number: string | null | undefined, line: Gstr2bLine) => {
		const bill = number ? byKey.get(billMatchKey(line.supplierGstin, number, line.date, law)) : undefined;
		return bill && !used.has(bill.entryId) ? bill : undefined;
	};
	const rows: Gstr2bRow[] = lines.map((line) => {
		const bill = line.kind === 'invoice' ? (open(line.number, line) ?? open(line.amends, line)) : undefined;
		if (bill) used.add(bill.entryId);
		const twoB = { taxable: line.taxable, igst: line.igst, cgst: line.cgst, sgst: line.sgst };
		const books = bill ? { taxable: bill.taxable, igst: bill.igst, cgst: bill.cgst, sgst: bill.sgst } : null;
		const result: Gstr2bResult =
			line.kind !== 'invoice' ? 'note' : !books ? 'only_2b' : within(books, twoB) ? 'matched' : 'different';
		const recorded = decisions[line.key];
		return {
			key: line.key,
			result,
			kind: line.kind,
			supplierGstin: line.supplierGstin,
			supplierName: line.supplierName || bill?.supplierName || '',
			number: line.number,
			date: line.date,
			reverseCharge: line.reverseCharge,
			itcAvailable: line.itcAvailable,
			books,
			twoB,
			entryId: bill?.entryId ?? null,
			entryNumber: bill?.entryNumber ?? null,
			action: recorded && recorded !== 'held' ? recorded : defaultAction(result, line.itcAvailable),
		};
	});
	for (const bill of bills.filter((b) => !used.has(b.entryId)))
		rows.push({
			key: `books|${bill.entryId}`,
			result: 'only_books',
			kind: 'invoice',
			supplierGstin: bill.supplierGstin,
			supplierName: bill.supplierName,
			number: bill.billNumber,
			date: bill.billDate,
			reverseCharge: false,
			itcAvailable: true,
			books: { taxable: bill.taxable, igst: bill.igst, cgst: bill.cgst, sgst: bill.sgst },
			twoB: null,
			entryId: bill.entryId,
			entryNumber: bill.entryNumber,
			action: 'held',
		});
	return rows;
}

/**
 * The credit GSTR-3B table 4A(5) may claim from 2B: accepted rows only, never on reverse charge (claimed through the
 * self-invoice) or a line 2B marks not available. A matched or different bill claims the lower of 2B and our bill per
 * tax; a supplier's credit note takes its credit back, a debit note adds to it. A bill only in 2B claims nothing until it
 * is entered.
 *
 * Audit A-21: a bill booked late (`claimedLate`: the ids of bills whose input tax waited on "GST input awaiting claim"
 * and is claimed by its own voucher) claims nothing here, in any month's 2B: its credit counts once, in the return of
 * the month that voucher is dated.
 */
export function claimFrom2b(rows: readonly Gstr2bRow[], claimedLate: ReadonlySet<string> = new Set()): TaxHeads {
	const claim: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
	for (const row of rows) {
		if (row.action !== 'accept' || row.reverseCharge || !row.itcAvailable || !row.twoB) continue;
		if (row.entryId && claimedLate.has(row.entryId)) continue;
		for (const head of ['igst', 'cgst', 'sgst'] as const) {
			if (row.result === 'note') claim[head] += row.kind === 'credit' ? -row.twoB[head] : row.twoB[head];
			else if (row.books) claim[head] += Math.min(row.books[head], row.twoB[head]);
		}
	}
	return claim;
}

/**
 * Audit 2 C-15: the supplier invoices earlier months' 2B settled, so our bills for them are no longer looked for (keys as
 * our bills are matched by). A line recorded as kept pending on the portal (IMS) is not settled: the portal carries it
 * to a later 2B, where it is matched and claimed. Nor is a rejected line (recorded so, or rejected by default because 2B
 * marks its credit not available): the supplier amends it, and the amended record in a later 2B is matched to the same
 * bill and claimed. An amended record settles its bill by its own number and by the one it amends.
 */
export function settledInvoiceKeys(
	imports: readonly { lines: readonly Gstr2bLine[]; decisions: Readonly<Record<string, ImsAction>> }[],
	law: readonly TaxRuleEntry[],
): Set<string> {
	const keys = new Set<string>();
	for (const doc of imports)
		for (const line of doc.lines) {
			const decided = doc.decisions[line.key];
			if (line.kind !== 'invoice' || decided === 'pending' || decided === 'reject') continue;
			if (!decided && !line.itcAvailable) continue;
			keys.add(billMatchKey(line.supplierGstin, line.number, line.date, law));
			if (line.amends) keys.add(billMatchKey(line.supplierGstin, line.amends, line.date, law));
		}
	return keys;
}

/**
 * Audit 2 C-15: the bills whose credit was claimed (keys as our bills are matched by): an invoice line of a 2B, original
 * or amended, matched to the bill and accepted (recorded so, or by default), credit available and not reverse charge.
 */
export function claimedBillKeys(
	imports: readonly { lines: readonly Gstr2bLine[]; decisions: Readonly<Record<string, ImsAction>> }[],
	bills: readonly BooksBill[],
	law: readonly TaxRuleEntry[],
): Set<string> {
	const byId = new Map(bills.map((bill) => [bill.entryId, bill]));
	const keys = new Set<string>();
	for (const doc of imports)
		for (const row of reconcile2b(doc.lines, bills, doc.decisions, law)) {
			// A bill only in our books is held, never accepted; a note or a line only in 2B has no bill.
			if (row.action !== 'accept' || !row.itcAvailable || row.reverseCharge) continue;
			const bill = byId.get(row.entryId ?? '');
			if (bill) keys.add(billMatchKey(bill.supplierGstin, bill.billNumber, bill.billDate, law));
		}
	return keys;
}

/**
 * Audit 2 C-15: a supplier's credit note on a bill whose credit was never claimed (its 2B line rejected, kept pending or
 * never there) would cut a claim that was never made, so, unless something was recorded for it, it starts as rejected.
 * `billOf` ties a note's key to its bill's (by our debit note it settled, or a credit note recorded on an expense bill);
 * a note tied to no bill keeps its default.
 */
export function notesOnUnclaimedBills(
	rows: readonly Gstr2bRow[],
	decisions: Readonly<Record<string, ImsAction>>,
	billOf: ReadonlyMap<string, string>,
	claimed: ReadonlySet<string>,
): Gstr2bRow[] {
	return rows.map((row) => {
		const bill = billOf.get(row.key);
		return row.result === 'note' && row.kind === 'credit' && !decisions[row.key] && bill && !claimed.has(bill)
			? { ...row, action: 'reject' as const }
			: row;
	});
}

/** Each result's count, for the page's chips. */
export function countResults(rows: readonly Gstr2bRow[]): Record<Gstr2bResult | 'all', number> {
	const counts = { all: rows.length, matched: 0, different: 0, only_2b: 0, only_books: 0, note: 0 };
	for (const row of rows) counts[row.result] += 1;
	return counts;
}
