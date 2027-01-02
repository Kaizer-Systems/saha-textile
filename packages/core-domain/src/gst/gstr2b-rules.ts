import type { GstReturnCredit, TaxRuleEntry } from '@saha-textile/contracts';

import { normalizeBillNumber } from '../purchasing/purchase-rules';
import { entryInForce } from '../templates/rule-lookup';
import { anyHead, settleDocument, wholeTax, type Rule37Bill, type Rule37Reversal } from './credit-moves';
import { financialYear } from './gst-calendar';
import { leftOut, paperAmounts } from './portal-amounts';
import { billsForNote, noteCandidates, onlyBillOf, type NoteTie } from './supplier-note-ties';
import { monthPlus, readDayMonthYear } from '../days/days';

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
 * - A credit or debit note from a supplier changes credit by its own amount, or by the amount stated on the portal. One
 *   our books tie to no bill is asked about, unless it can only be on a bill whose entry was voided
 *   (`supplier-note-ties`); a credit note on a bill never takes back credit our books gave back already.
 * - An amended bill or note (2B's B2BA, CDNRA) takes the place of the one it amends: only the difference from what
 *   earlier returns already took counts, whichever way it goes.
 * - A bill under reverse charge finds its line like any other and claims nothing through it: we pay its tax and claim it
 *   through its self-invoice. The supplier marks such a line itself; one it did not mark claims nothing either.
 * - The part of a bill's tax that is never credit (s.17(5)) is on its line like the rest: 2B gives the whole tax, so the
 *   whole is what a line is compared with. Only the rest is claimed; the blocked part is listed beside it (`blocked`),
 *   for the return to put in 4(A)(5) and take out again in 4(B)(1) (Circular 170/02/2022, para 4.3).
 *
 * `match2b` works a month out from every 2B imported up to it, so a bill's credit counts once: in the month a line of it
 * was accepted. A line nobody recorded anything for, and that was not accepted by itself, is looked at again each month
 * until it is decided or its time to claim is over. A month whose GSTR-3B is approved did what that return says, bill by
 * bill (`CreditByReturn`), whatever the books hold by now: a bill entered after it, or cancelled since, changes the next
 * open month, never that one.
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
	 * Audit 2 C-15, C4-1.04: an amended invoice (2B's B2BA) or note (CDNRA) names the number it amends; null for every
	 * other line. An invoice is matched to our bill by its own number or by the one it amends; `amendsDate` is the
	 * amended document's own day, which says whose financial year its number is of.
	 */
	amends?: string | null;
	amendsDate?: string | null;
}

export interface Gstr2bFile {
	gstin: string;
	/** `YYYY-MM`. */
	month: string;
	generatedOn: string | null;
	lines: Gstr2bLine[];
	/** Sections read but not matched here (ISD, imports, e-commerce), with how many documents each held. */
	notRead: { section: string; count: number }[];
}

/** One of our posted purchase bills that claims credit, or one from a registered supplier under reverse charge. */
export interface BooksBill {
	entryId: string;
	entryNumber: string;
	supplierGstin: string;
	supplierName: string;
	billNumber: string;
	billDate: string;
	/**
	 * The first day its credit may be claimed (`creditFromDay`): a month before it only finds the bill, and its line waits.
	 * How long it may be claimed (s.16(4)) and paid (rule 37) are counted from `billDate`.
	 */
	creditFrom: string;
	taxable: number;
	igst: number;
	cgst: number;
	sgst: number;
	/** The part of its tax that is never credit (s.17(5)), beside the tax above; absent: none of it. */
	blocked?: TaxHeads;
	/** We pay the tax on it (NB-09): its credit comes from its self-invoice, never from a 2B line. */
	reverseCharge?: boolean;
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
	/** The line or our bill is under reverse charge: it claims nothing. */
	reverseCharge: boolean;
	itcAvailable: boolean;
	/** Our bill with its whole tax, the part that is never credit too. */
	books: (TaxHeads & { taxable: number }) | null;
	twoB: (TaxHeads & { taxable: number }) | null;
	entryId: string | null;
	entryNumber: string | null;
	action: ImsAction;
	/** The number of the document this line amends. */
	amends?: string | null;
	/** The earlier month whose 2B the line came in, when nothing was recorded for it there. */
	fromMonth?: string | null;
	/** What earlier returns (or an earlier line of the same 2B) already took for the bill or note this line amends. */
	before?: TaxHeads | null;
	/** What accepting the line does to the month's credit: more, or less with a minus. */
	effect?: TaxHeads | null;
	/**
	 * What accepting it does to the tax the return claims and takes back at once (s.17(5)): it is never in `effect`. Null
	 * when the bill or note has none.
	 */
	blocked?: TaxHeads | null;
	/**
	 * The most credit the line takes back, by head, when the portal lets us say how much (null when it doesn't), and
	 * what was stated (null: the whole of it).
	 */
	mostBack?: TaxHeads | null;
	giveBack?: TaxHeads | null;
	/** The first day the credit of its bill may be claimed, when that is in a later month: the line waits until then. */
	creditFrom?: string | null;
	/** A supplier's note our books tie to no bill: what is known of its bill, and the bills it can be on. */
	tie?: NoteTie | null;
}

const SECTIONS_NOT_READ = ['isd', 'isda', 'impg', 'impgsez', 'ecom', 'ecoma'] as const;
const TOLERANCE_PAISE = 100;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
/** `dd-mm-yyyy` → `yyyy-mm-dd`; anything else, or a day no calendar has, is unreadable. */
const isoDay = (value: unknown): string | null => readDayMonthYear(text(value));
/** `MMYYYY` → `YYYY-MM`. */
const isoMonth = (value: unknown): string | null => {
	const match = /^(0[1-9]|1[0-2])(\d{4})$/.exec(text(value));
	return match ? `${match[2]}-${match[1]}` : null;
};

/** A document's money, read by `money`: its own totals, or the sum of its items when the totals are left out. */
function amounts(doc: Record<string, unknown>, money: (value: unknown) => number): { taxable: number } & TaxHeads {
	const items = list(doc['items']);
	const sum = (field: string) => items.reduce((total, item) => total + money(item[field]), 0);
	const pick = (field: string) => (leftOut(doc[field]) ? sum(field) : money(doc[field]));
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
 * The document's line, or null when its number or day can't be read; one with an amount that says no number is refused
 * by its number (`PaperAmountError`). An amended invoice (`amends`, the number it
 * amends) has a key of its own, so it never shares one with an original line of the same file.
 */
function lineOf(
	supplier: Record<string, unknown>,
	doc: Record<string, unknown>,
	kind: Gstr2bKind,
	number: string,
	amends: { number: string; date: string | null } | null = null,
): Gstr2bLine | null {
	const date = isoDay(doc['dt']);
	const supplierGstin = text(supplier['ctin']).toUpperCase();
	if (!number || !date || !supplierGstin) return null;
	const supplierName = text(supplier['trdnm']);
	return {
		key: `${supplierGstin}|${amends === null ? kind : kind === 'invoice' ? 'amended' : 'amended_note'}|${normalizeBillNumber(number)}`,
		kind,
		supplierGstin,
		supplierName,
		number,
		date,
		supplierPeriod: isoMonth(supplier['supprd']),
		filedOn: isoDay(supplier['supfildt']),
		...amounts(doc, paperAmounts({ number, supplier: supplierName || supplierGstin })),
		reverseCharge: text(doc['rev']).toUpperCase() === 'Y',
		itcAvailable: text(doc['itcavl']).toUpperCase() !== 'N',
		reason: text(doc['rsn']) || null,
		amends: amends?.number ?? null,
		...(amends ? { amendsDate: amends.date } : {}),
	};
}

/**
 * The 2B file as the portal gives it (with or without its `data` wrapper) for one GSTIN and month. Refused with
 * `gstr2b_file_unreadable` when it isn't a 2B file, with `gstr2b_line_unreadable` when a document has no number or day,
 * and with `gst_paper_amount_unreadable`, naming the document, when one of its amounts says no number.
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
	const kindOf = (note: Record<string, unknown>): Gstr2bKind =>
		text(note['typ']).toUpperCase() === 'D' ? 'debit' : 'credit';
	for (const supplier of list(docs['cdnr']))
		for (const note of list(supplier['nt'])) add(lineOf(supplier, note, kindOf(note), text(note['ntnum'])));
	// Audit 2 C-15: an invoice the supplier amended (B2BA), with the number it amends (the original's when unchanged).
	for (const supplier of list(docs['b2ba']))
		for (const invoice of list(supplier['inv'])) {
			const number = text(invoice['inum']);
			const amends = { number: text(invoice['oinum']) || number, date: isoDay(invoice['oidt']) };
			add(lineOf(supplier, invoice, 'invoice', number, amends));
		}
	// Audit C4-1.04: a credit or debit note the supplier amended (CDNRA), in the same way.
	for (const supplier of list(docs['cdnra']))
		for (const note of list(supplier['nt'])) {
			const number = text(note['ntnum']);
			const amends = { number: text(note['ontnum']) || number, date: isoDay(note['ontdt']) };
			add(lineOf(supplier, note, kindOf(note), number, amends));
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

const AMOUNTS = ['taxable', 'igst', 'cgst', 'sgst'] as const;
const within = (
	a: TaxHeads & { taxable: number },
	b: TaxHeads & { taxable: number },
	fields: readonly (typeof AMOUNTS)[number][] = AMOUNTS,
) => fields.every((field) => Math.abs(a[field] - b[field]) <= TOLERANCE_PAISE);

/** The action a row starts with before anyone records what was done on the portal. */
export function defaultAction(result: Gstr2bResult, itcAvailable: boolean): ImsAction {
	if (result === 'only_books') return 'held';
	if (!itcAvailable) return 'reject';
	return result === 'matched' || result === 'note' ? 'accept' : 'pending';
}

const HEADS = ['igst', 'cgst', 'sgst'] as const;
const NONE: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
const each = (of: (head: keyof TaxHeads) => number): TaxHeads => ({
	igst: of('igst'),
	cgst: of('cgst'),
	sgst: of('sgst'),
});
const sumOf = (tax: TaxHeads): number => tax.igst + tax.cgst + tax.sgst;
/** What a document stands at once `by` is added to it. */
const after = (from: TaxHeads | null | undefined, by: TaxHeads): TaxHeads =>
	each((head) => (from?.[head] ?? 0) + by[head]);
/** Takes an amount (with its sign turned by `sign`) off what is kept for a bill, never below nil. */
const lessen = (kept: Map<string, TaxHeads>, id: string, by: TaxHeads, sign: 1 | -1): void => {
	const from = kept.get(id);
	if (from)
		kept.set(
			id,
			each((head) => Math.max(0, from[head] - Math.max(0, sign * by[head]))),
		);
};

/** What the months before (and earlier lines of the same 2B) already settled, as `reconcile2b` reads and adds to it. */
export interface Gstr2bSoFar {
	/** The return period the lines are matched for (`YYYY-MM`): which portal rules are in force. */
	month: string;
	/** Bill id → the credit taken on it so far. A line of a bill in here claims only what is still left of it. */
	claimed: Map<string, TaxHeads>;
	/** Supplier's note (`noteKey`) → what it did to the credit so far; nil for one not accepted. */
	notes: Map<string, TaxHeads>;
	/**
	 * What the month's approved return did, by bill id and by note (`noteKey`); null when it has none. A line it did not
	 * count waits for the next month. Each is used up by the first line that finds it.
	 */
	filed: {
		bills: Map<string, TaxHeads>;
		notes: Map<string, TaxHeads>;
		/** What it claimed and took back at once, by bill id or by note. */
		blocked: Map<string, TaxHeads>;
	} | null;
	/** Whether a bill of a day may still be claimed in this month's return (s.16(4)). */
	claimable: (billDate: string) => boolean;
	/** A supplier's note (`noteNumberKey`) → the bill our books tie it to. */
	noteBill: ReadonlyMap<string, string>;
	/** A supplier's note (`noteNumberKey`) → the part of its tax our books keep out of the credit (s.17(5)). */
	noteBlocked: ReadonlyMap<string, TaxHeads>;
	/** Bill id or note (`noteKey`) → the blocked tax put in and taken out of the returns so far. */
	blocked: Map<string, TaxHeads>;
	/** The GST return rules (RS-GST-RETURNS). */
	rules: readonly TaxRuleEntry[];
	/** The credit each line takes back as stated on the portal, by line key. */
	giveBacks: Readonly<Record<string, TaxHeads>>;
	/** Line key → the earlier month whose 2B it came in. */
	fromMonth: ReadonlyMap<string, string>;
	/** What is known of the bill a note is on, by its line and its note keys; null when our books tie it to one. */
	noteTie: ((line: Gstr2bLine, own: string, amended: string) => NoteTie | null) | null;
	/** Bill id → what notes tied to it that our books don't hold did to its credit. */
	loose: Map<string, TaxHeads>;
	/** Bill id → credit given back because our books hold less than was claimed, not yet accounted for by a note. */
	dropped: Map<string, TaxHeads>;
}

/** Whether a bill's credit has opened by a return period; always, for a 2B matched by itself. */
export const creditOpenIn = (bill: Pick<BooksBill, 'creditFrom'>, month: string): boolean =>
	!month || bill.creditFrom.slice(0, 7) <= month;

/** Nothing settled before, no portal rule and no limit: a 2B matched by itself. */
const FROM_NOTHING = (): Gstr2bSoFar => ({
	month: '',
	claimed: new Map(),
	notes: new Map(),
	filed: null,
	claimable: () => true,
	noteBill: new Map(),
	noteBlocked: new Map(),
	blocked: new Map(),
	rules: [],
	giveBacks: {},
	fromMonth: new Map(),
	noteTie: null,
	loose: new Map(),
	dropped: new Map(),
});

/** A supplier's note as it is found again: its GSTIN, its number and the GST financial year of its day. */
export const noteKey = (supplierGstin: string, number: string, day: string, law: readonly TaxRuleEntry[]): string =>
	`${supplierGstin.toUpperCase()}|note|${normalizeBillNumber(number)}|${financialYear(day.slice(0, 7), law)?.label ?? ''}`;

/**
 * A supplier's note as our books name it: its GSTIN and number alone, since our books keep the day the note was settled
 * or entered, not always its own.
 */
export const noteNumberKey = (supplierGstin: string, number: string): string =>
	`${supplierGstin.toUpperCase()}|${normalizeBillNumber(number)}`;

/** What a supplier's credit note on a bill never claimed starts as (`ims_unclaimed_note`; rejected with no rule). */
function unclaimedNoteAction(rules: readonly TaxRuleEntry[], day: string): 'accept' | 'reject' | 'pending' {
	const code = entryInForce(rules, 'ims_unclaimed_note', day)?.code;
	return code === 'accept' || code === 'pending' ? code : 'reject';
}

/**
 * 2B's lines against our bills. Each 2B invoice finds the bill with the same supplier GSTIN and normalized number (an
 * amended invoice its own number's, else the one it amends; audit 2 C-15), each bill once; bills left over are only in
 * our books. Recorded actions (`decisions`, by row key) replace the defaults; a bill only in our books stays held
 * whatever was recorded.
 *
 * A line of a bill claimed before (the bill was entered again with more tax, say) claims only what is left of it: the
 * lower of 2B and our bill, less what was taken.
 *
 * Audit C4-1.04: an amendment finds its bill or note also when an earlier return, or an earlier line of this 2B, already
 * took its credit. It then counts for the difference alone (`before`, `effect`): the lower of 2B and our bill, less what
 * was taken; all of it given back when 2B now marks the credit not available; never more once the bill's time to claim is
 * over. `soFar` is added to as lines are accepted, in the order they come.
 *
 * A line whose bill's credit opens in a later month (its goods came then, s.16(2)(b)) is kept pending, whatever was
 * recorded short of rejecting it, and waits for that month. A return that claimed the bill already did what it says.
 */
export function reconcile2b(
	lines: readonly Gstr2bLine[],
	bills: readonly BooksBill[],
	decisions: Readonly<Record<string, ImsAction>>,
	law: readonly TaxRuleEntry[],
	soFar: Gstr2bSoFar = FROM_NOTHING(),
): Gstr2bRow[] {
	const day = `${soFar.month}-01`;
	const mayStateBack = entryInForce(soFar.rules, 'ims_give_back', day) !== null;
	const byKey = new Map(
		bills.map((bill) => [billMatchKey(bill.supplierGstin, bill.billNumber, bill.billDate, law), bill]),
	);
	const used = new Set<string>();
	const takenOn = (id: string) => soFar.claimed.get(id) ?? null;
	/** The bill of a number: one no other line here found, still claimable or claimed before; an amendment's, always. */
	const billOf = (line: Gstr2bLine, number: string, on: string, amendment: boolean) => {
		const bill = byKey.get(billMatchKey(line.supplierGstin, number, on, law));
		if (!bill) return undefined;
		const before = takenOn(bill.entryId);
		if (amendment && (used.has(bill.entryId) || before)) return bill;
		return used.has(bill.entryId) || (!before && !soFar.claimable(bill.billDate)) ? undefined : bill;
	};
	const rows: Gstr2bRow[] = [];
	for (const line of lines) {
		const amends = line.amends ?? null;
		const amendsOn = line.amendsDate ?? line.date;
		const bill =
			line.kind !== 'invoice'
				? undefined
				: (billOf(line, line.number, line.date, amends !== null) ??
					(amends === null ? undefined : billOf(line, amends, amendsOn, true)));
		if (bill) used.add(bill.entryId);
		const twoB = { taxable: line.taxable, igst: line.igst, cgst: line.cgst, sgst: line.sgst };
		const books = bill ? { taxable: bill.taxable, ...wholeTax(bill) } : null;
		const reverseCharge = line.reverseCharge || !!bill?.reverseCharge;
		// Both under reverse charge: the tax is ours to pay and is not the supplier's to state, so the value settles it.
		const compared = line.reverseCharge && bill?.reverseCharge ? (['taxable'] as const) : AMOUNTS;
		const result: Gstr2bResult =
			line.kind !== 'invoice'
				? 'note'
				: !books
					? 'only_2b'
					: within(books, twoB, compared)
						? 'matched'
						: 'different';
		const counts = line.itcAvailable && !reverseCharge;
		const opensLater =
			!!bill &&
			counts &&
			!creditOpenIn(bill, soFar.month) &&
			!takenOn(bill.entryId) &&
			!soFar.filed?.bills.has(bill.entryId);
		const ownNote = noteKey(line.supplierGstin, line.number, line.date, law);
		const amendedNote = amends === null ? ownNote : noteKey(line.supplierGstin, amends, amendsOn, law);
		const tie = line.kind !== 'invoice' && counts ? (soFar.noteTie?.(line, ownNote, amendedNote) ?? null) : null;
		const looseOn = tie?.billId ?? null;
		const onBill =
			line.kind === 'invoice'
				? null
				: (soFar.noteBill.get(noteNumberKey(line.supplierGstin, line.number)) ?? looseOn);
		/** The credit still standing on the bill of a note our books don't hold. */
		const left =
			looseOn === null
				? null
				: each((head) =>
						Math.max(0, (takenOn(looseOn)?.[head] ?? 0) + (soFar.loose.get(looseOn)?.[head] ?? 0)),
					);
		// A bill accepted with nothing claimed is as good as one never claimed: there is no credit for a note to take.
		const noteOnUnclaimed =
			line.kind === 'credit' && amends === null && onBill !== null && !anyHead(left ?? takenOn(onBill) ?? NONE);

		// What was taken before for the document an amendment amends, and what the line comes to by itself.
		let before: TaxHeads | null = null;
		let own: TaxHeads | null = null;
		// The same two of the part that is never credit: on a bill, what the line holds beyond the claim.
		const document = bill?.entryId ?? ownNote;
		const blockedBefore = soFar.blocked.get(bill || amends === null ? document : amendedNote);
		let ownBlocked = NONE;
		if (line.kind !== 'invoice') {
			if (amends !== null) before = soFar.notes.get(amendedNote) ?? null;
			const part = counts ? soFar.noteBlocked.get(noteNumberKey(line.supplierGstin, line.number)) : undefined;
			const never = each((head) => Math.min(part?.[head] ?? 0, line[head]));
			const signed = (amount: number) => (line.kind === 'credit' ? 0 - amount : amount);
			ownBlocked = each((head) => signed(never[head]));
			own = counts ? each((head) => signed(line[head] - never[head])) : NONE;
		} else if (bill) {
			before = takenOn(bill.entryId);
			const claims = counts ? each((head) => Math.min(bill[head], line[head])) : NONE;
			own = claims;
			const never = bill.blocked ?? NONE;
			if (counts) ownBlocked = each((head) => Math.min(never[head], line[head] - claims[head]));
		}
		let blocked = each((head) => ownBlocked[head] - (blockedBefore?.[head] ?? 0));
		let effect = own && each((head) => own[head] - (before?.[head] ?? 0));
		// A bill claimed before whose line comes once more may claim what is left of it; only an amendment takes back.
		if (effect && before && bill && amends === null)
			effect = each((head) => Math.max(0, (effect as TaxHeads)[head]));
		if (effect && bill && before && !soFar.claimable(bill.billDate)) {
			const [claims, never] = [effect, blocked];
			effect = each((head) => Math.min(0, claims[head]));
			blocked = each((head) => Math.min(0, never[head]));
		}
		// A note our books don't hold takes back no more than stands on its bill, and, unless stated otherwise, not what
		// went back already when the bill was entered again with less tax.
		let lessDropped: TaxHeads | null = null;
		if (effect && left && looseOn !== null) {
			const whole = effect;
			const dropped = soFar.dropped.get(looseOn) ?? NONE;
			effect = each((head) => Math.max(whole[head], 0 - left[head]));
			if (anyHead(dropped))
				lessDropped = each((head) => Math.min(left[head], Math.max(0, 0 - whole[head] - dropped[head])));
		}

		let mostBack =
			mayStateBack && effect && sumOf(effect) < 0
				? each((head) => Math.max(0, -(effect as TaxHeads)[head]))
				: null;
		const recorded = decisions[line.key];
		const decided = recorded && recorded !== 'held' ? recorded : null;
		// Nobody knows the note's bill, and nothing was taken for the note it amends: a person says.
		const asks =
			!!tie &&
			tie.how === null &&
			!decided &&
			!soFar.filed &&
			!!own &&
			anyHead(own) &&
			!(before && anyHead(before));
		const byDefault =
			asks || opensLater
				? 'pending'
				: before && result !== 'only_2b'
					? 'accept'
					: noteOnUnclaimed
						? unclaimedNoteAction(soFar.rules, day)
						: // An amended note whose original is in no 2B here: only a person knows what was taken for it.
							line.kind !== 'invoice' && amends !== null
							? 'pending'
							: defaultAction(result, line.itcAvailable);
		let action = opensLater && decided === 'accept' ? 'pending' : (decided ?? byDefault);
		const stated = soFar.giveBacks[line.key] ?? (noteOnUnclaimed && !decided ? NONE : lessDropped);
		const giveBack = mostBack && action === 'accept' ? stated : null;
		if (effect && giveBack) effect = each((head) => 0 - giveBack[head]);
		// What the portal was told to take back is all it takes: none of it is tax that was never credit.
		if (soFar.giveBacks[line.key]) blocked = NONE;
		if (opensLater) {
			effect = NONE;
			blocked = NONE;
		}
		// The month's return is approved: it did what it says, and a line it did not count waits for the next month.
		if (soFar.filed && effect) {
			const did = bill ? soFar.filed.bills : soFar.filed.notes;
			const id = bill?.entryId ?? ownNote;
			const tax = did.get(id);
			if (tax) {
				action = 'accept';
				effect = tax;
				did.set(id, NONE);
			} else if (action === 'accept' && anyHead(effect)) {
				action = 'pending';
				effect = NONE;
				mostBack = null;
			}
			// What it says of the part that is never credit too: a return never goes back for that part alone.
			blocked = soFar.filed.blocked.get(id) ?? NONE;
			soFar.filed.blocked.set(id, NONE);
		}

		// Accepted: what the bill or note stands at from here on.
		if ((action === 'accept' || soFar.filed) && anyHead(blocked)) {
			const stands = after(blockedBefore, blocked);
			soFar.blocked.set(document, stands);
			if (!bill) soFar.blocked.set(amendedNote, stands);
		}
		if (line.kind !== 'invoice' && own && effect) {
			// A note not accepted did nothing; one amending a note no 2B here holds stays unknown until a person decides.
			const standing = action === 'accept' ? after(before, effect) : amends === null ? NONE : before;
			if (standing) soFar.notes.set(ownNote, standing).set(amendedNote, standing);
			if (looseOn !== null && action === 'accept') {
				soFar.loose.set(looseOn, after(soFar.loose.get(looseOn) ?? null, effect));
				lessen(soFar.dropped, looseOn, own, -1);
			}
		} else if (bill && effect && action === 'accept' && (line.itcAvailable || before)) {
			soFar.claimed.set(bill.entryId, after(before, effect));
			lessen(soFar.dropped, bill.entryId, effect, 1);
		}
		rows.push({
			key: line.key,
			result,
			kind: line.kind,
			supplierGstin: line.supplierGstin,
			supplierName: line.supplierName || bill?.supplierName || '',
			number: line.number,
			date: line.date,
			reverseCharge,
			itcAvailable: line.itcAvailable,
			books,
			twoB,
			entryId: bill?.entryId ?? null,
			entryNumber: bill?.entryNumber ?? null,
			action,
			amends,
			fromMonth: soFar.fromMonth.get(line.key) ?? null,
			before,
			effect,
			blocked: anyHead(blocked) ? blocked : null,
			mostBack,
			giveBack: action === 'accept' ? giveBack : null,
			creditFrom: opensLater ? bill.creditFrom : null,
			...(tie ? { tie: { ...tie, asks } } : {}),
		});
	}
	// A reverse-charge bill waits for no supplier: its credit is not held until one files. Nor is credit not open yet.
	for (const bill of bills.filter((one) => !one.reverseCharge && creditOpenIn(one, soFar.month)))
		if (!used.has(bill.entryId) && !soFar.claimed.has(bill.entryId) && soFar.claimable(bill.billDate))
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
				books: { taxable: bill.taxable, ...wholeTax(bill) },
				twoB: null,
				entryId: bill.entryId,
				entryNumber: bill.entryNumber,
				action: 'held',
			});
	return rows;
}

/** An imported 2B as the month's match reads it. */
export interface Gstr2bMonth {
	/** `YYYY-MM`. */
	month: string;
	lines: readonly Gstr2bLine[];
	decisions: Readonly<Record<string, ImsAction>>;
	giveBacks?: Readonly<Record<string, TaxHeads>>;
	/** Line key → the bill a person said a supplier's note is on; null for none of ours. */
	noteBills?: Readonly<Record<string, string | null>>;
}

/** What an approved GSTR-3B did to the credit of suppliers' documents, and the months it covers (a quarter's three). */
export interface CreditByReturn {
	months: readonly string[];
	credit: readonly GstReturnCredit[];
}

export interface Match2bInput {
	/** The month to work out; imports of later months are not read. */
	month: string;
	imports: readonly Gstr2bMonth[];
	/** Every posted bill with credit that may show in a 2B up to the month, claimed already or not. */
	bills: readonly BooksBill[];
	/**
	 * The approved returns' own lists, as far back as any bill in them can still change. The month itself is among them
	 * only to look at what its return counted, never to work that return out.
	 */
	returns?: readonly CreditByReturn[];
	/** Rule 37's view of each bill, by bill id; left out (a look at the 2B alone), no document is settled. */
	unpaid?: ReadonlyMap<string, Rule37Bill>;
	/** Whether a bill of a day may still be claimed in a month's return (s.16(4)); left out, always. */
	claimable?: (billDate: string, month: string) => boolean;
	noteBill?: ReadonlyMap<string, string>;
	/** A supplier's note (`noteNumberKey`) → the part of its tax our books keep out of the credit (s.17(5)). */
	noteBlocked?: ReadonlyMap<string, TaxHeads>;
	/** False works out a return approved before notes were tied to bills: every note counted as accepted. */
	tieNotes?: boolean;
	/** RS-GST with RS-YEARS. */
	law: readonly TaxRuleEntry[];
	/** RS-GST-RETURNS. */
	rules?: readonly TaxRuleEntry[];
}

export interface Match2b {
	rows: Gstr2bRow[];
	/** Bill id → the credit taken on it by the months before. */
	claimedBefore: Map<string, TaxHeads>;
	/** Bill id → the credit standing on it once the month's return is filed, and what rule 37 holds back of it. */
	standing: Map<string, TaxHeads>;
	held: Map<string, TaxHeads>;
	/** What the month's return does to the credit, document by document: its own list once it is approved. */
	credit: GstReturnCredit[];
	/** The part of each bill rule 37 takes back that an earlier return had claimed, for table 5.1's interest. */
	reversals: Rule37Reversal[];
	/** Supplier notes recorded as kept pending in an earlier month (line key → the first such month). */
	pendingSince: Map<string, string>;
}

const NOT_KNOWN: Pick<NoteTie, 'billId' | 'how'> = { billId: null, how: null };

type CreditDocument = Pick<GstReturnCredit, 'supplierGstin' | 'supplierName' | 'number' | 'date' | 'billId'>;

/**
 * A month's 2B against our bills, worked out from every 2B imported up to it, in order (audits C-15, C4-1.04).
 *
 * - A bill's credit counts once, in the month a line of it was accepted; a line recorded as kept pending comes again in
 *   a later 2B, and a rejected one when the supplier amends it, and is matched to the bill then.
 * - A line nobody recorded anything for and that was not accepted by itself (its amounts differ, or its bill was not
 *   entered yet) is taken by the portal as accepted and never comes again, so it is carried here from month to month,
 *   until it is decided, its bill is entered, the supplier amends it, or its time to claim is over. So is a line of a
 *   month whose return is approved, when that return did not count it: its bill was booked afterwards.
 * - A document claimed by an approved return stands at what was claimed. The month then settles each one with our books
 *   as they are (`settleDocument`): the credit of a bill unpaid too long, paid since, cancelled or changed.
 */
export function match2b(input: Match2bInput): Match2b {
	const claimable = input.claimable ?? (() => true);
	const billKey = (gstin: string, number: string, on: string) => billMatchKey(gstin, number, on, input.law);
	const billById = new Map(input.bills.map((bill) => [bill.entryId, bill]));
	const billByKey = new Map(
		input.bills.map((bill) => [billKey(bill.supplierGstin, bill.billNumber, bill.billDate), bill]),
	);
	/** Our bill of a returned document today: a bill entered again under the supplier's number takes the old one's place. */
	const idOf = (one: GstReturnCredit) => {
		const key = billKey(one.supplierGstin, one.number, one.date);
		return billByKey.get(key)?.entryId ?? one.billId ?? key;
	};
	const claimed = new Map<string, TaxHeads>();
	const held = new Map<string, TaxHeads>();
	const documents = new Map<string, CreditDocument>();
	const notes = new Map<string, TaxHeads>();
	const blocked = new Map<string, TaxHeads>();
	const loose = new Map<string, TaxHeads>();
	const dropped = new Map<string, TaxHeads>();
	const pendingSince = new Map<string, string>();
	const waiting = new Map<string, { line: Gstr2bLine; month: string }>();
	/** Bill id → the line its credit was accepted on. */
	const accepted = new Map<string, { line: Gstr2bLine; month: string }>();
	const move = (to: Map<string, TaxHeads>, id: string, tax: TaxHeads, sign: 1 | -1 = 1) =>
		to.set(id, after(to.get(id), sign === 1 ? tax : each((head) => 0 - tax[head])));
	const documentOf = (bill: BooksBill): CreditDocument => ({
		supplierGstin: bill.supplierGstin,
		supplierName: bill.supplierName,
		number: bill.billNumber,
		date: bill.billDate,
		billId: bill.entryId,
	});

	/** The bill a claimed one is today, by the id it was claimed under. */
	const idToday = new Map(
		(input.returns ?? []).flatMap(({ credit }) =>
			credit.filter((row) => row.why === 'claimed' && row.billId).map((row) => [row.billId as string, idOf(row)]),
		),
	);
	const today = (id: string) => (billById.has(id) ? id : (idToday.get(id) ?? id));
	/** Each approved return, by the months it covers, with what is left of it to find a line for. */
	const returns = (input.returns ?? []).map((one) => {
		const bills = new Map<string, TaxHeads>();
		const itsNotes = new Map<string, TaxHeads>();
		const itsBlocked = new Map<string, TaxHeads>();
		const noteOf = (row: GstReturnCredit) => noteKey(row.supplierGstin, row.number, row.date, input.law);
		for (const row of one.credit)
			if (row.why === 'claimed') move(bills, idOf(row), row.tax);
			else if (row.why === 'note') move(itsNotes, noteOf(row), row.tax);
			else if (row.why === 'blocked') move(itsBlocked, idOf(row), row.tax);
			else if (row.why === 'note_blocked') move(itsBlocked, noteOf(row), row.tax);
		return {
			...one,
			last: [...one.months].sort().at(-1) as string,
			keys: new Set(
				one.credit
					.filter((row) => row.why === 'claimed')
					.map((row) => billKey(row.supplierGstin, row.number, row.date)),
			),
			filed: { bills, notes: itsNotes, blocked: itsBlocked },
			/** Supplier's note → the bill the return set it against. */
			noteBills: new Map(
				one.credit
					.filter((row) => row.why === 'note' && row.billId)
					.map((row) => [
						noteKey(row.supplierGstin, row.number, row.date, input.law),
						today(row.billId as string),
					]),
			),
		};
	});
	const returnOf = new Map(returns.flatMap((one) => one.months.map((month) => [month, one] as const)));

	const statedTax = new Map<string, TaxHeads>();
	for (const doc of input.imports)
		for (const line of doc.lines)
			if (line.kind === 'invoice')
				for (const number of [line.number, ...(line.amends ? [line.amends] : [])])
					statedTax.set(billKey(line.supplierGstin, number, line.date), line);
	const candidates = noteCandidates({
		bills: input.bills,
		claimed: (input.returns ?? []).flatMap(({ credit }) => credit.filter((row) => row.why === 'claimed')),
		idOf,
		stated: ({ supplierGstin, number, date }) => statedTax.get(billKey(supplierGstin, number, date)) ?? null,
	});
	/** Note → the bill it was found to be on, so that it stays there from month to month and for its amendments. */
	const tied = new Map<string, Pick<NoteTie, 'billId' | 'how'>>();
	const noteTie =
		(doc: Gstr2bMonth) =>
		(line: Gstr2bLine, own: string, amended: string): NoteTie | null => {
			const numbers = [line.number, ...(line.amends ? [line.amends] : [])];
			if (numbers.some((number) => input.noteBill?.has(noteNumberKey(line.supplierGstin, number)))) return null;
			const among = billsForNote(line, candidates);
			const said = doc.noteBills?.[line.key];
			const filed = returnOf.get(doc.month)?.noteBills.get(own);
			const only =
				line.kind === 'credit'
					? onlyBillOf(line, among, new Set([...tied.values()].map((t) => t.billId ?? '')))
					: null;
			const known: Pick<NoteTie, 'billId' | 'how'> =
				said !== undefined
					? { billId: said === null ? null : today(said), how: 'said' }
					: filed
						? { billId: filed, how: 'only' }
						: (tied.get(own) ??
							tied.get(amended) ??
							(only ? { billId: only.billId, how: 'only' } : NOT_KNOWN));
			if (known.how) tied.set(own, known);
			return {
				...known,
				asks: false,
				choices: among.map(({ billId, number, date, gone }) => ({ billId, number, date, gone })),
			};
		};

	const matched = (doc: Gstr2bMonth): Gstr2bRow[] => {
		const itsReturn = returnOf.get(doc.month);
		const here = new Set(doc.lines.map((line) => line.key));
		const amended = new Set(
			doc.lines.flatMap((line) =>
				line.amends ? [`${line.supplierGstin}|${line.kind}|${normalizeBillNumber(line.amends)}`] : [],
			),
		);
		// A bill that now holds more tax than was claimed on it (entered again with the right amounts, say): the line it was
		// claimed on comes back for the rest, in a month not yet returned.
		if (!itsReturn)
			for (const [id, one] of accepted) {
				const bill = billById.get(id);
				if (!bill || bill.reverseCharge || here.has(one.line.key)) continue;
				const has = claimed.get(id) as TaxHeads;
				if (!HEADS.some((head) => Math.min(bill[head], one.line[head]) > has[head])) continue;
				waiting.set(one.line.key, one);
			}
		// What a later 2B amends, or what can no longer be claimed, waits no longer.
		for (const [key, { line }] of [...waiting])
			if (
				amended.has(`${line.supplierGstin}|${line.kind}|${normalizeBillNumber(line.number)}`) ||
				!claimable(line.date, doc.month)
			)
				waiting.delete(key);
		const carried = [...waiting.values()].filter(({ line }) => !here.has(line.key));
		const lines = [...doc.lines, ...carried.map(({ line }) => line)];
		if (!lines.length && doc.month !== input.month) return [];
		const rows = reconcile2b(lines, input.bills, doc.decisions, input.law, {
			month: doc.month,
			claimed,
			notes,
			filed: itsReturn?.filed ?? null,
			claimable: (day) => claimable(day, doc.month),
			noteBill: input.noteBill ?? new Map(),
			noteBlocked: input.noteBlocked ?? new Map(),
			blocked,
			rules: input.rules ?? [],
			giveBacks: doc.giveBacks ?? {},
			fromMonth: new Map(carried.map(({ line, month }) => [line.key, month])),
			noteTie: input.tieNotes === false ? null : noteTie(doc),
			loose,
			dropped,
		});
		const byKey = new Map(rows.map((row) => [row.key, row]));
		const read = [
			...carried.map((one) => ({ ...one, carriedHere: true })),
			...doc.lines.map((line) => ({ line, month: doc.month, carriedHere: false })),
		];
		for (const { line, month, carriedHere } of read) {
			const row = byKey.get(line.key) as Gstr2bRow;
			const counts = row.itcAvailable && !row.reverseCharge;
			const bill = row.entryId ? billById.get(row.entryId) : undefined;
			if (bill && row.action === 'accept') {
				if (counts) accepted.set(bill.entryId, { line, month });
				else accepted.delete(bill.entryId);
				documents.set(bill.entryId, documentOf(bill));
			}
			// The return counted it, and its bill is cancelled since: its credit goes back, and the line asks for nothing.
			const settled =
				!bill &&
				!!itsReturn &&
				[line.number, ...(line.amends ? [line.amends] : [])].some((number) =>
					itsReturn.keys.has(billKey(line.supplierGstin, number, line.date)),
				);
			// A line of this 2B recorded as pending comes again from the portal; one carried here does not.
			if (
				row.action === 'pending' &&
				counts &&
				!settled &&
				(carriedHere || doc.decisions[line.key] !== 'pending')
			)
				waiting.set(line.key, { line, month });
			else waiting.delete(line.key);
			if (line.kind !== 'invoice' && doc.decisions[line.key] === 'pending' && !pendingSince.has(line.key))
				pendingSince.set(line.key, doc.month);
		}
		return rows;
	};

	/** What an approved return did beyond the lines found for it, once its last month is reached. */
	const apply = (one: (typeof returns)[number]) => {
		for (const [id, tax] of one.filed.bills) {
			move(claimed, id, tax);
			lessen(dropped, id, tax, 1);
		}
		for (const [key, tax] of one.filed.notes) {
			move(notes, key, tax);
			const on = one.noteBills.get(key);
			if (on && anyHead(tax)) move(loose, on, tax);
		}
		for (const [id, tax] of one.filed.blocked) move(blocked, id, tax);
		for (const row of one.credit) {
			if (row.why === 'note' || row.why === 'note_blocked' || row.why === 'blocked') continue;
			const id = idOf(row);
			const { supplierGstin, supplierName, number, date, billId } = row;
			if (!documents.has(id))
				documents.set(id, {
					supplierGstin,
					supplierName,
					number,
					date,
					billId: billById.get(id)?.entryId ?? billId,
				});
			if (row.why === 'changed') {
				move(claimed, id, row.tax);
				move(dropped, id, row.tax, -1);
			}
			// Credit given back is a minus in the return's list, and credit held back here.
			else if (row.why !== 'claimed') move(held, id, row.tax, -1);
		}
		// Credit claimed again that no return here took back (it was before the books moved here) leaves nothing held.
		for (const [id, tax] of held)
			held.set(
				id,
				each((head) => Math.max(0, tax[head])),
			);
	};

	/** A month not yet returned, settled with the books as they are; its moves, and the bills' parts for the interest. */
	const settle = (month: string, claimedHere: ReadonlyMap<string, TaxHeads>) => {
		const credit: GstReturnCredit[] = [];
		const reversals: Rule37Reversal[] = [];
		const unpaid = input.unpaid;
		if (!unpaid) return { credit, reversals };
		// Credit can be held on a bill no return claimed (rule 37 once looked at every unpaid bill): it comes back.
		for (const id of new Set([...claimed.keys(), ...held.keys()])) {
			const has = claimed.get(id) ?? NONE;
			const holds = held.get(id) ?? NONE;
			const bill = billById.get(id);
			// Less what a note our books don't hold took back of it: that part has gone back already. Credit a debit note
			// added goes back with the bill, and is never measured by a bill still posted, which does not hold it.
			const noted = loose.get(id) ?? NONE;
			const stands = each((head) => Math.max(0, has[head] + (bill ? Math.min(0, noted[head]) : noted[head])));
			if (!anyHead(stands) && !anyHead(holds)) continue;
			const document = documents.get(id) as CreditDocument;
			const rule = unpaid.get(id) ?? null;
			const { changed, taken, back } = settleDocument({
				claimed: stands,
				held: holds,
				books: bill ?? null,
				unpaid: rule,
				month,
			});
			const add = (why: GstReturnCredit['why'], tax: TaxHeads, sign: 1 | -1) => {
				if (anyHead(tax))
					credit.push({ why, ...document, tax: each((head) => (sign === 1 ? tax[head] : 0 - tax[head])) });
			};
			add('changed', changed, -1);
			add('unpaid', taken, -1);
			add('paid', back, 1);
			// Credit this same return claims bears no interest: it was never used before it is taken back.
			const before = each((head) => Math.max(0, taken[head] - (claimedHere.get(id)?.[head] ?? 0)));
			if (rule && anyHead(before)) reversals.push({ entryId: id, dueOn: rule.dueOn, tax: before });
			claimed.set(
				id,
				each((head) => has[head] - changed[head]),
			);
			if (anyHead(changed)) move(dropped, id, changed);
			held.set(
				id,
				each((head) => holds[head] + taken[head] - back[head]),
			);
		}
		return { credit, reversals };
	};

	/** What the month's lines did, one entry a document: bills under our own number, notes under the supplier's. */
	const claimsOf = (rows: readonly Gstr2bRow[]) => {
		const found = new Map<string, GstReturnCredit>();
		const byBill = new Map<string, TaxHeads>();
		for (const row of rows) {
			if (row.action !== 'accept' || !row.effect) continue;
			const bill = row.entryId ? billById.get(row.entryId) : undefined;
			const invoice = row.kind === 'invoice';
			const document = bill
				? documentOf(bill)
				: {
						supplierGstin: row.supplierGstin,
						supplierName: row.supplierName,
						number: row.number,
						date: row.date,
						billId: row.tie?.billId ?? null,
					};
			const key = bill?.entryId ?? row.key;
			/** Adds to what the month did to the document for one reason. */
			const add = (why: GstReturnCredit['why'], by: TaxHeads) => {
				const tax = after(found.get(`${why}|${key}`)?.tax, by);
				found.set(`${why}|${key}`, { why, ...document, tax });
				return tax;
			};
			if (anyHead(row.effect)) {
				const claimedHere = add(invoice ? 'claimed' : 'note', row.effect);
				if (bill) byBill.set(bill.entryId, claimedHere);
			}
			if (row.blocked) add(invoice ? 'blocked' : 'note_blocked', row.blocked);
		}
		return { credit: [...found.values()].filter((one) => anyHead(one.tax)), byBill };
	};

	const docs = new Map(input.imports.map((one) => [one.month, one]));
	const empty = (month: string): Gstr2bMonth => ({ month, lines: [], decisions: {} });
	const first = [...docs.keys(), ...returnOf.keys(), input.month].sort()[0] as string;
	for (let month = first; month < input.month; month = monthPlus(month, 1)) {
		const rows = matched(docs.get(month) ?? empty(month));
		const itsReturn = returnOf.get(month);
		if (!itsReturn) settle(month, claimsOf(rows).byBill);
		else if (itsReturn.last === month) apply(itsReturn);
	}
	const claimedBefore = new Map(claimed);
	const pendingBefore = new Map(pendingSince);
	const rows = matched(docs.get(input.month) ?? empty(input.month));
	const claims = claimsOf(rows);
	const settled = returnOf.has(input.month) ? { credit: [], reversals: [] } : settle(input.month, claims.byBill);
	return {
		rows,
		claimedBefore,
		standing: claimed,
		held,
		credit: [...claims.credit, ...settled.credit],
		reversals: settled.reversals,
		pendingSince: pendingBefore,
	};
}

/**
 * Whether a supplier's note recorded as kept pending since a month can still be kept so in another
 * (`ims_pending_periods`, counted in the GSTIN's own return periods: `periodsApart`); always, with no rule in force.
 */
export function mayStayPending(
	since: string | null,
	month: string,
	rules: readonly TaxRuleEntry[],
	periodsApart: (from: string, to: string) => number,
): boolean {
	const limit = entryInForce(rules, 'ims_pending_periods', `${month}-01`)?.count;
	return since === null || !limit || periodsApart(since, month) < limit.value;
}

/**
 * Audit C-16 (NB-17), GSTR-3B 4(D)(2): the credit the month's own 2B marks as not available (the supplier filed after
 * the time limit, or the place of supply is another State), by head, a credit note taking its part off; never below nil.
 * Reverse charge is not in it: its credit comes from the self-invoice.
 */
export function restrictedIn2b(rows: readonly Gstr2bRow[]): TaxHeads {
	const out = { ...NONE };
	for (const row of rows) {
		if (row.itcAvailable || row.reverseCharge || row.fromMonth || !row.twoB) continue;
		for (const head of HEADS) out[head] += row.kind === 'credit' ? -row.twoB[head] : row.twoB[head];
	}
	return each((head) => Math.max(0, out[head]));
}

/**
 * The credit GSTR-3B table 4A(5) may claim from 2B: accepted rows only, never on reverse charge (claimed through the
 * self-invoice) or a line 2B marks not available. A matched or different bill claims the lower of 2B and our bill per
 * tax; a supplier's credit note takes its credit back, a debit note adds to it. A bill only in 2B claims nothing until it
 * is entered. A row matched by `reconcile2b` carries its own `effect`, an amendment's difference and a stated give-back
 * worked in; that is what counts.
 */
export function claimFrom2b(rows: readonly Gstr2bRow[]): TaxHeads {
	const claim: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
	for (const row of rows) {
		if (row.action !== 'accept') continue;
		if (row.effect !== undefined) {
			for (const head of HEADS) claim[head] += row.effect?.[head] ?? 0;
			continue;
		}
		if (row.reverseCharge || !row.itcAvailable || !row.twoB) continue;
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
