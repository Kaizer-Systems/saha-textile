import { z } from 'zod';

import { EnteredINR, Id, IsoDateTime, SignedEnteredINR } from './common';
import { FileImportStart, FileImportView } from './file-imports';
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

/**
 * One row of the partner's list (or a parcel picked by hand), with the parcel it matched or why it matches none. Each is a
 * record of its own, so a bill takes a list of any length.
 */
export const BillParcelRow = z.object({
	id: Id,
	/** As the partner's list writes it, however long, and empty where it has none; a parcel picked by hand carries its own. */
	trackingNumber: z.string(),
	/** What the partner charged for it before GST, below nil where something was given back; null where the list can't be read. */
	amountINR: SignedEnteredINR.nullable(),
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

/** One row as it is kept: what the card shows of it, and what it is found by. */
export const KeptParcelRow = BillParcelRow.omit({ amountINR: true, chargedINR: true }).extend({
	expenseBillId: Id,
	/** The list it came with, which is the id of its import; null for a parcel picked by hand. */
	listId: Id.nullable(),
	/** Its row in the list. A parcel picked by hand has the moment it was picked: it stands after them all. */
	place: z.number().int().positive(),
	/** Its tracking number as numbers are compared; null where the list has none. */
	key: z.string().min(1).nullable(),
	/** Whether it is the first, the second … row of that number in its list: a reason given to the second stays there. */
	time: z.number().int().positive(),
	amountPaise: z.number().int().nullable(),
	chargedPaise: z.number().int().nullable(),
});
export type KeptParcelRow = z.infer<typeof KeptParcelRow>;

/** A bill's link to its parcels: itemised (DB1) or kept as one sum (DB2). One per expense bill. */
export const BillParcels = z.object({
	id: Id,
	expenseBillId: Id,
	supplierId: Id,
	/** The bill date's month: where a one-sum bill counts in full. */
	month: BillMonth,
	mode: z.enum(['itemised', 'one_sum']),
	/** Which of the lists brought in for the bill counts: the id of its import. Null where only parcels picked by hand do. */
	listId: Id.nullable().default(null),
	/** That list: its file name and how many rows it had. */
	source: z
		.object({ fileName: z.string().max(255), rowCount: z.number().int().nonnegative() })
		.nullable()
		.default(null),
	/** Grows with every change of the link or of one of its rows. */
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
	/** The row's id. */
	row: Id,
	expenseBillId: Id.nullable(),
	number: z.string().nullable(),
	billNumber: z.string().nullable(),
});
export type BillParcelRepeat = z.infer<typeof BillParcelRepeat>;

/** Which headings of a partner's list hold what, picked once per partner and remembered (DB1). */
export const DeliveryListColumns = z.object({
	supplierId: Id,
	tracking: z.string().min(1),
	amount: z.string().min(1),
	updatedAt: IsoDateTime,
});
export type DeliveryListColumns = z.infer<typeof DeliveryListColumns>;

export const BILL_PARCELS_PAGE = 50;
export const BillParcelsQuery = z.object({ page: z.coerce.number().int().positive().default(1) });
export type BillParcelsQuery = z.infer<typeof BillParcelsQuery>;

/**
 * What the card shows: the bill, its link, one page of its rows, what all of them add up to against the bill, the partner's
 * remembered headings, and the list that is being brought in for it.
 */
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
	/** 50 a page, the list's in its own order and then the parcels picked by hand; `totals.rows` is how many there are. */
	rows: z.array(BillParcelRow),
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
	/** Of the rows on this page. */
	repeats: z.array(BillParcelRepeat),
	columns: DeliveryListColumns.nullable(),
	importing: FileImportView.nullable(),
});
export type BillParcelsView = z.infer<typeof BillParcelsView>;

/** DB1: the partner's list, a file of any length, before its first part is sent. */
export const BillParcelsImport = FileImportStart;
export type BillParcelsImport = z.infer<typeof BillParcelsImport>;

/** DB1: what a person says to a marked row of the list: the amount it is to count with. */
export const ParcelRowAnswer = z.strictObject({ amountINR: SignedEnteredINR });
export type ParcelRowAnswer = z.infer<typeof ParcelRowAnswer>;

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
 * Q4 A: a row that matches no parcel gets a reason (other with a note), or loses it; so do the other rows of its tracking
 * number that match none. A parcel charged for again takes its reason on the one row named.
 */
export const BillParcelsReason = z
	.object({
		row: Id,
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
