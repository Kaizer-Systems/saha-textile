import { z } from 'zod';

import { TaxRuleEntry } from './accounts-templates';
import { Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * Stock transfers between locations (accounts brief N1–N8; owner-approved D15, D19). A location asks another for
 * stock; the sender approves (the pieces are kept for it), packs them on a checklist and dispatches them with a
 * delivery challan, or a branch invoice to another GSTIN; the receiver counts what arrived on a checklist. The cost
 * layers travel with the pieces, so a transfer never changes what they cost.
 */

export const TransferStatus = z.enum([
	'requested',
	'packing',
	'in_transit',
	'received',
	'received_short',
	'rejected',
	'cancelled',
]);
export type TransferStatus = z.infer<typeof TransferStatus>;

/** A cost layer drawn at dispatch: what the pieces cost and since when. */
export const TransferDrawnLayer = z.object({
	layerId: Id,
	quantity: z.number().int().positive(),
	unitCostINR: z.number().nonnegative(),
	receivedAt: IsoDateTime,
	/** Audit R-04: the GST rate on the bill the pieces came in on, carried to the receiving location's layer. */
	inputTaxRatePct: z.number().min(0).max(100).nullable().optional(),
});
export type TransferDrawnLayer = z.infer<typeof TransferDrawnLayer>;

export const TransferLine = z.object({
	lineId: Id,
	variantId: Id,
	productId: Id,
	sku: z.string(),
	title: z.string(),
	/**
	 * The code the piece is sold under, copied when the transfer is asked for. It follows the product until the transfer
	 * leaves (Dispatch reads it again), then stays as its papers printed it, on purpose. Receive works out the tax on
	 * pieces lost with the code of that moment.
	 */
	hsn: z.string().nullable().default(null),
	soldBy: z.enum(['piece', 'metre']).default('piece'),
	/** Asked for (tenths of a metre for fabric). */
	quantity: z.number().int().positive(),
	/** Ticked or scanned on the stock-out checklist (N5). */
	packed: z.number().int().nonnegative().default(0),
	/** Counted on the stock-in checklist (N6): what arrived, and of it what is damaged. */
	arrived: z.number().int().nonnegative().nullable().default(null),
	damaged: z.number().int().nonnegative().nullable().default(null),
	note: z.string().default(''),
	drawn: z.array(TransferDrawnLayer).default([]),
	/** At cost, once dispatched. */
	valueINR: z.number().nonnegative().nullable().default(null),
	/** The hold the damaged pieces went into at the receiver. */
	holdId: Id.nullable().default(null),
});
export type TransferLine = z.infer<typeof TransferLine>;

export const TransferStep = z.object({
	status: TransferStatus,
	at: IsoDateTime,
	by: Id.nullable(),
	byName: z.string().nullable().default(null),
});
export type TransferStep = z.infer<typeof TransferStep>;

/** The GST rate and the tax one line of a branch invoice was billed at; its HSN, quantity and cost stand on the transfer's line. */
export const BranchInvoiceLineTax = z.object({
	lineId: Id,
	ratePercent: z.number(),
	igstINR: z.number(),
	cgstINR: z.number(),
	sgstINR: z.number(),
});
export type BranchInvoiceLineTax = z.infer<typeof BranchInvoiceLineTax>;

/** A transfer to another GSTIN is a supply at cost (N8): IGST between States, CGST and SGST within one (REQUEST-37). */
export const BranchInvoice = z.object({
	number: z.string(),
	date: IsoDate,
	fromGstin: z.string(),
	toGstin: z.string(),
	taxableINR: z.number(),
	igstINR: z.number(),
	cgstINR: z.number().default(0),
	sgstINR: z.number().default(0),
	totalINR: z.number(),
	/** The one GST rate every line shares (the page prints it beside the tax); null when the lines differ. */
	ratePercent: z.number().nullable().default(null),
	/**
	 * Each line's rate and tax. Copied from the rate list, kept as issued on purpose: written with the totals in the step
	 * that sends the goods, so a rate list corrected afterwards reaches neither a reprint nor a return, and the lines
	 * always add up to the totals. Absent on an invoice made before it was kept, whose lines are worked out again from the
	 * rate list on the invoice's date.
	 */
	lines: z.array(BranchInvoiceLineTax).optional(),
});
export type BranchInvoice = z.infer<typeof BranchInvoice>;

/**
 * One step on a received transfer's claim on the carrier: money the carrier paid (its own receipt, so a claim can be
 * paid in parts), or the rest written off. The voucher's number is copied and kept as issued on purpose: a voucher's
 * number never changes. An entry is never deleted: undone, it stays with the entry that turned its posting round.
 */
export const CarrierClaimEntry = z.object({
	id: Id,
	kind: z.enum(['paid', 'written_off']),
	amountINR: z.number().positive(),
	/** The day the money came in, or the day the rest was written off. */
	on: IsoDate,
	/** The cash or bank ledger the money landed in; null for a write-off. */
	ledgerId: Id.nullable().default(null),
	/** The carrier's payment reference, or why the rest was written off. */
	note: z.string(),
	voucherId: Id,
	voucherNumber: z.string(),
	at: IsoDateTime,
	by: Id.nullable(),
	undone: z
		.object({
			on: IsoDate,
			reason: z.string(),
			voucherId: Id.nullable(),
			voucherNumber: z.string().nullable(),
			at: IsoDateTime,
			by: Id.nullable(),
		})
		.nullable()
		.default(null),
});
export type CarrierClaimEntry = z.infer<typeof CarrierClaimEntry>;

export const StockTransfer = z.object({
	id: Id,
	number: z.string(),
	status: TransferStatus,
	fromLocationId: Id,
	toLocationId: Id,
	lines: z.array(TransferLine).min(1),
	neededBy: IsoDate.nullable().default(null),
	forOrderId: Id.nullable().default(null),
	forOrderNumber: z.string().nullable().default(null),
	note: z.string().default(''),
	/** Two GSTINs are two persons under GST (N8). */
	crossGstin: z.boolean().default(false),
	sealNumber: z.string().default(''),
	boxes: z.number().int().nonnegative().nullable().default(null),
	photoAssetIds: z.array(Id).default([]),
	vehicle: z.string().default(''),
	ewayBillNumber: z.string().nullable().default(null),
	/** E-way bill actions brief EW6B (EB-D6, EB-D7): the portal's "Generated date" and "Valid upto", and its PDF. */
	ewayBillMadeAt: IsoDateTime.nullable().optional(),
	ewayBillValidUntil: IsoDateTime.nullable().optional(),
	ewayBillPdfId: Id.nullable().optional(),
	challanNumber: z.string().nullable().default(null),
	branchInvoice: BranchInvoice.nullable().default(null),
	valueINR: z.number().nonnegative().default(0),
	short: z.enum(['carrier_claim', 'transit_loss']).nullable().default(null),
	/** At cost, what never arrived (revision 6, C1). */
	shortValueINR: z.number().nonnegative().default(0),
	/** What became of the claim on the carrier, oldest first; what is still open is worked out from these. */
	claimEntries: z.array(CarrierClaimEntry).default([]),
	/** Within one GSTIN, the input tax taken back on what was lost on the way (s.17(5)(h)). */
	lostInputTax: z.object({ cgstINR: z.number(), sgstINR: z.number() }).nullable().default(null),
	/** Revision 6, C1: asked for by the receiver, or sent by the sender without being asked. */
	startedBy: z.enum(['receiver', 'sender']).default('receiver'),
	rejectReason: z.string().nullable().default(null),
	/**
	 * Brief "Refunds, fees and draft entries" B7-ED5 (owner, 22 Dec 2026): a dispatched transfer turned round before
	 * anything was received there. `never_left`: Dispatch was pressed by mistake; `returned`: the pieces left and came
	 * back to the sender on `on`. Either way the pieces are back on their own cost layers at the sender, the dispatch
	 * entry is reversed (`voucherId`) and the status is cancelled; the challan keeps its number.
	 */
	undo: z
		.object({
			how: z.enum(['never_left', 'returned']),
			on: IsoDate,
			vehicle: z.string().default(''),
			reason: z.string(),
			at: IsoDateTime,
			by: Id.nullable(),
			voucherId: Id.nullable(),
		})
		.nullable()
		.default(null),
	/**
	 * B7-ED5 Transfer back: the received transfer whose pieces this one sends back, and the other way the transfers that
	 * sent this one's pieces back. Numbers are copies kept as issued on purpose: a transfer's number never changes.
	 */
	backOf: z.object({ id: Id, number: z.string() }).nullable().default(null),
	sentBackBy: z.array(z.object({ id: Id, number: z.string() })).default([]),
	voucherIds: z.array(Id).default([]),
	timeline: z.array(TransferStep).default([]),
	requestedBy: Id.nullable().default(null),
	version: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type StockTransfer = z.infer<typeof StockTransfer>;

/** N2: from which location, how many, by when, for which order. */
export const TransferRequestWrite = z.object({
	fromLocationId: Id,
	toLocationId: Id,
	lines: z
		.array(z.object({ variantId: Id, quantity: z.number().int().positive().max(100_000) }))
		.min(1)
		.max(100),
	neededBy: IsoDate.nullable().default(null),
	forOrderId: Id.nullable().default(null),
	note: z.string().trim().max(500).default(''),
});
export type TransferRequestWrite = z.infer<typeof TransferRequestWrite>;

export const TransferDecisionWrite = z.object({
	approve: z.boolean(),
	reason: z.string().trim().max(300).default(''),
	version: z.number().int().nonnegative(),
});
export type TransferDecisionWrite = z.infer<typeof TransferDecisionWrite>;

/** N5: the checklist as packed so far, and what goes with it. */
export const TransferPackWrite = z.object({
	lines: z.array(z.object({ lineId: Id, packed: z.number().int().nonnegative() })),
	sealNumber: z.string().trim().max(40).default(''),
	boxes: z.number().int().nonnegative().max(999).nullable().default(null),
	photoAssetIds: z.array(Id).max(10).default([]),
	vehicle: z.string().trim().max(80).default(''),
	ewayBillNumber: z
		.string()
		.trim()
		.regex(/^(\d{12}|\d{14})?$/, { message: 'eway_bill_shape' })
		.default(''),
	/** EW6B: the e-way bill's two dates as the portal shows them, and the portal's PDF from the file manager. */
	ewayBillMadeAt: IsoDateTime.nullable().optional(),
	ewayBillValidUntil: IsoDateTime.nullable().optional(),
	ewayBillPdfId: Id.nullable().optional(),
	version: z.number().int().nonnegative(),
	/** Save the checklist and dispatch in one go. */
	dispatch: z.boolean().default(false),
});
export type TransferPackWrite = z.infer<typeof TransferPackWrite>;

/**
 * E-way bill actions brief EW6C (EB-D8, EB-D9, approved 1 Dec): a new e-way bill for goods already on their way with
 * none (its last one cancelled), as packing takes it: the number, the portal's two dates, the vehicle and its PDF.
 */
export const TransferEWayBillWrite = z.object({
	ewayBillNumber: z
		.string()
		.trim()
		.regex(/^(\d{12}|\d{14})$/, { message: 'eway_bill_shape' }),
	ewayBillMadeAt: IsoDateTime,
	ewayBillValidUntil: IsoDateTime,
	ewayBillPdfId: Id.nullable().optional(),
	/** As carried now; empty keeps the transfer's. */
	vehicle: z.string().trim().max(80).default(''),
	version: z.number().int().nonnegative(),
});
export type TransferEWayBillWrite = z.infer<typeof TransferEWayBillWrite>;

/** N6: what arrived of each line and how much of it is damaged; what is short becomes a claim or a loss. */
export const TransferReceiveWrite = z.object({
	lines: z.array(
		z.object({
			lineId: Id,
			arrived: z.number().int().nonnegative(),
			damaged: z.number().int().nonnegative().default(0),
			note: z.string().trim().max(200).default(''),
		}),
	),
	short: z.enum(['carrier_claim', 'transit_loss']).default('carrier_claim'),
	version: z.number().int().nonnegative(),
});
export type TransferReceiveWrite = z.infer<typeof TransferReceiveWrite>;

/** "Carrier paid": part or all of the claim still open, on the day the money came in, and where it landed. */
export const TransferClaimPaidWrite = z.object({
	amountINR: z.number().positive(),
	receivedOn: IsoDate,
	/** A bank or cash ledger. */
	ledgerId: Id,
	/** The carrier's payment reference: a UTR, a cheque number, a claim number. */
	reference: z.string().trim().min(4).max(60),
	version: z.number().int().nonnegative(),
	/**
	 * A-21, A-22: the first open day the person accepted ("Book it on <day>?") when the money came in a month shut for
	 * stock. The claim keeps the day it came; only its entry in the books takes this one. Left out, a shut month refuses it
	 * with the day to offer.
	 */
	bookOn: IsoDate.nullable().optional(),
});
export type TransferClaimPaidWrite = z.infer<typeof TransferClaimPaidWrite>;

/** "Write off the rest" of the claim, and undoing one step on it: why, and the transfer as it was read. */
export const TransferClaimReasonWrite = z.object({
	reason: z.string().trim().min(3).max(500),
	version: z.number().int().nonnegative(),
});
export type TransferClaimReasonWrite = z.infer<typeof TransferClaimReasonWrite>;

export const TransferCancelWrite = z.object({
	reason: z.string().trim().min(3).max(300),
	version: z.number().int().nonnegative(),
});
export type TransferCancelWrite = z.infer<typeof TransferCancelWrite>;

/**
 * B7-ED5: cancel a transfer in transit. `never_left`: Dispatch was pressed by mistake, undone today; `returned`: it came
 * back to the sender without being received, on `on` (from the day it left to today) and by `vehicle`.
 */
export const TransferUndoWrite = z.object({
	how: z.enum(['never_left', 'returned']),
	on: IsoDate.nullable().default(null),
	vehicle: z.string().trim().max(80).default(''),
	reason: z.string().trim().min(3).max(300),
	version: z.number().int().nonnegative(),
});
export type TransferUndoWrite = z.infer<typeof TransferUndoWrite>;

export const TransferUndoChecksQuery = z.object({ on: IsoDate.optional() });
export type TransferUndoChecksQuery = z.infer<typeof TransferUndoChecksQuery>;

/**
 * B7-ED5: what the cancel pop-up checks on a transfer in transit, for the day the books would date it (`on`). Refused
 * when anything was received, when it went on a branch invoice to another GSTIN (its undo needs a credit note against
 * that invoice), while its e-way bill is live (cancel it first) or once it is past cancelling, or with the books for
 * the day locked.
 */
export const TransferUndoChecks = z.object({
	on: IsoDate,
	/** The day it left: "Return to sender" is dated from it to today. */
	leftOn: IsoDate,
	received: z.boolean(),
	crossGstin: z.boolean(),
	/** none: no live e-way bill (never one, or cancelled since); live: cancel it first, by `ewayCancelUntil`; too_old. */
	eway: z.enum(['none', 'live', 'too_old']),
	ewayCancelUntil: IsoDateTime.nullable(),
	booksOpen: z.boolean(),
	/** The dispatch entry the undo reverses, by its number. */
	dispatchEntry: z.string().nullable(),
	allowed: z.boolean(),
});
export type TransferUndoChecks = z.infer<typeof TransferUndoChecks>;

/**
 * B7-ED5 Transfer back: a new transfer the other way through Send stock, with the received transfer's pieces, each no
 * more than came there (less what was sent back already) and is free there now.
 */
export const TransferBackWrite = z.object({
	lines: z
		.array(z.object({ lineId: Id, quantity: z.number().int().nonnegative().max(100_000) }))
		.min(1)
		.max(100),
	note: z.string().trim().max(500).default(''),
});
export type TransferBackWrite = z.infer<typeof TransferBackWrite>;

export const TRANSFER_CHIPS = ['all', 'requested', 'packing', 'in_transit', 'received_short'] as const;
export const TransferChip = z.enum(TRANSFER_CHIPS);
export type TransferChip = z.infer<typeof TransferChip>;

export const TransferListQuery = z.object({
	from: IsoDate,
	to: IsoDate,
	chip: TransferChip.default('all'),
	search: z.string().trim().max(80).default(''),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type TransferListQuery = z.infer<typeof TransferListQuery>;

/** N3: a transfer as the list shows it. */
export const TransferRow = StockTransfer.extend({
	fromName: z.string(),
	toName: z.string(),
	pieces: z.number().int().nonnegative(),
	/**
	 * The claim on the carrier, once received with one: what it was, what the carrier paid, what was written off and what
	 * is still open. Worked out from the transfer each time it is read, never kept.
	 */
	carrierClaim: z
		.object({
			amountINR: z.number().nonnegative(),
			paidINR: z.number().nonnegative(),
			writtenOffINR: z.number().nonnegative(),
			openINR: z.number().nonnegative(),
		})
		.nullable()
		.default(null),
});
export type TransferRow = z.infer<typeof TransferRow>;

export const TransferList = z.object({
	items: z.array(TransferRow),
	total: z.number().int().nonnegative(),
	counts: z.record(TransferChip, z.number().int().nonnegative()),
});
export type TransferList = z.infer<typeof TransferList>;

/** N4–N6: a transfer with what the person may do with it now. */
export const TransferView = TransferRow.extend({
	may: z.object({
		decide: z.boolean(),
		pack: z.boolean(),
		receive: z.boolean(),
		cancel: z.boolean(),
		/** EW6C: enter a new e-way bill for goods on their way with none. */
		ewayBill: z.boolean().optional(),
		/** B7-ED5: cancel it in transit (the pop-up checks whether it may go now) and send it back once received. */
		undo: z.boolean().optional(),
		back: z.boolean().optional(),
		/** At the receiver, by someone who posts to the books: Carrier paid, Write off the rest, and undoing each. */
		claim: z.boolean().optional(),
	}),
	/**
	 * B7-ED5, with `may.back`: what Transfer back offers: the route the new transfer takes (as Send stock words it), the
	 * number it would take, and per line what came there, what is free there now, the most that can go back, and the
	 * receiver's open cost layers up to it (oldest first) so the pop-up prices what is typed as Dispatch would. To another
	 * GSTIN also each piece's HSN today and the rates in force for them (RS-HSN-RATES), so what is typed is judged against
	 * the e-way bill limit with its tax; on a challan there are none.
	 */
	back: z
		.object({
			route: z.enum(['challan', 'cgst_sgst', 'igst']),
			nextNumber: z.string(),
			rates: z.array(TaxRuleEntry),
			lines: z.array(
				z.object({
					lineId: Id,
					hsn: z.string().nullable(),
					received: z.number().int().nonnegative(),
					free: z.number().int(),
					most: z.number().int().nonnegative(),
					layers: z.array(z.object({ quantity: z.number().int().positive(), unitCostINR: z.number() })),
				}),
			),
		})
		.optional(),
	/** N5: Rule 138's limit for this transfer's movement today (RS-GST, by its two States): goods above it need an e-way bill; null: none in force. */
	ewayBillFromINR: z.number().nullable(),
	/**
	 * Whether its consignment is above that limit, as Dispatch judges it: what it would come to if it left now, or what its
	 * papers came to once it has left. Pages read this and never compare the two figures themselves.
	 */
	ewayBillNeeded: z.boolean(),
	/** The moment it was read, by the API's clock: whether its e-way bill has ended is judged by this, not by a computer's. */
	asOf: IsoDateTime,
	/** What the pieces would cost if dispatched now, from the sender's cost layers. */
	estimatedValueINR: z.number(),
	/**
	 * Before Dispatch: the value its e-way bill is judged on, as Dispatch judges it (at cost on a challan, with its tax on
	 * a branch invoice). Absent once dispatched.
	 */
	ewayValueINR: z.number().optional(),
	/** B7-ED5, once turned round: the dispatch entry's number and the number of the entry that reversed it. */
	entries: z.object({ dispatch: z.string().nullable(), undo: z.string().nullable() }).optional(),
});
export type TransferView = z.infer<typeof TransferView>;

export const LocationStockQuery = z.object({
	search: z.string().trim().max(80).default(''),
	/** The stock list's own filters: low or out of stock across the business. */
	chip: z.enum(['all', 'low', 'out']).default('all'),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type LocationStockQuery = z.infer<typeof LocationStockQuery>;

/** N1: each item's stock at each location, what is in transit, and the total. */
export const LocationStockView = z.object({
	here: Id.nullable(),
	/** Each location's State and GST registration: Send stock tells the challan, CGST + SGST and IGST paths apart. */
	locations: z.array(
		z.object({
			id: Id,
			name: z.string(),
			stateCode: z.string().default(''),
			gstRegistrationId: Id.nullable().default(null),
			/** Part 7 (locations brief §8b): a store, else a warehouse (the request review names which). */
			store: z.boolean().default(false),
		}),
	),
	/** The locations this person works at: Send stock sends from one of them (revision 6, C1). */
	reach: z.array(Id).default([]),
	/** Rule 138's general limit today (RS-GST); null: no limit in force. */
	ewayBillFromINR: z.number().nonnegative().nullable().default(null),
	items: z.array(
		z.object({
			variantId: Id,
			productId: Id,
			sku: z.string(),
			title: z.string(),
			soldBy: z.enum(['piece', 'metre']),
			/** On hand and free to sell (on hand less held and kept for orders) at each location. */
			byLocation: z.record(z.string(), z.object({ onHand: z.number(), free: z.number() })),
			inTransit: z.number(),
			total: z.number(),
		}),
	),
	total: z.number().int().nonnegative(),
});
export type LocationStockView = z.infer<typeof LocationStockView>;
