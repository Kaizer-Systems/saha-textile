import type {
	CreditNote,
	DebitNote,
	ShipmentExport,
	TaxInvoice,
	TaxInvoiceLine,
	TaxRuleEntry,
} from '@saha-textile/contracts';

import { gstinProblem, OUTSIDE_INDIA_STATE } from '../company/gst-identity';
import { dayMonthYear } from '../days/days';
import { DELIVERY_SAC } from '../invoicing/invoice-edoc';
import { documentQuantity } from '../invoicing/tax-invoice-rules';
import { entryInForce } from '../templates/rule-lookup';
import type { AssetSupplies } from './asset-supplies';
import { gstLimitINR } from './gst-law';

/**
 * GSTR-1 from the books (accounts brief G4, addendum). Pure: a GSTIN's tax invoices, credit and debit notes of a
 * month become the return's tables, the checks it must pass, and the file the GST portal takes. Amounts are worked in
 * paise and given back in rupees, as the portal wants them.
 *
 * - 4A B2B: invoices to a buyer with a GSTIN, item by rate.
 * - 5 B2CL: to an unregistered buyer in another State, invoice value over the limit in force on the invoice's date
 *   (RS-GST `b2cl_invoice_limit`: rule 59(4), changed from 1 August 2024).
 * - 6A exports (place of supply 96): with payment of IGST (WPAY) when the invoice carries IGST, as ours do without a
 *   LUT; under a LUT or bond without it (WOPAY).
 * - 7 B2CS: every other sale to an unregistered buyer, summed by kind of supply, place of supply and rate; credit
 *   and debit notes on such sales net into it.
 * - 9B: notes to a registered buyer (CDNR), and to an unregistered one only when the invoice was B2CL or an export
 *   (CDNUR). A credit note cancelled outright never happened and stays out of every table but 13, where it counts as
 *   cancelled; one undone by a debit note stays, with the debit note adding the money back.
 * - 12 HSN summary, separately for supplies to registered and to unregistered buyers, by HSN, unit and rate. A price
 *   adjustment moves money, not goods, so its quantity is 0.
 * - A fixed asset sold with GST is a supply like any other (`assets`, core `assetSupplies`): its invoice goes to 4A, 5 or
 *   7, its credit note to 9B or into 7, and both to 12. GST payable on it beyond its invoice's tax joins table 7 as tax
 *   with no value.
 * - 13 Documents issued: read from the register of issued numbers (`documentsIssued`): each series' first and last
 *   number, how many, how many cancelled. Which paper is listed in which row is rule data (RS-GSTR1-DOCS).
 */

export type Gstr1Table = '4A' | '5' | '6A' | '7' | '9B' | '12' | '13';
export type SaleClass = 'b2b' | 'b2cl' | 'exp' | 'b2cs';

const paise = (rupees: number): number => Math.round(rupees * 100);
const rupees = (p: number): number => Math.round(p) / 100;

/** One rate's money on a document, in paise. */
export interface RateItem {
	rate: number;
	taxable: number;
	igst: number;
	cgst: number;
	sgst: number;
}

type Document = Pick<
	TaxInvoice,
	'lines' | 'taxableINR' | 'igstINR' | 'cgstINR' | 'sgstINR' | 'buyer' | 'placeOfSupply' | 'interState' | 'totalINR'
>;

/** A sale as the return reads it: a tax invoice, a branch invoice, or the invoice a fixed asset was sold on. */
export type Gstr1Sale = Document & Pick<TaxInvoice, 'id' | 'number' | 'date' | 'status'>;

/** GST payable on an asset's sale beyond its invoice's tax (paise): tax with no value, at the asset's rate and HSN. */
export interface Gstr1AssetTax {
	rate: number;
	hsn: string;
	interState: boolean;
	pos: string;
	igst: number;
	cgst: number;
	sgst: number;
}

/** How an export is reported: with IGST paid (WPAY) or under a LUT or bond without it (WOPAY). */
export function exportType(doc: Pick<TaxInvoice, 'igstINR'>): 'WPAY' | 'WOPAY' {
	return paise(doc.igstINR) > 0 ? 'WPAY' : 'WOPAY';
}

/**
 * Which table a sale belongs to. `b2clAboveINR` is B2CL's floor in force on the invoice's date: an invoice to an
 * unregistered buyer in another State above it is reported invoice by invoice; null (no rule in force) reports none so.
 */
export function saleClass(
	invoice: Pick<TaxInvoice, 'buyer' | 'placeOfSupply' | 'interState' | 'totalINR'>,
	b2clAboveINR: number | null,
): SaleClass {
	if (invoice.buyer.gstin) return 'b2b';
	if (invoice.placeOfSupply === OUTSIDE_INDIA_STATE) return 'exp';
	return invoice.interState && b2clAboveINR !== null && paise(invoice.totalINR) > paise(b2clAboveINR)
		? 'b2cl'
		: 'b2cs';
}

/**
 * A document's money by rate. Its lines are grouped by rate; what the totals hold beyond the lines (the delivery
 * charge, taxed at the document's highest rate) joins that rate, so the items always add up to the totals.
 */
export function rateItems(doc: Pick<Document, 'lines' | 'taxableINR' | 'igstINR' | 'cgstINR' | 'sgstINR'>): RateItem[] {
	const byRate = new Map<number, RateItem>();
	const add = (rate: number, taxable: number, igst: number, cgst: number, sgst: number) => {
		const item = byRate.get(rate) ?? { rate, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
		item.taxable += taxable;
		item.igst += igst;
		item.cgst += cgst;
		item.sgst += sgst;
		byRate.set(rate, item);
	};
	for (const line of doc.lines)
		add(line.ratePercent, paise(line.taxableINR), paise(line.igstINR), paise(line.cgstINR), paise(line.sgstINR));
	const sum = (pick: (item: RateItem) => number) => [...byRate.values()].reduce((s, item) => s + pick(item), 0);
	const rest = {
		taxable: paise(doc.taxableINR) - sum((i) => i.taxable),
		igst: paise(doc.igstINR) - sum((i) => i.igst),
		cgst: paise(doc.cgstINR) - sum((i) => i.cgst),
		sgst: paise(doc.sgstINR) - sum((i) => i.sgst),
	};
	if (rest.taxable || rest.igst || rest.cgst || rest.sgst)
		add(Math.max(0, ...doc.lines.map((l) => l.ratePercent)), rest.taxable, rest.igst, rest.cgst, rest.sgst);
	return [...byRate.values()].sort((a, b) => a.rate - b.rate);
}

export interface HsnRow {
	hsn: string;
	uqc: 'PCS' | 'MTR' | 'NA';
	rate: number;
	qty: number;
	taxable: number;
	igst: number;
	cgst: number;
	sgst: number;
}

/**
 * A document's lines in the HSN summary, with its delivery charge as the courier service. `goods` is false for a
 * price adjustment, which moves no goods.
 */
function hsnLines(doc: Document, sign: 1 | -1, goods = true): HsnRow[] {
	// A note's delivery line (an extra charge, a delivery share) joins the invoices' delivery row: no unit, no quantity.
	const delivery = (line: TaxInvoiceLine) => 'delivery' in line && line.delivery === true;
	const rows: HsnRow[] = doc.lines.map((line: TaxInvoiceLine) => ({
		hsn: line.hsn,
		uqc: delivery(line) ? 'NA' : line.unit,
		rate: line.ratePercent,
		qty: goods && !delivery(line) ? sign * documentQuantity(line) : 0,
		taxable: sign * paise(line.taxableINR),
		igst: sign * paise(line.igstINR),
		cgst: sign * paise(line.cgstINR),
		sgst: sign * paise(line.sgstINR),
	}));
	const items = rateItems(doc);
	const rest = {
		taxable: items.reduce((s, i) => s + i.taxable, 0) - rows.reduce((s, r) => s + sign * r.taxable, 0),
		igst: items.reduce((s, i) => s + i.igst, 0) - rows.reduce((s, r) => s + sign * r.igst, 0),
		cgst: items.reduce((s, i) => s + i.cgst, 0) - rows.reduce((s, r) => s + sign * r.cgst, 0),
		sgst: items.reduce((s, i) => s + i.sgst, 0) - rows.reduce((s, r) => s + sign * r.sgst, 0),
	};
	if (rest.taxable || rest.igst || rest.cgst || rest.sgst)
		rows.push({
			hsn: DELIVERY_SAC,
			uqc: 'NA',
			rate: Math.max(0, ...doc.lines.map((l) => l.ratePercent)),
			qty: 0,
			taxable: sign * rest.taxable,
			igst: sign * rest.igst,
			cgst: sign * rest.cgst,
			sgst: sign * rest.sgst,
		});
	return rows;
}

function addHsn(into: Map<string, HsnRow>, rows: readonly HsnRow[]) {
	for (const row of rows) {
		const key = `${row.hsn}|${row.uqc}|${row.rate}`;
		const at = into.get(key) ?? { ...row, qty: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
		at.qty = Math.round((at.qty + row.qty) * 1000) / 1000;
		at.taxable += row.taxable;
		at.igst += row.igst;
		at.cgst += row.cgst;
		at.sgst += row.sgst;
		into.set(key, at);
	}
}

/**
 * One number of the register of issued numbers as table 13 reads it: the paper's series (its document type), the year
 * and count of its number, the number as printed, the paper's own date, and whether the paper was cancelled since.
 */
export interface IssuedPaper {
	series: string;
	year: string;
	count: number;
	number: string;
	day: string;
	cancelled: boolean;
	/** A number a person typed, in no series counted here: a line of its own (`year` and `count` say nothing). */
	typed?: boolean;
	/** The paper invoice book its leaf is from: each book is a series of its own (rule 46(b)), so a line of its own. */
	book?: string;
}

/** One line of table 13: a series of one nature of document in the period. */
export interface DocumentsIssuedRow {
	/** The "nature of document" row of table 13 (1 invoices for outward supply … 12 other delivery challans). */
	kind: number;
	from: string;
	to: string;
	total: number;
	cancelled: number;
	net: number;
}

/**
 * GSTR-1 table 13 from the register of issued numbers (numbering review, 23 Dec 2026, N5). `papers` are the lines of
 * one GST registration dated in the period: a number that was refused or never issued has no line, so it is not
 * counted, and a paper cancelled since still has its line and counts as cancelled. `rows` are RS-GSTR1-DOCS' entries
 * (`gstr1_documents_issued`): the row a paper's series is listed in on the paper's own date; a paper with no entry in
 * force is not listed. One line per row, series, paper invoice book and year: a late paper of last year is a series of
 * its own, and a series that carried on from another system starts at the first number issued here. A typed number is a
 * line by itself: no range can be claimed for a series nobody counts here.
 */
export function documentsIssued(papers: readonly IssuedPaper[], rows: readonly TaxRuleEntry[]): DocumentsIssuedRow[] {
	const groups = new Map<
		string,
		{ kind: number; series: string; book: string; year: string; typed: string; papers: IssuedPaper[] }
	>();
	for (const paper of papers) {
		const kind = entryInForce(rows, 'gstr1_documents_issued', paper.day, undefined, paper.series)?.tableRow;
		if (!kind) continue;
		const typed = paper.typed ? paper.number : '';
		const book = paper.book ?? '';
		const key = `${kind}|${paper.series}|${book}|${paper.year}|${typed}`;
		const group = groups.get(key) ?? { kind, series: paper.series, book, year: paper.year, typed, papers: [] };
		group.papers.push(paper);
		groups.set(key, group);
	}
	return [...groups.values()]
		.sort(
			(a, b) =>
				a.kind - b.kind ||
				Number(!!a.typed) - Number(!!b.typed) ||
				a.series.localeCompare(b.series) ||
				a.book.localeCompare(b.book) ||
				a.year.localeCompare(b.year) ||
				a.typed.localeCompare(b.typed),
		)
		.map((group) => {
			const sorted = [...group.papers].sort((a, b) => a.count - b.count);
			const cancelled = sorted.filter((paper) => paper.cancelled).length;
			return {
				kind: group.kind,
				// A group is made by its first paper, so it always has one.
				from: (sorted[0] as IssuedPaper).number,
				to: (sorted.at(-1) as IssuedPaper).number,
				total: sorted.length,
				cancelled,
				net: sorted.length - cancelled,
			};
		});
}

export interface Gstr1Input {
	gstin: string;
	/** `YYYY-MM`. */
	month: string;
	/** The GSTIN's tax invoices dated in the month, cancelled ones too (they still take part in no table but 13). */
	invoices: readonly TaxInvoice[];
	/** Credit notes with a number dated in the month, cancelled ones too. */
	creditNotes: readonly CreditNote[];
	debitNotes: readonly DebitNote[];
	/** The invoices the credit and debit notes are against, whichever month they were issued in. */
	originals: ReadonlyMap<string, Gstr1Sale>;
	/** HSN digits the registration must show (4 up to ₹5 crore turnover, 6 above). */
	hsnDigits: 4 | 6;
	/**
	 * QRMP: invoice and note numbers a filed IFF already reported, left out of 4A and 9B (CDNR) of the quarter's
	 * GSTR-1; the HSN summary and table 13 still count them, since IFF has neither.
	 */
	reportedInIff?: ReadonlySet<string>;
	/**
	 * Decision 7: an export invoice's shipping bill and port, from the parcel it went with, by invoice id. 6A reports
	 * them invoice by invoice; an export without one is reported without them.
	 */
	shippingBills?: ReadonlyMap<string, ShipmentExport>;
	/** The RS-GST rule set's entries: B2CL's floor is read from them by each invoice's own date (owner lock). */
	law: readonly TaxRuleEntry[];
	/**
	 * Table 13: the registration's lines of the register of issued numbers dated in the period, every GST paper
	 * (invoices, notes, vouchers, self-invoices, delivery challans), each with whether its paper was cancelled.
	 */
	issued: readonly IssuedPaper[];
	/** Table 13: RS-GSTR1-DOCS' entries, which say the row each paper is listed in. */
	documentRows: readonly TaxRuleEntry[];
	/** The registration's fixed assets sold with GST, and the credit notes on them, booked in the period. */
	assets?: AssetSupplies;
}

export interface Gstr1Problem {
	table: Gstr1Table;
	/**
	 * `b2cl_limit_missing`: an inter-State sale to an unregistered buyer on a day no B2CL floor is in force for.
	 * An asset's sale (`document`: its number and tag): no number, one GSTR-1 can't take, one another paper of the year
	 * already has; IGST payable beyond the invoice on a sale inside the State.
	 */
	problem:
		| 'gstin_invalid'
		| 'hsn_digits'
		| 'note_invoice_missing'
		| 'b2cl_limit_missing'
		| 'asset_number_missing'
		| 'asset_number_shape'
		| 'asset_number_repeated'
		| 'asset_extra_tax_head';
	document: string;
}

/** A note in the return: which invoice, its class, and its money signed (a credit note reduces). */
interface NoteRow {
	ntty: 'C' | 'D';
	number: string;
	date: string;
	doc: Document;
	original: Gstr1Sale | undefined;
	sign: 1 | -1;
	/** False for a price adjustment (and a debit note undoing one): money only, no goods. */
	goods: boolean;
}

/**
 * A credit note cancelled outright never happened (table 13 counts it as cancelled); one undone by a debit note
 * stands, and the debit note adds the money back.
 */
export const creditNoteCancelledOutright = (note: Pick<CreditNote, 'status' | 'debitNoteId'>): boolean =>
	note.status === 'cancelled' && !note.debitNoteId;

export function gstr1(input: Gstr1Input) {
	const problems: Gstr1Problem[] = [...(input.assets?.problems ?? [])];
	const live: Gstr1Sale[] = [
		...input.invoices.filter((invoice) => invoice.status !== 'cancelled'),
		...(input.assets?.invoices ?? []),
	];
	const floor = (day: string) => gstLimitINR('b2cl_invoice_limit', day, input.law);
	const classOf = (invoice: Gstr1Sale) => saleClass(invoice, floor(invoice.date));
	for (const invoice of live)
		if (
			!invoice.buyer.gstin &&
			invoice.interState &&
			invoice.placeOfSupply !== OUTSIDE_INDIA_STATE &&
			floor(invoice.date) === null
		)
			problems.push({ table: '5', problem: 'b2cl_limit_missing', document: invoice.number });
	const byClass = (cls: SaleClass) => live.filter((invoice) => classOf(invoice) === cls);
	const inIff = (number: string) => input.reportedInIff?.has(number) ?? false;
	const b2b = byClass('b2b').filter((invoice) => !inIff(invoice.number));
	for (const invoice of b2b)
		if (gstinProblem(invoice.buyer.gstin as string))
			problems.push({ table: '4A', problem: 'gstin_invalid', document: invoice.number });

	const outright = creditNoteCancelledOutright;
	const kept = input.creditNotes.filter((note) => !outright(note));
	const notes: NoteRow[] = [
		...kept.map((note) => ({
			ntty: 'C' as const,
			number: note.number as string,
			date: note.date,
			doc: note,
			original: input.originals.get(note.invoiceId),
			sign: -1 as const,
			goods: note.kind !== 'price_adjustment',
		})),
		...input.debitNotes.map((note) => ({
			ntty: 'D' as const,
			number: note.number,
			date: note.date,
			doc: note,
			original: input.originals.get(note.invoiceId),
			sign: 1 as const,
			goods: note.lines.some((line) => line.outcome !== null),
		})),
		...(input.assets?.notes ?? []).map((note) => ({
			ntty: 'C' as const,
			number: note.number,
			date: note.date,
			doc: note.sale,
			original: note.sale,
			sign: -1 as const,
			goods: true,
		})),
	];
	for (const note of notes)
		if (!note.original) problems.push({ table: '9B', problem: 'note_invoice_missing', document: note.number });
	const noteClass = (note: NoteRow): SaleClass =>
		note.original ? classOf(note.original) : saleClass(note.doc, floor(note.date));
	const cdnr = notes.filter((n) => noteClass(n) === 'b2b' && !inIff(n.number));
	const cdnur = notes.filter((n) => noteClass(n) === 'b2cl' || noteClass(n) === 'exp');
	const notesIntoB2cs = notes.filter((n) => noteClass(n) === 'b2cs');

	// 7 B2CS: sales and the notes on them, by kind of supply, place of supply and rate.
	const b2csMap = new Map<string, RateItem & { interState: boolean; pos: string }>();
	const intoB2cs = (interState: boolean, pos: string, item: RateItem, sign: 1 | -1) => {
		const key = `${interState ? 'INTER' : 'INTRA'}|${pos}|${item.rate}`;
		const at = b2csMap.get(key) ?? { rate: item.rate, taxable: 0, igst: 0, cgst: 0, sgst: 0, interState, pos };
		at.taxable += sign * item.taxable;
		at.igst += sign * item.igst;
		at.cgst += sign * item.cgst;
		at.sgst += sign * item.sgst;
		b2csMap.set(key, at);
	};
	const addB2cs = (doc: Document, sign: 1 | -1) =>
		rateItems(doc).forEach((item) => intoB2cs(doc.interState, doc.placeOfSupply, item, sign));
	byClass('b2cs').forEach((invoice) => addB2cs(invoice, 1));
	notesIntoB2cs.forEach((note) => addB2cs(note.doc, note.sign));
	const assetTax = input.assets?.extraTax ?? [];
	assetTax.forEach((tax) => intoB2cs(tax.interState, tax.pos, { ...tax, taxable: 0 }, 1));
	const b2cs = [...b2csMap.values()].sort((a, b) => a.pos.localeCompare(b.pos) || a.rate - b.rate);

	// 12 HSN summary, registered and unregistered buyers apart.
	const hsnB2b = new Map<string, HsnRow>();
	const hsnB2c = new Map<string, HsnRow>();
	for (const invoice of live) addHsn(classOf(invoice) === 'b2b' ? hsnB2b : hsnB2c, hsnLines(invoice, 1));
	for (const note of notes)
		addHsn(noteClass(note) === 'b2b' ? hsnB2b : hsnB2c, hsnLines(note.doc, note.sign, note.goods));
	addHsn(
		hsnB2c,
		assetTax.map(({ hsn, rate, igst, cgst, sgst }) => ({
			hsn,
			rate,
			igst,
			cgst,
			sgst,
			uqc: 'PCS',
			qty: 0,
			taxable: 0,
		})),
	);
	const hsnRows = (map: Map<string, HsnRow>) =>
		[...map.values()].sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate);
	for (const row of [...hsnRows(hsnB2b), ...hsnRows(hsnB2c)])
		if (row.hsn !== DELIVERY_SAC && row.hsn.replace(/\D/g, '').length < input.hsnDigits)
			problems.push({ table: '12', problem: 'hsn_digits', document: row.hsn });

	// 13 Documents issued: from the register of issued numbers, each paper in the row its rule data names.
	const documents = documentsIssued([...input.issued, ...(input.assets?.papers ?? [])], input.documentRows);

	const docTotals = (docs: readonly Document[], sign: (i: number) => number = () => 1) =>
		docs.reduce(
			(sum, doc, i) => {
				for (const item of rateItems(doc)) {
					sum.taxable += sign(i) * item.taxable;
					sum.tax += sign(i) * (item.igst + item.cgst + item.sgst);
				}
				return sum;
			},
			{ taxable: 0, tax: 0 },
		);
	const noteDocs = [...cdnr, ...cdnur];
	const hsnAll = [...hsnRows(hsnB2b), ...hsnRows(hsnB2c)];
	const summary = [
		{ table: '4A' as const, records: b2b.length, ...docTotals(b2b) },
		{ table: '5' as const, records: byClass('b2cl').length, ...docTotals(byClass('b2cl')) },
		{ table: '6A' as const, records: byClass('exp').length, ...docTotals(byClass('exp')) },
		{
			table: '7' as const,
			records: b2cs.length,
			taxable: b2cs.reduce((s, r) => s + r.taxable, 0),
			tax: b2cs.reduce((s, r) => s + r.igst + r.cgst + r.sgst, 0),
		},
		{
			table: '9B' as const,
			records: noteDocs.length,
			...docTotals(
				noteDocs.map((n) => n.doc),
				(i) => (noteDocs[i] as NoteRow).sign,
			),
		},
		{
			table: '12' as const,
			records: hsnAll.length,
			taxable: hsnAll.reduce((s, r) => s + r.taxable, 0),
			tax: hsnAll.reduce((s, r) => s + r.igst + r.cgst + r.sgst, 0),
		},
		{ table: '13' as const, records: documents.length, taxable: 0, tax: 0 },
	];

	return {
		summary: summary.map((row) => ({ ...row, taxable: rupees(row.taxable), tax: rupees(row.tax) })),
		problems,
		portal: portalJson(input, {
			b2b,
			b2cl: byClass('b2cl'),
			exp: byClass('exp'),
			b2cs,
			cdnr,
			cdnur: cdnur.map((note) => ({ ...note, exported: noteClass(note) === 'exp' })),
			hsnB2b: hsnRows(hsnB2b),
			hsnB2c: hsnRows(hsnB2c),
			documents,
		}),
	};
}

/** `dd-mm-yyyy`, as the portal writes days. */
const portalDay = (day: string) => dayMonthYear(day, '-');
const itms = (doc: Document) =>
	rateItems(doc).map((item, index) => ({
		num: index + 1,
		itm_det: {
			txval: rupees(item.taxable),
			rt: item.rate,
			iamt: rupees(item.igst),
			camt: rupees(item.cgst),
			samt: rupees(item.sgst),
			csamt: 0,
		},
	}));

/** 6A's port code, shipping bill number and date for an export, when its parcel has them. */
function shippingBill(bill: ShipmentExport | undefined) {
	return bill
		? { sbpcode: bill.portCode, sbnum: bill.shippingBillNumber, sbdt: portalDay(bill.shippingBillDate) }
		: {};
}

function portalJson(
	input: Gstr1Input,
	t: {
		b2b: readonly Gstr1Sale[];
		b2cl: readonly Gstr1Sale[];
		exp: readonly Gstr1Sale[];
		b2cs: readonly (RateItem & { interState: boolean; pos: string })[];
		cdnr: readonly NoteRow[];
		cdnur: readonly (NoteRow & { exported: boolean })[];
		hsnB2b: readonly HsnRow[];
		hsnB2c: readonly HsnRow[];
		documents: readonly DocumentsIssuedRow[];
	},
) {
	const group = <T, K extends string>(rows: readonly T[], key: (row: T) => K) => {
		const out = new Map<K, T[]>();
		rows.forEach((row) => out.set(key(row), [...(out.get(key(row)) ?? []), row]));
		return [...out.entries()];
	};
	const hsn = (rows: readonly HsnRow[]) =>
		rows.map((row, index) => ({
			num: index + 1,
			hsn_sc: row.hsn,
			uqc: row.uqc,
			qty: row.qty,
			rt: row.rate,
			txval: rupees(row.taxable),
			iamt: rupees(row.igst),
			camt: rupees(row.cgst),
			samt: rupees(row.sgst),
			csamt: 0,
		}));
	const [year, month] = input.month.split('-');
	return {
		gstin: input.gstin,
		fp: `${month}${year}`,
		b2b: group(t.b2b, (i) => i.buyer.gstin as string).map(([ctin, invoices]) => ({
			ctin,
			inv: invoices.map((i) => ({
				inum: i.number,
				idt: portalDay(i.date),
				val: i.totalINR,
				pos: i.placeOfSupply,
				rchrg: 'N',
				inv_typ: 'R',
				itms: itms(i),
			})),
		})),
		b2cl: group(t.b2cl, (i) => i.placeOfSupply).map(([pos, invoices]) => ({
			pos,
			inv: invoices.map((i) => ({ inum: i.number, idt: portalDay(i.date), val: i.totalINR, itms: itms(i) })),
		})),
		exp: group(t.exp, exportType).map(([exp_typ, invoices]) => ({
			exp_typ,
			inv: invoices.map((i) => ({
				inum: i.number,
				idt: portalDay(i.date),
				val: i.totalINR,
				...shippingBill(input.shippingBills?.get(i.id)),
				itms: rateItems(i).map((item) => ({
					txval: rupees(item.taxable),
					rt: item.rate,
					iamt: rupees(item.igst),
					csamt: 0,
				})),
			})),
		})),
		b2cs: t.b2cs.map((row) => ({
			sply_ty: row.interState ? 'INTER' : 'INTRA',
			pos: row.pos,
			typ: 'OE',
			txval: rupees(row.taxable),
			rt: row.rate,
			iamt: rupees(row.igst),
			camt: rupees(row.cgst),
			samt: rupees(row.sgst),
			csamt: 0,
		})),
		cdnr: group(t.cdnr, (n) => (n.original?.buyer.gstin ?? n.doc.buyer.gstin) as string).map(([ctin, notes]) => ({
			ctin,
			nt: notes.map((n) => ({
				ntty: n.ntty,
				nt_num: n.number,
				nt_dt: portalDay(n.date),
				val: n.doc.totalINR,
				pos: n.doc.placeOfSupply,
				rchrg: 'N',
				inv_typ: 'R',
				itms: itms(n.doc),
			})),
		})),
		cdnur: t.cdnur.map((n) => ({
			typ: n.exported ? (exportType(n.original ?? n.doc) === 'WPAY' ? 'EXPWP' : 'EXPWOP') : 'B2CL',
			ntty: n.ntty,
			nt_num: n.number,
			nt_dt: portalDay(n.date),
			val: n.doc.totalINR,
			pos: n.doc.placeOfSupply,
			itms: itms(n.doc),
		})),
		hsn: { hsn_b2b: hsn(t.hsnB2b), hsn_b2c: hsn(t.hsnB2c) },
		doc_issue: {
			doc_det: group(t.documents, (d) => String(d.kind)).map(([kind, docs]) => ({
				doc_num: Number(kind),
				docs: docs.map((d, index) => ({
					num: index + 1,
					from: d.from,
					to: d.to,
					totnum: d.total,
					cancel: d.cancelled,
					net_issue: d.net,
				})),
			})),
		},
	};
}
