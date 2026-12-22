import type { ParcelChallanRow, ParcelPiece, TaxInvoice } from '@saha-textile/contracts';

/**
 * Delivery challans for parcels (Order to Invoice brief, pictures 17 and 23, approved 2026-12-22). When the pieces of
 * one tax invoice leave in more than one parcel, each parcel travels with a delivery challan (Rule 55) naming the
 * invoice and carrying that parcel's share of it, line by line to the paisa. One invoice in one parcel needs none.
 *
 * Each figure of an invoice line (taxable value, CGST, SGST, IGST) is shared by pieces from the line's own figure,
 * cumulatively: the pieces sent so far get round(figure × sent ÷ quantity), and a parcel takes the difference that its
 * own pieces add. So the challans of a line add up exactly to the line, whatever order the parcels go in, and the
 * parcel that takes the last pieces takes any paisa left. The invoice's delivery charge (its figures less its lines')
 * goes with the invoice's first parcel, so all its challans add up to the invoice before its round off.
 */

/** What the plan reads of the invoice: its lines and totals, as issued. */
export type ChallanInvoice = Pick<
	TaxInvoice,
	'lines' | 'shippingINR' | 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR'
>;

export interface ParcelChallanPlan {
	/** This parcel's place among the invoice's parcels. */
	parcelNo: number;
	/** The invoice's parcels as known now: those gone, this one, and one more when pieces remain after it. */
	parcelsOf: number;
	rows: ParcelChallanRow[];
	taxableINR: number;
	cgstINR: number;
	sgstINR: number;
	igstINR: number;
	totalINR: number;
}

type Figure = 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR';
const FIGURES: readonly Figure[] = ['taxableINR', 'cgstINR', 'sgstINR', 'igstINR'];

const paise = (inr: number): number => Math.round(inr * 100);
const rupees = (p: number): number => p / 100;

/** Pieces of each line in a list of parcel pieces. */
function countByLine(pieces: readonly ParcelPiece[]): Map<string, number> {
	const out = new Map<string, number>();
	for (const piece of pieces) out.set(piece.lineId, (out.get(piece.lineId) ?? 0) + piece.quantity);
	return out;
}

/**
 * The challan a parcel needs for one invoice, or null when it needs none: the parcel carries none of the invoice's
 * pieces, or it carries all of them in one go. `earlier`: the pieces of each parcel of the order that left before this
 * one (any invoice's; only this invoice's lines count). Quantities are the order's (tenths of a metre for fabric), as
 * the invoice keeps them.
 */
export function parcelChallanPlan(
	invoice: ChallanInvoice,
	earlier: readonly (readonly ParcelPiece[])[],
	pieces: readonly ParcelPiece[],
): ParcelChallanPlan | null {
	const ofInvoice = new Set(invoice.lines.map((line) => line.lineId));
	const before = new Map<string, number>();
	let parcelsBefore = 0;
	for (const parcel of earlier) {
		const mine = parcel.filter((piece) => ofInvoice.has(piece.lineId));
		if (!mine.length) continue;
		parcelsBefore += 1;
		for (const [lineId, count] of countByLine(mine)) before.set(lineId, (before.get(lineId) ?? 0) + count);
	}
	const here = countByLine(pieces);
	const rows: ParcelChallanRow[] = [];
	let remaining = false;
	// An invoice has one line for each order line it bills.
	for (const line of invoice.lines) {
		const whole = line.quantity;
		const gone = Math.min(whole, before.get(line.lineId) ?? 0);
		const now = Math.min(whole - gone, here.get(line.lineId) ?? 0);
		if (gone + now < whole) remaining = true;
		if (!now) continue;
		const share = (value: number) =>
			Math.round((paise(value) * (gone + now)) / whole) - Math.round((paise(value) * gone) / whole);
		const figures = Object.fromEntries(FIGURES.map((figure) => [figure, share(line[figure])])) as Record<
			Figure,
			number
		>;
		rows.push({
			kind: 'goods',
			lineId: line.lineId,
			sku: line.sku,
			title: line.title,
			hsn: line.hsn,
			quantity: now,
			unit: line.unit,
			ratePercent: line.ratePercent,
			taxableINR: rupees(figures.taxableINR),
			cgstINR: rupees(figures.cgstINR),
			sgstINR: rupees(figures.sgstINR),
			igstINR: rupees(figures.igstINR),
			totalINR: rupees(FIGURES.reduce((sum, figure) => sum + figures[figure], 0)),
		});
	}
	// None of its pieces here (or only pieces already gone), or every piece of it in this one parcel: no challan.
	if (!rows.length || (!parcelsBefore && !remaining)) return null;
	if (!parcelsBefore && invoice.shippingINR > 0) rows.push(deliveryRow(invoice));
	const sum = (figure: Figure | 'totalINR') => rupees(rows.reduce((total, row) => total + paise(row[figure]), 0));
	return {
		parcelNo: parcelsBefore + 1,
		parcelsOf: parcelsBefore + 1 + (remaining ? 1 : 0),
		rows,
		taxableINR: sum('taxableINR'),
		cgstINR: sum('cgstINR'),
		sgstINR: sum('sgstINR'),
		igstINR: sum('igstINR'),
		totalINR: sum('totalINR'),
	};
}

/**
 * The invoice's delivery charge as a challan row: the invoice's figures less its lines', taxed (as the invoice taxed
 * it) at the highest rate of its goods.
 */
function deliveryRow(invoice: ChallanInvoice): ParcelChallanRow {
	const figures = Object.fromEntries(
		FIGURES.map((figure) => [
			figure,
			paise(invoice[figure]) - invoice.lines.reduce((sum, line) => sum + paise(line[figure]), 0),
		]),
	) as Record<Figure, number>;
	return {
		kind: 'delivery',
		lineId: '',
		sku: '',
		title: 'Delivery charge',
		hsn: '',
		quantity: 0,
		unit: 'PCS',
		ratePercent: Math.max(0, ...invoice.lines.map((line) => line.ratePercent)),
		taxableINR: rupees(figures.taxableINR),
		cgstINR: rupees(figures.cgstINR),
		sgstINR: rupees(figures.sgstINR),
		igstINR: rupees(figures.igstINR),
		totalINR: rupees(FIGURES.reduce((sum, figure) => sum + figures[figure], 0)),
	};
}
