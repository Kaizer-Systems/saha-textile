import { z } from 'zod';

import { EnteredINR, Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * Split-charge brief DB1–DB2 and MS1 (approved 30 Nov): a delivery partner's bill linked to our parcels, and the month's
 * shipping charged against what partners billed. Linking only links: the bill's books stay as posted.
 */

/**
 * Q4 A: why a row of the partner's list matches none of our parcels; and, on a parcel already charged for (twice on one
 * list, or on another bill too), what the second charge is for.
 */
export const ParcelRowReason = z.enum([
	'return_to_us',
	'return_pickup',
	'weight_difference',
	'cash_collection',
	'other',
]);
export type ParcelRowReason = z.infer<typeof ParcelRowReason>;

/** A month as the books count it: `2026-11`. */
export const BillMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month_shape' });
export type BillMonth = z.infer<typeof BillMonth>;

/** One row of the partner's list (or a parcel picked by hand), with the parcel it matched or why it matches none. */
export const BillParcelRow = z.object({
	/** As the partner's list writes it; a parcel picked by hand carries its own. */
	trackingNumber: z.string().trim().min(1).max(60),
	/** What the partner charged for it, before GST, as the list says. */
	amountINR: z.number().nonnegative(),
	shipmentId: Id.nullable().default(null),
	orderId: Id.nullable().default(null),
	/** `ST-2611-775359/P1`. */
	parcelNumber: z.string().nullable().default(null),
	sentOn: IsoDate.nullable().default(null),
	/** The delivery charge our invoices put on that parcel, before GST; null when no invoice carries one. */
	chargedINR: z.number().nonnegative().nullable().default(null),
	reason: ParcelRowReason.nullable().default(null),
	note: z.string().trim().max(200).nullable().default(null),
	/** How it was matched: by tracking number from the list, or picked by hand. */
	matchedBy: z.enum(['tracking', 'hand']).nullable().default(null),
});
export type BillParcelRow = z.infer<typeof BillParcelRow>;

/** A bill's link to its parcels: itemised (DB1) or kept as one sum (DB2). One per expense bill. */
export const BillParcels = z.object({
	id: Id,
	expenseBillId: Id,
	supplierId: Id,
	/** The bill date's month: where a one-sum bill counts in full. */
	month: BillMonth,
	mode: z.enum(['itemised', 'one_sum']),
	/** The list it came from: its file name and how many rows it had. */
	source: z
		.object({ fileName: z.string().max(200), rowCount: z.number().int().nonnegative() })
		.nullable()
		.default(null),
	rows: z.array(BillParcelRow).max(5_000).default([]),
	version: z.number().int().nonnegative(),
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable(),
});
export type BillParcels = z.infer<typeof BillParcels>;

/**
 * A row whose parcel is charged for again and nobody has said why: on another row of this list, or on another posted
 * bill (its id, number and the partner's own bill number). Worked out each time the card is read, never stored, so two
 * bills matched at the same moment both show it.
 */
export const BillParcelRepeat = z.object({
	/** The row's place in the link's rows, from 0. */
	row: z.number().int().nonnegative(),
	expenseBillId: Id.nullable(),
	number: z.string().nullable(),
	billNumber: z.string().nullable(),
});
export type BillParcelRepeat = z.infer<typeof BillParcelRepeat>;

/** Which headings of a partner's list hold what, picked once per partner and remembered (DB1). */
export const DeliveryListColumns = z.object({
	supplierId: Id,
	tracking: z.string().trim().min(1).max(80),
	amount: z.string().trim().min(1).max(80),
	updatedAt: IsoDateTime,
});
export type DeliveryListColumns = z.infer<typeof DeliveryListColumns>;

/** What the card shows: the bill, its link, the rows' sums against the bill, and the partner's remembered headings. */
export const BillParcelsView = z.object({
	bill: z.object({
		id: Id,
		number: z.string().nullable(),
		billNumber: z.string(),
		billDate: IsoDate,
		supplierId: Id,
		supplierName: z.string(),
		taxableINR: z.number(),
		gstINR: z.number(),
		/** All of the GST is IGST (a partner in another State): the card says "IGST" rather than "GST". */
		igstINR: z.number(),
		totalINR: z.number(),
		/** DB3: only a partner that delivers our parcels gets the card. */
		deliversParcels: z.boolean(),
	}),
	match: BillParcels.nullable(),
	totals: z.object({
		rows: z.number().int().nonnegative(),
		matched: z.number().int().nonnegative(),
		withReason: z.number().int().nonnegative(),
		/** Its parcel is already charged for, and nobody has said what the second charge is for. */
		repeated: z.number().int().nonnegative(),
		/** Neither matched nor given a reason yet. */
		open: z.number().int().nonnegative(),
		rowsINR: z.number(),
		/** The rows less the bill's taxable value: 0 when they add up. */
		differenceINR: z.number(),
	}),
	repeats: z.array(BillParcelRepeat),
	columns: DeliveryListColumns.nullable(),
});
export type BillParcelsView = z.infer<typeof BillParcelsView>;

/** DB1: the partner's list as read in the browser, with the headings picked for it. */
export const BillParcelsUpload = z.object({
	fileName: z.string().trim().min(1).max(200),
	columns: z.object({ tracking: z.string().trim().min(1).max(80), amount: z.string().trim().min(1).max(80) }),
	rows: z
		.array(z.object({ trackingNumber: z.string().trim().min(1).max(60), amountINR: z.number().nonnegative() }))
		.min(1)
		.max(5_000),
	version: z.number().int().nonnegative().nullable(),
});
export type BillParcelsUpload = z.infer<typeof BillParcelsUpload>;

/** DB1: parcels picked by hand, each with what the bill charged for it. */
export const BillParcelsPick = z.object({
	parcels: z
		.array(z.object({ shipmentId: Id, amountINR: EnteredINR }))
		.min(1)
		.max(500),
	version: z.number().int().nonnegative().nullable(),
});
export type BillParcelsPick = z.infer<typeof BillParcelsPick>;

/**
 * Q4 A: a row that matches no parcel gets a reason (other with a note), or loses it. A parcel charged for again takes
 * its reason on one row, named by its place in the list (`row`), since both rows carry the same tracking number.
 */
export const BillParcelsReason = z
	.object({
		trackingNumber: z.string().trim().min(1).max(60),
		row: z.number().int().nonnegative().optional(),
		reason: ParcelRowReason.nullable(),
		note: z.string().trim().max(200).nullable().default(null),
		version: z.number().int().nonnegative(),
	})
	.refine((write) => write.reason !== 'other' || !!write.note, {
		message: 'parcel_reason_note_needed',
		path: ['note'],
	});
export type BillParcelsReason = z.infer<typeof BillParcelsReason>;

/** DB2: keep the bill as one sum, or (from one sum) go back to matching parcels. */
export const BillParcelsMode = z.object({
	mode: z.enum(['itemised', 'one_sum']),
	version: z.number().int().nonnegative().nullable(),
});
export type BillParcelsMode = z.infer<typeof BillParcelsMode>;

/** "Pick parcels by hand": parcels sent near the bill's month that no bill has covered yet. */
export const BillParcelCandidate = z.object({
	shipmentId: Id,
	orderId: Id,
	parcelNumber: z.string(),
	trackingNumber: z.string(),
	courierName: z.string(),
	sentOn: IsoDate,
	chargedINR: z.number().nonnegative().nullable(),
});
export type BillParcelCandidate = z.infer<typeof BillParcelCandidate>;

/** MS1 · one partner's bill in the month. */
export const ShippingMonthBill = z.object({
	expenseBillId: Id,
	supplierId: Id,
	supplierName: z.string(),
	billNumber: z.string(),
	/**
	 * Before GST: what the bill put on the courier ledgers (tax it can't claim included, a prepaid recharge not), less its
	 * credit notes by the month's end (H4). GST: its claimable input tax, less the same credit notes.
	 */
	taxableINR: z.number(),
	gstINR: z.number(),
	mode: z.enum(['itemised', 'one_sum', 'not_matched']),
	rows: z.number().int().nonnegative(),
	matched: z.number().int().nonnegative(),
	withReason: z.number().int().nonnegative(),
	/** Rows whose parcel is already charged for, with no reason given. */
	repeated: z.number().int().nonnegative(),
});
export type ShippingMonthBill = z.infer<typeof ShippingMonthBill>;

/** MS1 · one parcel: what the customer was charged for delivery and what a partner's bill says. */
export const ShippingMonthParcel = z.object({
	shipmentId: Id.nullable(),
	orderId: Id,
	parcelNumber: z.string(),
	/** Null: not sent yet (a split's extra charge still due). */
	sentOn: IsoDate.nullable(),
	partner: z.string().nullable(),
	chargedINR: z.number().nonnegative().nullable(),
	/** The charge is a split's extra one, and whether it is billed yet. */
	split: z.enum(['billed', 'due']).nullable(),
	/** Every charge for it on posted bills, a second one (a weight difference, its way back) included. */
	onBillINR: z.number().nonnegative().nullable(),
	/** On a bill kept as one sum: covered, with no figure of its own. */
	oneSum: z.boolean(),
});
export type ShippingMonthParcel = z.infer<typeof ShippingMonthParcel>;

/** MS1 · the month: charged to customers against paid to partners, with the GST on each. Reads the books; posts nothing. */
export const ShippingMonthView = z.object({
	month: BillMonth,
	charged: z.object({ taxableINR: z.number(), gstINR: z.number() }),
	paid: z.object({ taxableINR: z.number(), gstINR: z.number() }),
	/** Paid less charged, before GST: what shipping cost us. */
	netINR: z.number(),
	/**
	 * Courier charges in the books on no partner's bill in the table, before GST: kept back from cash-on-delivery payouts,
	 * petty cash, a credit note on an earlier month's bill. Counted in `paid`, so it agrees with the profit and loss.
	 */
	otherINR: z.number().default(0),
	bills: z.array(ShippingMonthBill),
	parcels: z.array(ShippingMonthParcel),
	/** Parcels sent in the month that no bill covers yet. */
	unbilled: z.number().int().nonnegative(),
	/** Q4 A: rows with a reason (no parcel of ours, or a second charge for one), totalled by reason. */
	byReason: z.array(
		z.object({ reason: ParcelRowReason, rows: z.number().int().nonnegative(), amountINR: z.number() }),
	),
});
export type ShippingMonthView = z.infer<typeof ShippingMonthView>;

export const ShippingMonthQuery = z.object({ month: BillMonth });
export type ShippingMonthQuery = z.infer<typeof ShippingMonthQuery>;
