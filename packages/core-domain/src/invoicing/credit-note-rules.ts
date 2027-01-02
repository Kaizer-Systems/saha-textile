import type {
	CreditNote,
	CreditNoteKind,
	CreditNoteLine,
	FaultReturnReason,
	ReturnOutcome,
	ReturnReason,
	TaxInvoice,
	TaxInvoiceLine,
} from '@saha-textile/contracts';

import { type PapersBefore, runningTotalPaise, wholeRupeePaise } from '../orders/whole-rupees';
import { addDays } from '../purchasing/fiscal-year';
import { toPaise } from '../purchasing/money';
import { type LineMoney, lineLeft, partOfLineLeft } from './line-part';
import { splitTax } from './tax-invoice-rules';

/**
 * Credit and debit note rules (accounts brief B1–B11, D4; owner-approved 2026-11-23). Pure: the API builds and checks
 * every return, credit note and debit note with them. A note's lines and tax always come from its invoice's lines.
 */

/** Rupees to whole paise, half away from zero (owner's money rule, 19 Dec 2026): a cost × pieces can land on a half paisa. */
const paise = (inr: number): number => toPaise(inr);
const rupees = (p: number): number => p / 100;

/** The services code for delivery on a note's delivery share line. */
export const NOTE_DELIVERY_SAC = '996812';

/** OD11 Q2: the reason on the price-adjustment note for pieces already invoiced that were cancelled before they left. */
export const PIECES_CANCELLED_REASON = 'Pieces cancelled before they left';

/**
 * B10-PROMO (owner, 22 Dec 2026): whether the promotional gift card share of a credit note's pieces goes back to its
 * cards: pieces that came back, never reached the buyer, or were cancelled before they left; a price agreed lower on
 * pieces the buyer keeps gives none. Cancelled pieces get theirs from the cancel (`takesPiecesOffOrder`), any other with
 * the note's refund.
 */
export function notePromoBack(note: {
	kind: CreditNoteKind;
	reason: string;
	lines?: readonly Pick<CreditNoteLine, 'piecesCancelled'>[];
}): boolean {
	return note.kind !== 'price_adjustment' || cancelsPieces(note);
}

/**
 * A price-adjustment note for pieces invoiced and then cancelled before they left: its lines say how many pieces each
 * cancelled (NA-30). Notes made before that count was kept are known by their reason.
 */
export function cancelsPieces(note: {
	reason: string;
	lines?: readonly Pick<CreditNoteLine, 'piecesCancelled'>[];
}): boolean {
	return (
		(note.lines ?? []).some((line) => (line.piecesCancelled ?? 0) > 0) || note.reason === PIECES_CANCELLED_REASON
	);
}

/** OS-03, OS-04: the reason on the credit note for pieces on a tax invoice that were cancelled before any parcel took them. */
export const NOT_SENT_REASON = 'Cancelled before the goods left';

/**
 * A note whose pieces have left the order's lines already (the cancel took them off): a "not sent" note, or a price
 * adjustment that cancels pieces. The order money rule never lowers the order's worth a second time for such a note.
 */
export function takesPiecesOffOrder(note: {
	kind: CreditNoteKind;
	reason: string;
	lines?: readonly Pick<CreditNoteLine, 'piecesCancelled'>[];
}): boolean {
	return note.kind === 'not_sent' || (note.kind === 'price_adjustment' && cancelsPieces(note));
}

/**
 * OS-03, OS-04 (audit verdict, 23 Dec 2026; owner: "after the invoice, always a credit note"): the lines of a credit
 * note for pieces on a tax invoice that no parcel took. Each piece comes back at its share of the invoice line (what
 * earlier notes left of it) and says how many pieces it cancels. `sold`: the invoice sold the piece out of stock (a
 * stock-out note's invoice), so it goes back into stock (`restock`) at the cost the invoice recorded; a piece an older
 * invoice billed before its parcel was sold is still kept for the order, so no stock moves for it (the cancel lets go
 * of it). `delivery`: nothing of the order has left, so the delivery charge this invoice billed was never supplied
 * and is credited in full, as its own line; otherwise no delivery line is made.
 */
export function notSentLines(
	invoice: Pick<TaxInvoice, 'lines' | 'shippingINR' | 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR'>,
	picks: readonly { lineId: string; quantity: number; unitCostINR: number | null; sold: boolean }[],
	creditedBefore: ReadonlyMap<string, number>,
	takenBefore: ReadonlyMap<string, LineMoney>,
	delivery: { credit: boolean; creditedBeforeINR?: number },
): CreditNoteLine[] {
	const goods = creditLinesFor(
		invoice.lines,
		picks.map((pick) => ({
			lineId: pick.lineId,
			quantity: pick.quantity,
			outcome: pick.sold ? ('restock' as const) : null,
			unitCostINR: pick.sold ? pick.unitCostINR : null,
		})),
		creditedBefore,
		takenBefore,
	).map((line) => ({ ...line, piecesCancelled: line.quantity }));
	const back = delivery.credit ? deliveryBackLine(invoice, delivery.creditedBeforeINR ?? 0) : null;
	return back ? [...goods, back] : goods;
}

/**
 * The delivery charge an invoice billed, as a credit line: the invoice's totals less its goods lines, tax head by tax
 * head, so the line carries exactly the tax the invoice charged on delivery. Null when the invoice billed none, or
 * earlier notes already gave some of it back (then a person decides the rest on a note of their own).
 */
export function deliveryBackLine(
	invoice: Pick<TaxInvoice, 'lines' | 'shippingINR' | 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR'>,
	creditedBeforeINR = 0,
): CreditNoteLine | null {
	if (paise(invoice.shippingINR) <= 0 || paise(creditedBeforeINR) > 0) return null;
	const less = (field: 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR') =>
		Math.max(0, paise(invoice[field]) - invoice.lines.reduce((sum, line) => sum + paise(line[field]), 0));
	const taxable = less('taxableINR');
	const cgst = less('cgstINR');
	const sgst = less('sgstINR');
	const igst = less('igstINR');
	const total = taxable + cgst + sgst + igst;
	if (total <= 0) return null;
	return {
		lineId: 'delivery',
		sku: '',
		title: 'Delivery charge',
		hsn: NOTE_DELIVERY_SAC,
		quantity: 1,
		unit: 'PCS',
		unitPriceINR: rupees(total),
		// The rate the invoice charged on it, read back from its own figures (it took its goods' rate that day).
		ratePercent: taxable > 0 ? Math.round(((cgst + sgst + igst) * 100) / taxable) : 0,
		taxableINR: rupees(taxable),
		cgstINR: rupees(cgst),
		sgstINR: rupees(sgst),
		igstINR: rupees(igst),
		totalINR: rupees(total),
		outcome: null,
		unitCostINR: null,
		layerId: null,
		holdId: null,
		delivery: true,
		note: 'not_supplied',
	};
}

/** The pieces a note's line takes off its invoice line: cancelled or kept ones on a price adjustment, else its own. */
const piecesTaken = (
	kind: CreditNoteKind,
	line: Pick<CreditNoteLine, 'quantity' | 'piecesCancelled' | 'piecesKept'>,
): number => (kind === 'price_adjustment' ? (line.piecesCancelled ?? 0) + (line.piecesKept ?? 0) : line.quantity);

/**
 * NA-30: the pieces of each invoice line already gone through the notes in force: pieces that came back, never arrived
 * or were lost (every note that is not a price adjustment), and pieces a price-adjustment note cancelled before they
 * left or refunded in full because the fault was ours (the buyer keeps those). A plain price cut takes money off a line and no pieces. `creditLinesFor` spreads what is left of a line over the
 * pieces still out, so a return after cancelled pieces credits the whole of what is left, never a share of it.
 */
export function piecesGoneBefore(
	notes: readonly {
		kind: CreditNoteKind;
		lines: readonly Pick<CreditNoteLine, 'lineId' | 'quantity' | 'delivery' | 'piecesCancelled' | 'piecesKept'>[];
	}[],
): Map<string, number> {
	const pieces = new Map<string, number>();
	for (const note of notes)
		for (const line of note.lines.filter((row) => !row.delivery)) {
			const gone = piecesTaken(note.kind, line);
			if (gone > 0) pieces.set(line.lineId, (pieces.get(line.lineId) ?? 0) + gone);
		}
	return pieces;
}

/**
 * Whether a credit note still stands, a draft included: not cancelled, and not undone by a debit note (the way to undo
 * one whose GST month is filed; the note itself then stays issued).
 */
export function creditNoteStands(note: { status: string; debitNoteId?: string | null }): boolean {
	return note.status !== 'cancelled' && !note.debitNoteId;
}

/**
 * Whether two credit notes are for the same pieces: both of one return, both of one parcel, or, where one of them was made
 * without either, for a line they share. Two returns never hold the same pieces.
 */
export function samePieces(one: NotePieces, other: NotePieces): boolean {
	if (one.returnId && other.returnId) return one.returnId === other.returnId;
	if (one.shipmentId && other.shipmentId) return one.shipmentId === other.shipmentId;
	const lines = new Set(one.lines.filter((line) => !line.delivery).map((line) => line.lineId));
	return other.lines.some((line) => !line.delivery && lines.has(line.lineId));
}
type NotePieces = Pick<CreditNote, 'returnId' | 'shipmentId'> & {
	lines: readonly Pick<CreditNoteLine, 'lineId' | 'delivery'>[];
};

/** D4: a return can be started until N days after delivery (inclusive). No delivery yet: no window. */
export function returnWindow(
	deliveredOn: string | null,
	windowDays: number,
	today: string,
): { ends: string | null; open: boolean } {
	if (!deliveredOn) return { ends: null, open: false };
	const ends = addDays(deliveredOn, windowDays);
	return { ends, open: today <= ends };
}

/**
 * The reasons for a return that are the shop's or the courier's doing, not the buyer's choice: it came damaged, it is the
 * wrong item, or it isn't as described.
 */
export const FAULT_RETURN_REASONS: readonly ReturnReason[] = [
	'damaged_on_arrival',
	'wrong_item',
	'not_as_described',
] satisfies FaultReturnReason[];

/**
 * Whether the returns desk takes a line back for this reason. The Refund & Returns page always puts right "a defect or
 * the wrong piece"; only a piece the buyer doesn't like depends on the product. So a line sold as not returnable is
 * refused for the buyer's own reasons (size or fit, a change of mind, something else) and still taken back for a fault.
 */
export function returnTaken(returnable: boolean, reason: ReturnReason): boolean {
	return returnable || FAULT_RETURN_REASONS.includes(reason);
}

export interface NotePick {
	lineId: string;
	quantity: number;
	outcome?: ReturnOutcome | null;
	unitCostINR?: number | null;
	note?: string;
}

const MONEY_FIELDS = ['taxableINR', 'cgstINR', 'sgstINR', 'igstINR', 'totalINR'] as const;

/** Two amounts of one invoice line together, column by column. */
const moneyAdded = (sum: LineMoney | undefined, more: LineMoney): LineMoney =>
	Object.fromEntries(
		MONEY_FIELDS.map((field) => [field, rupees(paise(sum?.[field] ?? 0) + paise(more[field]))]),
	) as LineMoney;

/**
 * What the notes in force already gave back on each invoice line (goods lines and price adjustments alike; the
 * delivery share is not an invoice line), for `creditLinesFor`.
 */
export function moneyTakenBefore(
	notes: readonly { lines: readonly (LineMoney & Pick<CreditNoteLine, 'lineId' | 'delivery'>)[] }[],
): Map<string, LineMoney> {
	const taken = new Map<string, LineMoney>();
	for (const line of notes.flatMap((n) => n.lines).filter((l) => !l.delivery))
		taken.set(line.lineId, moneyAdded(taken.get(line.lineId), line));
	return taken;
}

/**
 * What notes gave back on their invoice, by the totals of their lines, the delivery charge among them, before any round
 * off: what `creditNoteProblems` measures the next note by. Never by a note's taxable value and GST added up. A part of a
 * line has each of those rounded alone, so for some prices they come to a paisa more than the part's own total, and the
 * last piece of the line would then be refused.
 */
export function creditedByLines(notes: readonly { lines: readonly Pick<CreditNoteLine, 'totalINR'>[] }[]): number {
	const lines = notes.flatMap((note) => note.lines);
	return rupees(lines.reduce((sum, line) => sum + paise(line.totalINR), 0));
}

/**
 * What a part of an invoice line is worth, as the buyer paid for it: its share of the line's own total, to the paisa,
 * which is what a credit note for that part gives back. Never the line's unit price times the quantity: cloth's price
 * per tenth of a metre is rounded, so 25 m at ₹175.55 came to ₹4,390 for a line of ₹4,388.75.
 */
export function partOfInvoiceLine(line: Pick<TaxInvoiceLine, 'quantity' | 'totalINR'>, quantity: number): number {
	return rupees(Math.round((paise(line.totalINR) * quantity) / line.quantity));
}

/** What the picked parts of an invoice's lines are worth together (`partOfInvoiceLine`). */
export function partOfInvoice(
	invoiceLines: readonly Pick<TaxInvoiceLine, 'lineId' | 'quantity' | 'totalINR'>[],
	picks: readonly Pick<NotePick, 'lineId' | 'quantity'>[],
): number {
	const picked = new Map(picks.map((pick) => [pick.lineId, pick.quantity]));
	return rupees(
		invoiceLines.reduce((sum, line) => sum + paise(partOfInvoiceLine(line, picked.get(line.lineId) ?? 0)), 0),
	);
}

/** A note's line before anything happened to its pieces: what it gives back of the invoice's line. */
const ofInvoiceLine = (line: TaxInvoiceLine, quantity: number, money: LineMoney): CreditNoteLine => ({
	...line,
	...money,
	quantity,
	outcome: null,
	unitCostINR: null,
	layerId: null,
	holdId: null,
	delivery: false,
	note: '',
});

/**
 * What an invoice's lines have left while a note's own lines are worked out: each line of the note follows the one before
 * it, as a note follows the notes before it, so two lines of one invoice line never take the same money.
 */
function runningLines(
	invoiceLines: readonly TaxInvoiceLine[],
	goneBefore: ReadonlyMap<string, number>,
	takenBefore: ReadonlyMap<string, LineMoney>,
) {
	const gone = new Map(goneBefore);
	const taken = new Map(takenBefore);
	const take = (line: TaxInvoiceLine, askedPaise: number): LineMoney => {
		const money = partOfLineLeft(line, taken.get(line.lineId), rupees(askedPaise));
		taken.set(line.lineId, moneyAdded(taken.get(line.lineId), money));
		return money;
	};
	const leftOf = (line: TaxInvoiceLine) => paise(lineLeft(line, taken.get(line.lineId)).totalINR);
	return {
		line: (lineId: string) => invoiceLines.find((line) => line.lineId === lineId),
		/** Some pieces: an equal share of what is left for each piece still out, the last ones all of it. */
		pieces(line: TaxInvoiceLine, quantity: number): LineMoney {
			const before = gone.get(line.lineId) ?? 0;
			const out = line.quantity - before;
			gone.set(line.lineId, before + quantity);
			return take(line, quantity >= out ? leftOf(line) : Math.round((leftOf(line) * quantity) / out));
		},
		/** An amount agreed: a part of the line as any other. Null when the line has less left. */
		amount: (line: TaxInvoiceLine, askedINR: number): LineMoney | null =>
			paise(askedINR) > leftOf(line) ? null : take(line, paise(askedINR)),
	};
}

/**
 * A credit note's goods lines: each picked line's share of its invoice line, in paise. The whole line gives back
 * exactly what was invoiced; a part gives back that many pieces' share, the last pieces taking what is left over.
 *
 * V-21 (audit, 12 Dec 2026): `goneBefore` and `takenBefore` are the pieces and the money the notes in force gave back on
 * each line, price adjustments included, so a return gives back only what is still invoiced: what is left of the line
 * spread over the pieces left. So a return after a price adjustment credits the line less the adjustment (s.34: the
 * notes never add up to more than the invoice) instead of being refused. Lines of the same invoice line follow each
 * other, as notes do.
 */
export function creditLinesFor(
	invoiceLines: readonly TaxInvoiceLine[],
	picks: readonly NotePick[],
	goneBefore: ReadonlyMap<string, number> = new Map(),
	takenBefore: ReadonlyMap<string, LineMoney> = new Map(),
): CreditNoteLine[] {
	const left = runningLines(invoiceLines, goneBefore, takenBefore);
	return picks.flatMap((pick) => {
		const line = left.line(pick.lineId);
		if (!line || pick.quantity <= 0) return [];
		return [
			{
				...ofInvoiceLine(line, pick.quantity, left.pieces(line, pick.quantity)),
				outcome: pick.outcome ?? null,
				unitCostINR: pick.unitCostINR ?? null,
				note: pick.note ?? '',
			},
		];
	});
}

/** How much a price adjustment lowers each piece of its line. */
const loweredBy = (money: LineMoney, quantity: number): number => rupees(Math.round(paise(money.totalINR) / quantity));

/**
 * B10: lines lowered in price, the tax taken out of the amount as the line carries it. No goods move. `piecesCancelled`:
 * pieces invoiced and cancelled before they left, credited as pieces are, at their share of what is left on the line. An
 * amount above what its line has left is given as typed, for `linesOverTheirInvoice` to refuse.
 */
export function priceAdjustmentLines(
	invoiceLines: readonly TaxInvoiceLine[],
	picks: readonly { lineId: string; lowerByINR: number; piecesCancelled?: number }[],
	goneBefore: ReadonlyMap<string, number> = new Map(),
	takenBefore: ReadonlyMap<string, LineMoney> = new Map(),
): CreditNoteLine[] {
	const left = runningLines(invoiceLines, goneBefore, takenBefore);
	return picks.flatMap((pick) => {
		const line = left.line(pick.lineId);
		if (!line || pick.lowerByINR <= 0) return [];
		const pieces = pick.piecesCancelled;
		const money = pieces
			? left.pieces(line, pieces)
			: (left.amount(line, pick.lowerByINR) ??
				splitTax(pick.lowerByINR, line.ratePercent, paise(line.igstINR) > 0));
		return [
			{
				...ofInvoiceLine(line, line.quantity, money),
				unitPriceINR: loweredBy(money, line.quantity),
				...(pieces ? { piecesCancelled: pieces } : {}),
			},
		];
	});
}

/**
 * A draft's lines by what its invoice has left now. A draft is worked out when it is made; another note of the invoice
 * issued, cancelled or undone since changes what is left for it. So its money is worked out again when one of those
 * happens and once more when it is issued: pieces at their share of what is left, a price cut at the amount agreed, as it
 * is when its line has less left (`linesOverTheirInvoice` refuses it then). What happened to the pieces, their cost and
 * the delivery line stay as the draft has them.
 */
export function linesByWhatIsLeft(
	invoiceLines: readonly TaxInvoiceLine[],
	draft: Pick<CreditNote, 'kind'> & { lines: readonly CreditNoteLine[] },
	goneBefore: ReadonlyMap<string, number>,
	takenBefore: ReadonlyMap<string, LineMoney>,
): CreditNoteLine[] {
	const left = runningLines(invoiceLines, goneBefore, takenBefore);
	return draft.lines.map((line) => {
		const invoiced = line.delivery ? undefined : left.line(line.lineId);
		if (!invoiced) return line;
		const pieces = piecesTaken(draft.kind, line);
		const money = pieces ? left.pieces(invoiced, pieces) : left.amount(invoiced, line.totalINR);
		if (!money) return line;
		return {
			...line,
			...money,
			...(line.piecesCancelled ? { unitPriceINR: loweredBy(money, line.quantity) } : {}),
		};
	});
}

/** The invoice lines a note gives back more of than they have left, each with what is left of it. */
export function linesOverTheirInvoice(
	lines: readonly Pick<CreditNoteLine, 'lineId' | 'totalINR' | 'delivery'>[],
	invoiceLines: readonly TaxInvoiceLine[],
	takenBefore: ReadonlyMap<string, LineMoney>,
): { sku: string; leftINR: number }[] {
	return invoiceLines.flatMap((invoiced) => {
		const own = lines.filter((line) => !line.delivery && line.lineId === invoiced.lineId);
		const leftINR = lineLeft(invoiced, takenBefore.get(invoiced.lineId)).totalINR;
		return paise(creditedByLines([{ lines: own }])) > paise(leftINR) ? [{ sku: invoiced.sku, leftINR }] : [];
	});
}

/**
 * A faulty or wrong piece the buyer keeps (owner, 30 Nov 2026 Q8): its lines give back exactly what is left of what was
 * invoiced for those pieces, as a return's lines do, and say how many pieces the buyer keeps. No goods move.
 */
export function keptPieceLines(
	invoiceLines: readonly TaxInvoiceLine[],
	pieces: readonly Pick<NotePick, 'lineId' | 'quantity'>[],
	goneBefore: ReadonlyMap<string, number>,
	takenBefore: ReadonlyMap<string, LineMoney>,
): CreditNoteLine[] {
	return creditLinesFor(invoiceLines, pieces, goneBefore, takenBefore).map((line) => ({
		...line,
		piecesKept: line.quantity,
	}));
}

/** Whether a note refunded pieces in full that the buyer keeps, because the fault was ours. */
export function keepsPieces(note: { lines: readonly Pick<CreditNoteLine, 'piecesKept'>[] }): boolean {
	return note.lines.some((line) => (line.piecesKept ?? 0) > 0);
}

/**
 * The delivery share line (CA B7.3): ₹0 until the CA says how much of a delivery charge a return gives back. Its
 * note says why it is nothing: the order's delivery was free, or the answer is awaited.
 */
export function deliveryShareLine(invoice: Pick<TaxInvoice, 'shippingINR'>): CreditNoteLine {
	return {
		lineId: 'delivery',
		sku: '',
		title: 'Delivery charge share',
		hsn: NOTE_DELIVERY_SAC,
		quantity: 1,
		unit: 'PCS',
		unitPriceINR: 0,
		ratePercent: 0,
		taxableINR: 0,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 0,
		totalINR: 0,
		outcome: null,
		unitCostINR: null,
		layerId: null,
		holdId: null,
		delivery: true,
		note: invoice.shippingINR > 0 ? 'waits_for_ca' : 'free_delivery',
	};
}

/**
 * An extra charge on an earlier invoice (orders Q1 case B, 30 Nov): a split's extra delivery, GST included, taxed at
 * the parcel's goods' rate, as the one line of a debit note. It reports with the invoices' delivery (the courier
 * service) in the HSN summary.
 */
export function extraChargeLine(input: {
	amountINR: number;
	ratePercent: number;
	interState: boolean;
	title: string;
}): CreditNoteLine {
	const tax = splitTax(input.amountINR, input.ratePercent, input.interState);
	return {
		lineId: 'delivery',
		sku: '',
		title: input.title,
		hsn: NOTE_DELIVERY_SAC,
		quantity: 1,
		unit: 'PCS',
		unitPriceINR: tax.totalINR,
		ratePercent: input.ratePercent,
		...tax,
		outcome: null,
		unitCostINR: null,
		layerId: null,
		holdId: null,
		delivery: true,
		note: '',
	};
}

export interface NoteTotals {
	taxableINR: number;
	cgstINR: number;
	sgstINR: number;
	igstINR: number;
	roundOffINR: number;
	totalINR: number;
}

/**
 * What a tax invoice still has to give back: as its papers state it (its total less the totals of the credit notes
 * in force on it) and exactly (the same before any round off). The two differ by the paise the round offs moved.
 * `before`: what those notes come to together, exactly and as their papers state it.
 */
export interface InvoiceLeft {
	leftINR: number;
	leftExactINR: number;
	before: PapersBefore;
}

export function invoiceLeft(
	invoice: Pick<TaxInvoice, 'totalINR' | 'roundOffINR'>,
	notes: readonly Pick<CreditNote, 'totalINR' | 'roundOffINR'>[],
): InvoiceLeft {
	const stated = notes.reduce((sum, note) => sum + paise(note.totalINR), 0);
	const exact = notes.reduce((sum, note) => sum + paise(note.totalINR) - paise(note.roundOffINR), 0);
	return {
		leftINR: rupees(paise(invoice.totalINR) - stated),
		leftExactINR: rupees(paise(invoice.totalINR) - paise(invoice.roundOffINR) - exact),
		before: { exactPaise: exact, totalPaise: stated },
	};
}

/**
 * The whole rupees of a note on an invoice that has `left` to give back: nothing for pieces of ₹0, and nothing when the
 * papers before it gave it all back. A draft for more than is left, by a rupee or more, is rounded alone: it is refused
 * when it is issued, and says till then what was asked.
 */
function noteTotalPaise(exact: number, left: InvoiceLeft): number {
	if (exact <= 0) return 0;
	const stated = Math.max(0, paise(left.leftINR));
	const over = exact - paise(left.leftExactINR);
	if (over < 0) return Math.min(stated, runningTotalPaise(exact, left.before));
	return over < 100 ? stated : wholeRupeePaise(exact);
}

/**
 * A note's totals from its lines, rounded to the rupee as its invoice was. With `left` (what its invoice still has to
 * give back), the running total of the invoice's notes is rounded, never each note alone, as for the tax invoices of one
 * order (`runningTotalPaise`): ten pieces of ₹499.60 come back as ₹4,996 in ten notes, not as ₹5,000. Each note before it
 * counts at the amount its paper says, so a note made after papers that were rounded alone puts the sum right in its own
 * Round off row. A note whose lines take everything the invoice has left takes exactly what its papers have left (OS-15,
 * audit verdict, 23 Dec 2026), so an invoice and its credit notes always end at nothing; no note states more than that.
 */
export function noteTotals(
	lines: readonly Pick<CreditNoteLine, 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR'>[],
	left: InvoiceLeft | null = null,
): NoteTotals {
	const sum = (pick: (l: (typeof lines)[number]) => number) => lines.reduce((s, l) => s + paise(pick(l)), 0);
	const taxable = sum((l) => l.taxableINR);
	const cgst = sum((l) => l.cgstINR);
	const sgst = sum((l) => l.sgstINR);
	const igst = sum((l) => l.igstINR);
	const exact = taxable + cgst + sgst + igst;
	const rounded = left ? noteTotalPaise(exact, left) : wholeRupeePaise(exact);
	return {
		taxableINR: rupees(taxable),
		cgstINR: rupees(cgst),
		sgstINR: rupees(sgst),
		igstINR: rupees(igst),
		roundOffINR: rupees(rounded - exact),
		totalINR: rupees(rounded),
	};
}

/**
 * Date rules, QG (developer, 26 Dec 2026): a credit note issued after the last day section 34(2) gives to declare one is
 * a commercial credit note. It changes what the buyer owes and no GST; before that day it is the GST credit note it
 * always was. `deadline` comes from the rule data (`creditNoteDeadline`), never from here; none in force, none passed.
 */
export const isCommercialNote = (deadline: string | null, issuedOn: string): boolean =>
	deadline !== null && issuedOn > deadline;

/** The GST a credit or debit note takes off (or puts back on) the shop's output tax: none on a commercial one. */
export const noteGstINR = (
	note: Pick<CreditNote, 'commercial' | 'cgstINR' | 'sgstINR' | 'igstINR'>,
): { cgstINR: number; sgstINR: number; igstINR: number; taxINR: number } =>
	note.commercial
		? { cgstINR: 0, sgstINR: 0, igstINR: 0, taxINR: 0 }
		: {
				cgstINR: note.cgstINR,
				sgstINR: note.sgstINR,
				igstINR: note.igstINR,
				taxINR: rupees(paise(note.cgstINR) + paise(note.sgstINR) + paise(note.igstINR)),
			};

export type NoteProblem = 'nothing_to_credit' | 'more_than_invoiced' | 'too_many_pieces';

/**
 * Whether goods lines have anything to credit: a line worth something, or pieces that stand on their tax invoice at ₹0
 * because a coupon or promotional gift card money paid their whole price. Those come back on a credit note of ₹0: the
 * pieces and their cost return, and no money. A line whose price earlier notes gave back comes to ₹0 too, but not on its
 * invoice: nothing is left to credit on it.
 */
export function anythingToCredit(
	goods: readonly Pick<CreditNoteLine, 'lineId' | 'totalINR'>[],
	invoiceLines: readonly Pick<TaxInvoiceLine, 'lineId' | 'totalINR'>[],
): boolean {
	return goods.some(
		(line) => line.totalINR > 0 || invoiceLines.find((invoiced) => invoiced.lineId === line.lineId)?.totalINR === 0,
	);
}

/**
 * Before a credit note is saved or issued: something to give back, never more pieces than are left on a line, and
 * never more money than the invoice less earlier notes. The s.34 deadline refuses nothing: it decides the note's kind.
 * A price adjustment gives money back or nothing; any other note may be for ₹0 (`anythingToCredit`).
 */
export function creditNoteProblems(input: {
	lines: readonly Pick<CreditNoteLine, 'lineId' | 'quantity' | 'totalINR' | 'delivery' | 'piecesKept'>[];
	invoice: Pick<TaxInvoice, 'totalINR' | 'lines'> & { roundOffINR?: number };
	creditedINR: number;
	/**
	 * What the earlier notes' lines came to before their round offs (`creditedByLines`). Given with the invoice's own
	 * round off, the "never more than was invoiced" check compares the lines with the invoice's lines, paisa for paisa: an
	 * invoice rounded down to the rupee can then be credited in full (its lines add up to a few paise more than its total).
	 */
	creditedExactINR?: number;
	creditedPieces: ReadonlyMap<string, number>;
	kind: CreditNoteKind;
}): NoteProblem[] {
	const problems = new Set<NoteProblem>();
	const goods = input.lines.filter((l) => !l.delivery);
	const total = input.lines.reduce((s, l) => s + paise(l.totalINR), 0);
	const ofNothing = input.kind !== 'price_adjustment' && anythingToCredit(goods, input.invoice.lines);
	if (!goods.length || (total <= 0 && !ofNothing)) problems.add('nothing_to_credit');
	const exactly = input.creditedExactINR !== undefined && input.invoice.roundOffINR !== undefined;
	const before = exactly ? paise(input.creditedExactINR as number) : paise(input.creditedINR);
	const invoiced = paise(input.invoice.totalINR) - (exactly ? paise(input.invoice.roundOffINR as number) : 0);
	if (before + total > invoiced) problems.add('more_than_invoiced');
	for (const line of goods) {
		// A price cut names no pieces; a price adjustment for our fault names the ones the buyer keeps.
		const pieces = input.kind === 'price_adjustment' ? (line.piecesKept ?? 0) : line.quantity;
		const invoiced = input.invoice.lines.find((l) => l.lineId === line.lineId)?.quantity ?? 0;
		if (pieces > 0 && (input.creditedPieces.get(line.lineId) ?? 0) + pieces > invoiced)
			problems.add('too_many_pieces');
	}
	return [...problems];
}

type PostingRow = { role: string; debitPaise?: number; creditPaise?: number };

/**
 * Where the GST in a commercial credit note goes (date rules, QG): the shop gives it back to the buyer and still pays it
 * to the government, so it is the shop's cost. A role, as every posting: if the accountant wants it elsewhere, the role
 * is given to another ledger (Settings › Accounts templates › Roles) and nothing here changes. Its ledger is made the
 * first time such a note is issued.
 */
export const CREDIT_NOTE_GST_BORNE = {
	role: 'gst_borne_on_credit_notes',
	name: 'GST borne on late credit notes',
	groupKey: 'indirect_expenses',
} as const;

/**
 * A credit note's posting (posting rules, "Credit note for a return"): sales returns and the output tax back on the
 * debit side, the customer credited; pieces back in stock (to sell, or held as damaged) leave cost of goods sold.
 * `commercial`: the output tax stays as it was charged, and the same amount is the shop's cost instead. A row of ₹0 is
 * left out, as in the tax invoice's posting (`invoicePosting`).
 */
export function creditNotePosting(input: {
	totals: NoteTotals;
	restockCostINR: number;
	commercial: boolean;
}): PostingRow[] {
	const t = input.totals;
	const rows: PostingRow[] = [];
	const returned = paise(t.taxableINR);
	if (returned > 0) rows.push({ role: 'sales_returns', debitPaise: returned });
	const taxes = [
		['output_cgst', paise(t.cgstINR)],
		['output_sgst', paise(t.sgstINR)],
		['output_igst', paise(t.igstINR)],
	] as const;
	const borne = taxes.reduce((sum, [, amount]) => sum + amount, 0);
	for (const [role, amount] of input.commercial ? ([[CREDIT_NOTE_GST_BORNE.role, borne]] as const) : taxes)
		if (amount) rows.push({ role, debitPaise: amount });
	const credited = paise(t.totalINR);
	if (credited > 0) rows.push({ role: 'debtors_control', creditPaise: credited });
	const round = paise(t.roundOffINR);
	if (round > 0) rows.push({ role: 'rounding_off', debitPaise: round });
	if (round < 0) rows.push({ role: 'rounding_off', creditPaise: -round });
	const cost = paise(input.restockCostINR);
	if (cost > 0) {
		rows.push({ role: 'stock_in_hand', debitPaise: cost });
		rows.push({ role: 'cost_of_goods_sold', creditPaise: cost });
	}
	return rows;
}

/** A debit note undoing a credit note, or its cancelling, posts its exact opposite (B8, B9). */
export function debitNotePosting(input: Parameters<typeof creditNotePosting>[0]): PostingRow[] {
	return oppositePosting(creditNotePosting(input));
}

/** What pieces back in stock cost: restocked and damaged-but-kept pieces at their own cost; written off, nothing. */
export function restockCost(lines: readonly Pick<CreditNoteLine, 'outcome' | 'quantity' | 'unitCostINR'>[]): number {
	const cost = lines
		.filter((l) => l.outcome === 'restock' || l.outcome === 'damaged')
		.reduce((s, l) => s + paise((l.unitCostINR ?? 0) * l.quantity), 0);
	return rupees(cost);
}

/**
 * D9 (s.17(5)(h)): a returned piece written off takes back the input tax claimed when it was bought: its cost at the
 * line's GST rate, in paise. Pieces back in stock or held as damaged keep their input tax.
 */
export function writeOffInputTax(
	lines: readonly Pick<CreditNoteLine, 'outcome' | 'quantity' | 'unitCostINR' | 'ratePercent'>[],
): number {
	const tax = lines
		.filter((l) => l.outcome === 'write_off')
		.reduce((s, l) => s + Math.round((paise((l.unitCostINR ?? 0) * l.quantity) * l.ratePercent) / 100), 0);
	return rupees(tax);
}

/**
 * The input tax reversal's posting (posting rules, "Stock lost, damaged and written off"): stock loss on the debit
 * side, the input tax taken back as CGST and SGST. Purchases are taken as made within the State until the CA says
 * otherwise (B7.6, B8.3).
 */
export function inputTaxReversalPosting(amountINR: number): PostingRow[] {
	const total = paise(amountINR);
	if (total <= 0) return [];
	const half = Math.floor(total / 2);
	return [
		{ role: 'stock_loss', debitPaise: total },
		{ role: 'input_cgst', creditPaise: half },
		{ role: 'input_sgst', creditPaise: total - half },
	];
}

/** Input tax within one State as the reversal above splits it: CGST the lower half, SGST the rest; none when nil. */
export function inputTaxHalves(amountINR: number): { cgstINR: number; sgstINR: number } | null {
	const total = paise(amountINR);
	if (total <= 0) return null;
	const half = Math.floor(total / 2);
	return { cgstINR: half / 100, sgstINR: (total - half) / 100 };
}

/** The opposite of a posting, for Cancel and debit notes. */
export function oppositePosting(rows: readonly PostingRow[]): PostingRow[] {
	return rows.map((row) => ({
		role: row.role,
		...(row.debitPaise ? { creditPaise: row.debitPaise } : { debitPaise: row.creditPaise }),
	}));
}

/**
 * B8: only a super admin, only while the note's month isn't filed or its books closed, and before any of its money has
 * gone back or is on its way (a refund a gateway was asked for and has not finished).
 */
export function creditNoteCancelAllowed(checks: {
	monthFiled: boolean;
	booksClosed: boolean;
	refundPaid: boolean;
	refundSending: boolean;
	superAdmin: boolean;
}): boolean {
	return (
		checks.superAdmin && !checks.monthFiled && !checks.booksClosed && !checks.refundPaid && !checks.refundSending
	);
}
