import type {
	BillParcelRow,
	BillParcelsView,
	CreditNoteLine,
	ExpenseBill,
	KeptParcelRow,
	Shipment,
	TaxInvoice,
} from '@saha-textile/contracts';

import { monthEnd } from '../days/days';
import type { ParcelCharge, ParcelSums, PlainParcelRow } from '../ports/index';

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

/** A parcel with the delivery charge our issued invoice put on it. `invoices`: those of any of the parcels at hand. */
export function parcelFact(
	parcel: Pick<Shipment, 'id' | 'orderId' | 'number' | 'trackingNumber' | 'shippedOn'>,
	invoices: readonly Pick<TaxInvoice, 'shipmentId' | 'status' | 'shippingINR' | 'lines' | 'interState'>[],
): ParcelFact {
	const invoice = invoices.find(({ shipmentId, status }) => shipmentId === parcel.id && status === 'issued');
	return {
		shipmentId: parcel.id,
		orderId: parcel.orderId,
		parcelNumber: parcel.number,
		trackingNumber: parcel.trackingNumber,
		sentOn: parcel.shippedOn,
		chargedINR: invoice ? invoiceShipping(invoice).taxableINR : null,
	};
}

/** A tracking number as lists write it: case, spaces, dashes and a spreadsheet's leading apostrophe don't count. */
export function trackingKey(tracking: string): string {
	return tracking.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const paise = (rupees: number) => Math.round(rupees * 100);
const rupees = (amount: number | null) => (amount === null ? null : amount / 100);

/**
 * What a row keeps of the parcel it is matched to. The parcel's number, its day and what its invoice charged stay as they
 * were when the row was matched, on purpose: the bill is judged by them.
 */
export const ofParcel = (parcel: ParcelFact | null) => ({
	shipmentId: parcel?.shipmentId ?? null,
	orderId: parcel?.orderId ?? null,
	parcelNumber: parcel?.parcelNumber ?? null,
	sentOn: parcel?.sentOn ?? null,
	chargedPaise: parcel && parcel.chargedINR !== null ? paise(parcel.chargedINR) : null,
});

/** A row as the card shows it. */
export const shownParcelRow = (row: KeptParcelRow): BillParcelRow => ({
	id: row.id,
	trackingNumber: row.trackingNumber,
	amountINR: rupees(row.amountPaise),
	shipmentId: row.shipmentId,
	orderId: row.orderId,
	parcelNumber: row.parcelNumber,
	sentOn: row.sentOn,
	chargedINR: rupees(row.chargedPaise),
	reason: row.reason,
	note: row.note,
	matchedBy: row.matchedBy,
});

/**
 * Parcels picked by hand as rows of the bill. `standing`: the first row the bill has for each of them already. Such a row
 * takes the new amount and stands plain again; the others are new rows after all that stand.
 */
export function pickedRows(
	expenseBillId: string,
	standing: readonly KeptParcelRow[],
	picked: readonly { parcel: ParcelFact; amountINR: number }[],
	now: Date,
): { changed: KeptParcelRow[]; added: KeptParcelRow[] } {
	const rowOf = new Map(standing.map((row) => [row.shipmentId, row]));
	const changed: KeptParcelRow[] = [];
	const added: KeptParcelRow[] = [];
	// A parcel named twice in one save counts with what was said last.
	const once = new Map(picked.map((one) => [one.parcel.shipmentId, one]));
	for (const [at, { parcel, amountINR }] of [...once.values()].entries()) {
		const before = rowOf.get(parcel.shipmentId);
		const charged = { ...ofParcel(parcel), amountPaise: paise(amountINR), reason: null, note: null };
		if (before) changed.push({ ...before, ...charged });
		else
			added.push({
				...charged,
				id: `${expenseBillId}:${parcel.shipmentId}`,
				expenseBillId,
				listId: null,
				place: now.getTime() + at,
				key: trackingKey(parcel.trackingNumber) || null,
				time: 1,
				trackingNumber: parcel.trackingNumber,
				matchedBy: 'hand',
			});
	}
	return { changed, added };
}

/** One row whose parcel is charged for again: on another row of its own bill (null), or on another bill. */
export interface RepeatedRow {
	row: string;
	expenseBillId: string | null;
}

/**
 * Audit A-53: a courier may charge for a parcel a second time (a weight difference, its way back), but only with a
 * reason. Of all the rows for one parcel, on this bill and on the others that stand, one may be without a reason; while
 * two are, each is a repeat and neither counts as matched. `rows`: matched rows of this bill without a reason; `charges`:
 * what the bills that stand charged for their parcels, in the order they are to be named in.
 */
export function repeatedRows(
	rows: readonly Omit<PlainParcelRow, 'place'>[],
	charges: readonly Omit<ParcelCharge, 'supplierId' | 'paise'>[],
	expenseBillId: string,
): RepeatedRow[] {
	const here = new Set<string>();
	const elsewhere = new Map<string, string>();
	for (const charge of charges) {
		if (charge.expenseBillId === expenseBillId) {
			if (charge.plain > 1) here.add(charge.shipmentId);
		} else if (charge.plain && !elsewhere.has(charge.shipmentId))
			elsewhere.set(charge.shipmentId, charge.expenseBillId);
	}
	return rows.flatMap(({ id, shipmentId }) => {
		const bill = elsewhere.get(shipmentId);
		return bill || here.has(shipmentId) ? [{ row: id, expenseBillId: bill ?? null }] : [];
	});
}

/**
 * What the card says under its rows: how many matched, have a reason or are charged for again without one, and whether
 * they add up to the bill. `sums`: null for a bill that is kept as one sum or not matched yet.
 */
export function billParcelTotals(
	sums: ParcelSums | null,
	billTaxableINR: number,
	repeated: number,
): BillParcelsView['totals'] {
	if (!sums) return { rows: 0, matched: 0, withReason: 0, repeated: 0, open: 0, rowsINR: 0, differenceINR: 0 };
	const withReason = sums.reasons.reduce((sum, { rows }) => sum + rows, 0);
	const rowsPaise = Number(sums.paise);
	return {
		rows: sums.rows,
		matched: sums.plain - repeated,
		withReason,
		repeated,
		open: sums.rows - sums.plain - withReason,
		rowsINR: rowsPaise / 100,
		differenceINR: (rowsPaise - paise(billTaxableINR)) / 100,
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
	return { from: `${month}-01`, to: monthEnd(month) };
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
