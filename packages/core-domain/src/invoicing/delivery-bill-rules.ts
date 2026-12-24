import type {
	BillParcelRow,
	BillParcels,
	CreditNoteLine,
	ExpenseBill,
	ParcelRowReason,
	TaxInvoice,
} from '@saha-textile/contracts';

import { splitTax } from './tax-invoice-rules';

/**
 * Split-charge brief DB1–DB2 and MS1 (approved 30 Nov): a delivery partner's list matched to our parcels by tracking
 * number, parcels picked by hand, reasons for rows that match none, parcels charged for twice, and the sums the card
 * and the month page show.
 */

/** A parcel as matching needs it. */
export interface ParcelFact {
	shipmentId: string;
	orderId: string;
	parcelNumber: string;
	trackingNumber: string;
	sentOn: string;
	/** The delivery charge our invoices put on it, before GST; null when no invoice carries one. */
	chargedINR: number | null;
}

/** A tracking number as lists write it: case, spaces, dashes and a spreadsheet's leading apostrophe don't count. */
export function trackingKey(tracking: string): string {
	return tracking.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const matched = (parcel: ParcelFact, amountINR: number, matchedBy: 'tracking' | 'hand'): BillParcelRow => ({
	trackingNumber: parcel.trackingNumber,
	amountINR,
	shipmentId: parcel.shipmentId,
	orderId: parcel.orderId,
	parcelNumber: parcel.parcelNumber,
	sentOn: parcel.sentOn,
	chargedINR: parcel.chargedINR,
	reason: null,
	note: null,
	matchedBy,
});

/**
 * The partner's list against our parcels: each row whose tracking number is one of ours is matched; the others keep a
 * reason given on an earlier upload of the same list, or wait for one. Parcels picked by hand stay unless the list now
 * has a row for them.
 */
export function matchUpload(
	rows: readonly { trackingNumber: string; amountINR: number }[],
	parcels: readonly ParcelFact[],
	previous: readonly BillParcelRow[],
): BillParcelRow[] {
	const byKey = new Map(parcels.map((parcel) => [trackingKey(parcel.trackingNumber), parcel]));
	const reasons = new Map(
		previous.filter((row) => row.reason).map((row) => [trackingKey(row.trackingNumber), row] as const),
	);
	// A parcel charged for twice keeps its reason on the row that had it: the first or the second of that number.
	const nth = new Map<string, number>();
	const earlierAt = (key: string) => {
		const at = nth.get(key) ?? 0;
		nth.set(key, at + 1);
		return previous.filter((row) => trackingKey(row.trackingNumber) === key)[at];
	};
	const listed = rows.map((row): BillParcelRow => {
		const key = trackingKey(row.trackingNumber);
		const parcel = byKey.get(key);
		const same = earlierAt(key);
		if (parcel)
			return {
				...matched(parcel, row.amountINR, 'tracking'),
				...(same?.shipmentId === parcel.shipmentId ? { reason: same.reason, note: same.note } : {}),
			};
		const earlier = reasons.get(key);
		return {
			trackingNumber: row.trackingNumber,
			amountINR: row.amountINR,
			shipmentId: null,
			orderId: null,
			parcelNumber: null,
			sentOn: null,
			chargedINR: null,
			reason: earlier?.reason ?? null,
			note: earlier?.note ?? null,
			matchedBy: null,
		};
	});
	const onList = new Set(listed.map((row) => row.shipmentId).filter(Boolean));
	const byHand = previous.filter((row) => row.matchedBy === 'hand' && !onList.has(row.shipmentId));
	return [...listed, ...byHand];
}

/** Parcels picked by hand join the rows; one already on the bill takes the new amount. */
export function addPicked(
	rows: readonly BillParcelRow[],
	picked: readonly { parcel: ParcelFact; amountINR: number }[],
): BillParcelRow[] {
	const next = [...rows];
	for (const { parcel, amountINR } of picked) {
		const at = next.findIndex((row) => row.shipmentId === parcel.shipmentId);
		// A parcel the list matched stays matched by tracking number; only its amount changes.
		const byList = at >= 0 && next[at]?.matchedBy === 'tracking';
		const row = matched(parcel, amountINR, byList ? 'tracking' : 'hand');
		if (at >= 0) next[at] = row;
		else next.push(row);
	}
	return next;
}

/** A parcel's row nobody has given a reason: it stands as the charge for that parcel. */
const plainCharge = (row: BillParcelRow): row is BillParcelRow & { shipmentId: string } =>
	!!row.shipmentId && !row.reason;

/** One row whose parcel is charged for again: on another row of its own list (null), or on another bill's. */
export interface RepeatedRow {
	row: number;
	expenseBillId: string | null;
}

/**
 * Audit A-53: a courier may charge for a parcel a second time (a weight difference, its way back), but only with a
 * reason. Of all the rows for one parcel, on this list and on the other bills that stand, one may be without a reason;
 * while two are, each is a repeat and neither counts as matched. `others`: the links of the other bills that stand and
 * list any of these parcels.
 */
export function repeatedRows(link: BillParcels, others: readonly BillParcels[]): RepeatedRow[] {
	if (link.mode !== 'itemised') return [];
	const elsewhere = new Map<string, string>();
	for (const other of others)
		if (other.id !== link.id && other.mode === 'itemised')
			for (const row of other.rows)
				if (plainCharge(row) && !elsewhere.has(row.shipmentId))
					elsewhere.set(row.shipmentId, other.expenseBillId);
	const here = new Map<string, number>();
	for (const row of link.rows) if (plainCharge(row)) here.set(row.shipmentId, (here.get(row.shipmentId) ?? 0) + 1);
	return link.rows.flatMap((row, at) => {
		if (!plainCharge(row)) return [];
		const bill = elsewhere.get(row.shipmentId);
		return bill || (here.get(row.shipmentId) as number) > 1 ? [{ row: at, expenseBillId: bill ?? null }] : [];
	});
}

/**
 * Q4 A: a reason (or none) on the rows of that tracking number that match no parcel, or on the one row named by its
 * place, which may also be a parcel charged for again; null when there is no such row.
 */
export function giveReason(
	rows: readonly BillParcelRow[],
	tracking: string,
	reason: ParcelRowReason | null,
	note: string | null,
	place?: number,
): BillParcelRow[] | null {
	const key = trackingKey(tracking);
	const given = { reason, note: reason === 'other' ? note : null };
	if (place !== undefined) {
		const row = rows[place];
		if (!row || trackingKey(row.trackingNumber) !== key) return null;
		return rows.map((each, at) => (at === place ? { ...each, ...given } : each));
	}
	if (!rows.some((row) => !row.shipmentId && trackingKey(row.trackingNumber) === key)) return null;
	return rows.map((row) => (!row.shipmentId && trackingKey(row.trackingNumber) === key ? { ...row, ...given } : row));
}

const paise = (rupees: number) => Math.round(rupees * 100);

/**
 * What the card says under its rows: how many matched, have a reason or are charged for again without one, and whether
 * they add up to the bill.
 */
export function billParcelTotals(
	match: BillParcels | null,
	billTaxableINR: number,
	repeats: readonly RepeatedRow[] = [],
) {
	const rows = match?.mode === 'itemised' ? match.rows : [];
	const rowsPaise = rows.reduce((sum, row) => sum + paise(row.amountINR), 0);
	const repeated = match?.mode === 'itemised' ? repeats.length : 0;
	const withReason = rows.filter((row) => row.reason).length;
	const matchedRows = rows.filter(plainCharge).length - repeated;
	return {
		rows: rows.length,
		matched: matchedRows,
		withReason,
		repeated,
		open: rows.length - matchedRows - withReason - repeated,
		rowsINR: rowsPaise / 100,
		differenceINR: match?.mode === 'itemised' ? (rowsPaise - paise(billTaxableINR)) / 100 : 0,
	};
}

/** The delivery charge on a tax invoice, before GST and its GST: taxed at the invoice's highest line rate. */
export function invoiceShipping(invoice: Pick<TaxInvoice, 'shippingINR' | 'lines' | 'interState'>): {
	taxableINR: number;
	gstINR: number;
} {
	if (invoice.shippingINR <= 0) return { taxableINR: 0, gstINR: 0 };
	const rate = Math.max(0, ...invoice.lines.map((line) => line.ratePercent));
	const tax = splitTax(invoice.shippingINR, rate, invoice.interState);
	return {
		taxableINR: tax.taxableINR,
		gstINR: (paise(tax.cgstINR) + paise(tax.sgstINR) + paise(tax.igstINR)) / 100,
	};
}

/** The first and last day of a month: `2026-11` → 2026-11-01 to 2026-11-30. */
export function monthRange(month: string): { from: string; to: string } {
	const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
	return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/** A one-sum bill covers a partner's parcels when the courier typed on the parcel names that partner. */
export function sameCourier(courierName: string, supplierName: string): boolean {
	const courier = trackingKey(courierName);
	const supplier = trackingKey(supplierName);
	return !!courier && !!supplier && (courier.includes(supplier) || supplier.includes(courier));
}

/** A tax's three heads in paise. */
const gstPaise = (row: { cgstINR: number; sgstINR: number; igstINR: number }) =>
	paise(row.cgstINR) + paise(row.sgstINR) + paise(row.igstINR);

/**
 * MS1: the delivery a credit or debit note gives back or charges again: its delivery lines (CA B7.3), before GST and
 * the GST on them, in paise. A note with no delivery line comes to nothing.
 */
export function noteDelivery(
	lines: readonly Pick<CreditNoteLine, 'delivery' | 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR'>[],
): { taxablePaise: number; gstPaise: number } {
	let taxable = 0;
	let gst = 0;
	for (const line of lines)
		if (line.delivery) {
			taxable += paise(line.taxableINR);
			gst += gstPaise(line);
		}
	return { taxablePaise: taxable, gstPaise: gst };
}

/**
 * MS1: what a delivery partner's bill came to by a day: its taxable value and GST less its credit notes dated by then
 * (H4). Their debit notes are bills of their own (H4, `againstBillId`), so they count as bills.
 */
export function billNet(
	bill: Pick<ExpenseBill, 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR' | 'creditNotes'>,
	byDay: string,
): { taxablePaise: number; gstPaise: number } {
	let taxable = paise(bill.taxableINR);
	let gst = gstPaise(bill);
	for (const note of bill.creditNotes ?? [])
		if (note.date <= byDay) {
			taxable -= paise(note.taxableINR);
			gst -= gstPaise(note);
		}
	return { taxablePaise: taxable, gstPaise: gst };
}
