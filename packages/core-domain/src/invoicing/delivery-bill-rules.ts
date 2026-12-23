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
 * number, parcels picked by hand, reasons for rows that match none, and the sums the card and the month page show.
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
	const listed = rows.map((row): BillParcelRow => {
		const key = trackingKey(row.trackingNumber);
		const parcel = byKey.get(key);
		if (parcel) return matched(parcel, row.amountINR, 'tracking');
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

/** Q4 A: a reason (or none) on the rows of that tracking number that match no parcel; null when there is none such. */
export function giveReason(
	rows: readonly BillParcelRow[],
	tracking: string,
	reason: ParcelRowReason | null,
	note: string | null,
): BillParcelRow[] | null {
	const key = trackingKey(tracking);
	if (!rows.some((row) => !row.shipmentId && trackingKey(row.trackingNumber) === key)) return null;
	return rows.map((row) =>
		!row.shipmentId && trackingKey(row.trackingNumber) === key
			? { ...row, reason, note: reason === 'other' ? note : null }
			: row,
	);
}

const paise = (rupees: number) => Math.round(rupees * 100);

/** What the card says under its rows: how many matched or have a reason, and whether they add up to the bill. */
export function billParcelTotals(match: BillParcels | null, billTaxableINR: number) {
	const rows = match?.mode === 'itemised' ? match.rows : [];
	const rowsPaise = rows.reduce((sum, row) => sum + paise(row.amountINR), 0);
	const matchedRows = rows.filter((row) => row.shipmentId).length;
	const withReason = rows.filter((row) => !row.shipmentId && row.reason).length;
	return {
		rows: rows.length,
		matched: matchedRows,
		withReason,
		open: rows.length - matchedRows - withReason,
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
