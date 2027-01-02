import { z } from 'zod';

import { EnteredINR, Id, IsoDateTime, PriceINR } from './common';
import { PaymentGateway } from './order';
import { ParcelPiece, PaymentMethod, ShipmentStatus } from './order-payment';
import { GiftCardRefundLot } from './gift-cards';
import { IsoDate } from './purchasing';
import { RefundPaymentWays, RefundWayPlan } from './refund-ways';
import { InvoiceAddress, PaperPayment, TaxInvoiceLine, TaxInvoiceParty } from './tax-invoice';
import { BuyerAsked, BuyerAskedWrite } from './wallet';

/**
 * Returns, credit notes and debit notes (accounts brief B1–B11, decisions D4, D9; owner-approved 2026-11-23). A return
 * changes nothing in stock or the books until its pieces are back and checked; the credit note does that when issued.
 * A credit note quotes one invoice and takes its lines and tax from that invoice, never from today's product.
 */

export const ReturnReason = z.enum([
	'damaged_on_arrival',
	'wrong_item',
	'not_as_described',
	'size_or_fit',
	'changed_mind',
	'other',
]);
export type ReturnReason = z.infer<typeof ReturnReason>;

/** The reasons that are the shop's or the courier's doing, never the buyer's choice. */
export const FaultReturnReason = ReturnReason.extract(['damaged_on_arrival', 'wrong_item', 'not_as_described']);
export type FaultReturnReason = z.infer<typeof FaultReturnReason>;

/** How the pieces come back: our pickup (Shiprocket, once connected) or the customer sends them. */
export const ReturnHow = z.enum(['pickup', 'customer_sends']);
export type ReturnHow = z.infer<typeof ReturnHow>;

/**
 * Where the money goes: back to the original payment, a bank transfer, kept on the customer's account, or the customer's
 * shop wallet because the buyer asked (owner, 7 Dec 2026; the request is kept in `buyerAsked`).
 */
export const RefundTo = z.enum(['original_payment', 'bank_transfer', 'customer_account', 'wallet']);
export type RefundTo = z.infer<typeof RefundTo>;

/** What happens to a returned piece once checked (B3). */
export const ReturnOutcome = z.enum(['restock', 'damaged', 'write_off']);
export type ReturnOutcome = z.infer<typeof ReturnOutcome>;

export const ReturnStatus = z.enum([
	'asked',
	'pickup_booked',
	'received',
	'checked',
	'credit_note',
	'refunded',
	'cancelled',
]);
export type ReturnStatus = z.infer<typeof ReturnStatus>;

export const ReturnLine = z.object({
	lineId: z.string(),
	sku: z.string(),
	title: z.string(),
	quantity: z.number().int().positive(),
	/** Pieces, or fabric by the metre (MTR) counted in tenths of a metre, as the invoice line counts it. */
	unit: z.enum(['PCS', 'MTR']).default('PCS'),
	/** What the buyer paid a piece (or a tenth of a metre), tax included, as on the invoice. */
	unitPriceINR: z.number().nonnegative(),
	outcome: ReturnOutcome.nullable().default(null),
	note: z.string().trim().max(300).default(''),
});
export type ReturnLine = z.infer<typeof ReturnLine>;

export const OrderReturn = z.object({
	id: Id,
	/** The order's child number: ST-2611-482190/R1. */
	number: z.string().min(1),
	orderId: Id,
	orderNumber: z.string(),
	invoiceId: Id,
	invoiceNumber: z.string(),
	status: ReturnStatus,
	timeline: z.array(z.object({ status: ReturnStatus, at: IsoDateTime, by: Id.nullable() })).default([]),
	lines: z.array(ReturnLine).min(1),
	reason: ReturnReason,
	how: ReturnHow,
	refundTo: RefundTo,
	/** Refund to the wallet: how the buyer asked and their words, as staff recorded them (owner, 7 Dec 2026). */
	buyerAsked: BuyerAsked.nullable().default(null),
	/** What Start a return picked for each payment (19 Dec 2026); its credit note's Refund now opens with them. */
	refundWays: z.array(RefundWayPlan).optional(),
	note: z.string().trim().max(500).default(''),
	creditNoteId: Id.nullable().default(null),
	/** OD11 Q3: the parcel it was asked from, so its pieces leave that parcel's window (older rows: null). */
	shipmentId: Id.nullable().default(null),
	/**
	 * A-73: where the pieces arrived, when that isn't the place the order was sent from: a store of the same GST
	 * registration the buyer handed them in at. Left out: the invoice's own location.
	 */
	receivedAtLocationId: Id.optional(),
	createdAt: IsoDateTime,
	createdBy: Id.nullable().default(null),
	updatedAt: IsoDateTime,
});
export type OrderReturn = z.infer<typeof OrderReturn>;

export const ReturnStart = z.object({
	lines: z.array(z.object({ lineId: z.string(), quantity: z.number().int().nonnegative() })).min(1),
	reason: ReturnReason,
	how: ReturnHow,
	refundTo: RefundTo,
	/** Needed for `refundTo: 'wallet'` (refused `refund_wallet_needs_buyer_request` without); ignored otherwise. */
	buyerAsked: BuyerAskedWrite.nullable().default(null),
	/**
	 * The refund table's pick for each payment (brief "Refunds, fees and draft entries" §1): its own way, a bank transfer,
	 * cash, or the wallet because the buyer asked (then `refundTo` is `wallet` with `buyerAsked`). Kept for Refund now.
	 */
	refundWays: z.array(RefundWayPlan).max(50).optional(),
	note: z.string().trim().max(500).default(''),
	/** OD11 Q3: a return from one parcel of a split order; its window counts from that parcel's delivery day. */
	shipmentId: Id.nullable().default(null),
});
export type ReturnStart = z.infer<typeof ReturnStart>;

/**
 * Pickup booked or Received, one step at a time; or (A-78, audit 12 Dec 2026) withdrawn, with the reason, while the
 * return has no credit note: a return raised by mistake, or one with nothing left to credit, frees its pieces.
 */
export const ReturnStep = z.discriminatedUnion('to', [
	z.object({ to: z.literal('pickup_booked') }),
	/** `atLocationId` (A-73): the store the pieces were handed in at; left out, the place the order was sent from. */
	z.object({ to: z.literal('received'), atLocationId: Id.optional() }),
	z.object({ to: z.literal('cancelled'), reason: z.string().trim().min(3).max(300) }),
]);
export type ReturnStep = z.infer<typeof ReturnStep>;

export const ReturnCheck = z.object({
	lines: z.array(
		z.object({ lineId: z.string(), outcome: ReturnOutcome, note: z.string().trim().max(300).default('') }),
	),
});
export type ReturnCheck = z.infer<typeof ReturnCheck>;

/**
 * Goods returned, a price agreed lower after the sale (no goods back), a parcel the courier brought back, or a parcel
 * the courier lost or damaged on the way (CA D14, D14.2): refunded in full, the pieces written off or held as damaged.
 */
/**
 * `not_sent` (OS-03, OS-04; audit verdict, 23 Dec 2026): pieces on a tax invoice that were cancelled before any parcel
 * took them. The goods never left, so the note is issued in the cancel's own step and the pieces go back into stock at
 * the cost the invoice recorded; when nothing of the invoice has left at all, its delivery charge is credited in full.
 */
export const CreditNoteKind = z.enum([
	'goods_returned',
	'price_adjustment',
	'undelivered',
	'lost_in_transit',
	'not_sent',
]);
export type CreditNoteKind = z.infer<typeof CreditNoteKind>;

export const CreditNoteStatus = z.enum(['draft', 'issued', 'cancelled']);
export type CreditNoteStatus = z.infer<typeof CreditNoteStatus>;

export const CreditNoteLine = TaxInvoiceLine.extend({
	/** For returned goods: where the piece went; null for a price adjustment or the delivery line. */
	outcome: ReturnOutcome.nullable().default(null),
	/** The piece's cost, to put it back in stock at what it cost (FIFO layer). */
	unitCostINR: z.number().nonnegative().nullable().default(null),
	/** The cost layer the pieces went back into on Issue, so a cancel or debit note takes them out of it again. */
	layerId: Id.nullable().default(null),
	/** The hold a damaged piece went into on Issue, closed again when the note is undone. */
	holdId: Id.nullable().default(null),
	/** The delivery share line (CA B7.3): ₹0 until the CA answers. */
	delivery: z.boolean().default(false),
	note: z.string().default(''),
	/**
	 * NA-30 (audit verdict, 23 Dec 2026): on a price-adjustment note for pieces invoiced and then cancelled before they
	 * left, how many of the line's pieces it cancelled. They count as pieces gone, so a later return of a delivered piece
	 * is credited from the pieces still out and is never offered a cancelled one. Absent on every other line.
	 */
	piecesCancelled: z.number().int().positive().optional(),
	/**
	 * On a price-adjustment note for a fault of ours: how many of the line's pieces were refunded in full while the buyer
	 * keeps them. They count as pieces gone for the money, so no later note or return gives them back a second time; stock
	 * does not move. Absent on every other line.
	 */
	piecesKept: z.number().int().positive().optional(),
});
export type CreditNoteLine = z.infer<typeof CreditNoteLine>;

/** One payment's part of a credit note's refund: how it went, how much, and its voucher. */
export const CreditNoteRefundPart = z.object({
	paymentId: Id,
	how: z.enum(['gateway', 'card_machine', 'upi', 'bank_transfer', 'cash', 'wallet']),
	amountINR: z.number().positive(),
	/** A gateway refund: the money in the payment's own currency (FX8); null for the others. */
	currency: z.string().length(3).nullable().default(null),
	amount: z.number().nonnegative().nullable().default(null),
	/** Our gateway refund reference, the UTR, receipt or note typed in, or the machine's refund reference. */
	reference: z.string().min(1),
	/** The cash or bank ledger it was paid from, or the card machine's clearing; null for a gateway or the wallet. */
	ledgerId: Id.nullable().default(null),
	voucherId: Id,
});
export type CreditNoteRefundPart = z.infer<typeof CreditNoteRefundPart>;

/**
 * A credit note refund's claim on one payment: how much, and, for a part sent through the payment's gateway, our own
 * refund reference there (and the gateway's reference of the payment), so the gateway can be asked what became of it.
 */
export const CreditNoteRefundClaim = z.object({
	paymentId: Id,
	paise: z.number().int().positive(),
	gatewayReference: z.string().nullable().default(null),
	/**
	 * What the gateway is asked for, in the payment's own currency (FX8, minor units); left out for a part that goes
	 * through no gateway. Kept with the claim, so a refund gone on with asks for the same amount, and the next refund
	 * of the payment knows what is left of it.
	 */
	amountMinor: z.number().int().positive().optional(),
});
export type CreditNoteRefundClaim = z.infer<typeof CreditNoteRefundClaim>;

/**
 * The ways a credit note's money can really go back: through a gateway or card machine, by UPI, bank transfer or cash
 * from our own ledgers, to the shop wallet or the gift cards it came from, by staff inside PayPal (`paypal`), taken by a
 * lost dispute (`dispute`), set off against the business account's other invoices (`set_off`), or kept on the business
 * buyer's own account (`account`).
 */
export const CreditNoteBackWay = z.enum([
	'gateway',
	'card_machine',
	'upi',
	'bank_transfer',
	'cash',
	'wallet',
	'gift_card',
	'paypal',
	'dispute',
	'set_off',
	'account',
]);
export type CreditNoteBackWay = z.infer<typeof CreditNoteBackWay>;

/** One way a credit note's refund went, and the rupees that went back by it. */
export const CreditNoteGaveBack = z.object({ way: CreditNoteBackWay, amountINR: z.number().positive() });
export type CreditNoteGaveBack = z.infer<typeof CreditNoteGaveBack>;

export const CreditNoteRefund = z.object({
	status: z.enum(['due', 'paid', 'kept']),
	/**
	 * What this note's refund really gave back so far, by way, each way once. A note first lowers what its order owes, so
	 * a refund may give back less than the note's total; this, never the total, is what every reader counts (the order
	 * money rule, a later refund, an undo, a PayPal record, the business account). It never counts the PayPal mark-up
	 * (`markupINR`), which is paid on top of the note. Written by one place only (`ReturnsService.saveRefund`), in the
	 * transaction that moves the money; empty or left out while nothing has gone back. A settled refund without it was
	 * saved before the amount was kept and its documents do not prove it (release step 0115 lists those): then the note
	 * is read by its total.
	 */
	gaveBack: z.array(CreditNoteGaveBack).optional(),
	paidAt: IsoDateTime.nullable().default(null),
	paidBy: Id.nullable().default(null),
	/**
	 * How it was paid: the gateway's refund, a bank transfer or UPI typed by hand, cash from a till (P3), or the shop
	 * wallet (an order paid through PayPal, owner 29 Nov), or by staff inside PayPal itself (W11, a PayPal refund record).
	 */
	method: z
		.enum(['gateway', 'bank_transfer', 'upi', 'cash', 'wallet', 'paypal', 'set_off', 'gift_card', 'card_machine'])
		.nullable()
		.default(null),
	/** Wallet brief W24: the part set off against the business account's unpaid tax invoices; left out when none. */
	setOffINR: z.number().positive().optional(),
	reference: z.string().nullable().default(null),
	voucherId: Id.nullable().default(null),
	/** A gateway refund (FX8): the payment it went back to, and the money in that payment's own currency. */
	paymentId: Id.nullable().default(null),
	currency: z.string().length(3).nullable().default(null),
	amount: z.number().nonnegative().nullable().default(null),
	/**
	 * Wallet brief Q5 A (approved 29 Nov 2026): an order paid partly from the wallet (or through PayPal) and partly
	 * another way gets each share back where it came from, in the proportion it was paid. This is the wallet's share, a
	 * refund of its own with its own voucher; the fields above are the rest. Null when the note went back one way.
	 */
	wallet: z
		.object({ amountINR: z.number().positive(), paymentId: Id, voucherId: Id, reference: z.string().min(1) })
		.nullable()
		.default(null),
	/**
	 * Money this refund first gave to the wallet and staff then refunded inside PayPal (W11): it left the wallet again
	 * and went out in PayPal, so the refund reads as paid there and isn't taken back from the wallet. Copied value: it
	 * follows its PayPal refund record (`recordId`), which is written once and never changed, in the same transaction.
	 */
	paidInPaypal: z
		.object({
			recordId: Id,
			transactionId: z.string().min(1),
			voucherId: Id,
			amountINR: z.number().positive(),
			on: IsoDate,
		})
		.optional(),
	/**
	 * CA A2.10: the PayPal mark-up given back to the wallet on top of the note (a return that wasn't the customer's
	 * choice); left out when none.
	 */
	markupINR: z.number().nonnegative().optional(),
	/**
	 * Owner, 7 Dec 2026: a rupee share paid to the wallet because the buyer asked, with how they asked and their words.
	 * Null when nothing went to the wallet at their request.
	 */
	buyerAsked: BuyerAsked.nullable().default(null),
	/**
	 * Brief "Gift cards" (7 Dec 2026): the gift card share, back to the gift card balance as new lots with its own
	 * voucher; null when the order wasn't paid by gift card.
	 */
	giftCard: z
		.object({
			amountINR: z.number().positive(),
			voucherId: Id,
			reference: z.string().min(1),
			lots: z.array(GiftCardRefundLot),
		})
		.nullable()
		.optional(),
	/**
	 * Brief "Refunds, fees and draft entries" §1 (19 Dec 2026): the rest given back one payment at a time, each its own
	 * way for its own share, each with its own voucher. The fields above name the first; left out when it went one way.
	 */
	parts: z.array(CreditNoteRefundPart).optional(),
	/**
	 * Audit verdict, 23 Dec 2026 (A-38, A-50, A-76): what this refund has claimed of the order's payments, each by the
	 * payment's guarded update. Kept on a paid refund so its undo gives exactly these back.
	 */
	claims: z.array(CreditNoteRefundClaim).optional(),
	/**
	 * A refund that was started and has not finished: its intent, saved with its claims before any gateway is asked.
	 * `write` is the request that started it, so a retry finishes the same refund with the same references; a different
	 * request is taken only once the gateway has said it made none of this one. Cleared when the refund is paid or
	 * the gateway refuses it. `shares`: what each payment gives back of it, a part that claims nothing (cash, a bank
	 * transfer) too, so a retry asks for the same amounts whatever else was refunded meanwhile.
	 */
	sending: z
		.object({
			at: IsoDateTime,
			by: Id.nullable(),
			write: z.unknown(),
			claims: z.array(CreditNoteRefundClaim),
			shares: z.array(z.object({ paymentId: Id, paise: z.number().int().nonnegative() })).default([]),
		})
		.nullable()
		.optional(),
	/**
	 * B7-ED5 (owner, 22 Dec 2026): each paid refund undone, oldest first. `never_left`: its entries reversed (`voucherIds`);
	 * `came_back`: the money recorded coming back into `ledgerId` (the entry in `voucherIds`), the refund's own entry
	 * kept. Either way the refund is due again; the next one's keys and references carry the count of these, so it is
	 * never mistaken for the first. Each keeps what was undone as it stood, and the name of who did it as on that day.
	 */
	undone: z
		.array(
			z.object({
				how: z.enum(['never_left', 'came_back']),
				on: IsoDate,
				reason: z.string(),
				at: IsoDateTime,
				by: Id.nullable(),
				byName: z.string().default(''),
				method: z.string().nullable(),
				reference: z.string().nullable(),
				paidAt: IsoDateTime.nullable(),
				amountINR: z.number().nonnegative(),
				ledgerId: Id.nullable().default(null),
				cameBackReference: z.string().default(''),
				voucherIds: z.array(Id),
				voucherNumbers: z.array(z.string()),
			}),
		)
		.optional(),
});
export type CreditNoteRefund = z.infer<typeof CreditNoteRefund>;

/**
 * CA D14.2 (a), recommended and built: what the courier paid us for a parcel it lost or damaged. Income outside GST,
 * booked to Other income against the bank or cash ledger it landed in; it never changes what the buyer gets back.
 */
export const CourierClaim = z.object({
	amountINR: z.number().positive(),
	receivedOn: IsoDate,
	ledgerId: Id,
	reference: z.string().trim().min(4).max(60),
	voucherId: Id,
	at: IsoDateTime,
	by: Id.nullable(),
});
export type CourierClaim = z.infer<typeof CourierClaim>;

export const CourierClaimWrite = CourierClaim.pick({
	amountINR: true,
	receivedOn: true,
	ledgerId: true,
	reference: true,
}).extend({
	/**
	 * A-21, A-22: the first open day the person accepted ("Book it on <day>?") when the money came in a month shut for
	 * receipts. The claim keeps the day it came; only its entry in the books takes this one. Left out, a shut month
	 * refuses it with the day to offer.
	 */
	bookOn: IsoDate.nullable().optional(),
});
export type CourierClaimWrite = z.infer<typeof CourierClaimWrite>;

/**
 * A parcel the courier lost (nothing comes back: its pieces are written off) or delivered damaged (the pieces come back
 * and are held as damaged, or written off when they are past use).
 */
export const LostParcelWrite = z
	.object({
		cause: z.enum(['lost', 'damaged']),
		outcome: z.enum(['write_off', 'damaged']).default('write_off'),
		note: z.string().trim().max(300).default(''),
	})
	.refine((w) => w.cause === 'damaged' || w.outcome === 'write_off', {
		message: 'lost_parcel_written_off',
		path: ['outcome'],
	});
export type LostParcelWrite = z.infer<typeof LostParcelWrite>;

export const CreditNote = z.object({
	id: Id,
	/** Given on Issue; null while a draft. */
	number: z.string().nullable().default(null),
	status: CreditNoteStatus,
	kind: CreditNoteKind,
	date: IsoDate,
	invoiceId: Id,
	invoiceNumber: z.string(),
	invoiceDate: IsoDate,
	gstRegistrationId: Id,
	gstin: z.string(),
	locationId: Id,
	/**
	 * A-73: where its pieces go back into stock, from its return (`receivedAtLocationId`), kept as issued on purpose: the
	 * note's undo takes them out of the same place. Left out: the note's own location.
	 */
	stockLocationId: Id.optional(),
	orderId: Id,
	orderNumber: z.string(),
	returnId: Id.nullable().default(null),
	shipmentId: Id.nullable().default(null),
	buyer: TaxInvoiceParty,
	placeOfSupply: z.string().regex(/^\d{2}$/),
	interState: z.boolean(),
	reason: z.string().trim().min(1).max(300),
	/**
	 * On a price-adjustment note: whose fault it was, when it was ours (owner, 30 Nov 2026 Q8/Q19 A: a faulty or wrong piece
	 * delivered abroad stays with the buyer and is refunded with the PayPal mark-up). Said once, on the draft, and kept as
	 * issued; absent for a price agreed lower for another reason. A return's note reads its reason from the return.
	 */
	fault: FaultReturnReason.optional(),
	refundTo: RefundTo,
	/** From its return: the buyer's request for the wallet, which Refund now starts from (owner, 7 Dec 2026). */
	buyerAsked: BuyerAsked.nullable().default(null),
	/** From its return: the pick for each payment, which Refund now starts from (19 Dec 2026). */
	refundWays: z.array(RefundWayPlan).optional(),
	lines: z.array(CreditNoteLine).min(1),
	taxableINR: z.number().nonnegative(),
	cgstINR: z.number().nonnegative(),
	sgstINR: z.number().nonnegative(),
	igstINR: z.number().nonnegative(),
	roundOffINR: z.number(),
	totalINR: z.number().nonnegative(),
	/**
	 * CGST Act s.34(2): the last day a note on this invoice can still lower GST, from the rule data, or the day the
	 * year's annual return was filed if that was earlier. Read again when the note is issued and kept from then on.
	 */
	deadline: IsoDate,
	/**
	 * Issued after that last day (date rules, QG): a commercial credit note. It gives back the same money and brings the
	 * same goods back, but no GST is reduced: it has its own number series and title, no return lists it, and the tax in
	 * it is the shop's cost. Decided when the note is issued; a draft says what it would be on the day it was written.
	 */
	commercial: z.boolean().default(false),
	ratesPendingCa: z.boolean().default(true),
	voucherId: Id.nullable().default(null),
	refund: CreditNoteRefund.nullable().default(null),
	cancellation: z.object({ at: IsoDateTime, by: Id.nullable(), reason: z.string() }).nullable().default(null),
	/** Undone by this debit note (B9). */
	debitNoteId: Id.nullable().default(null),
	/** A lost or damaged parcel: what the courier paid us for it (D14.2), once received. */
	courierClaim: CourierClaim.nullable().optional(),
	version: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	createdBy: Id.nullable().default(null),
	issuedAt: IsoDateTime.nullable().default(null),
	issuedBy: Id.nullable().default(null),
});
export type CreditNote = z.infer<typeof CreditNote>;

/**
 * One credit note as its page opens it. Both figures are worked out at each read and never stored: a note first lowers
 * what its order owes, so its refund can be less than its total, or nothing.
 */
export const CreditNoteView = CreditNote.extend({
	/** What its refund may give back now, by the order money rule; 0 when no refund is open. */
	refundableINR: z.number().nonnegative(),
	/** What a settled refund gave back (its total for a refund saved before the amount was kept); 0 while it is due. */
	refundedINR: z.number().nonnegative(),
});
export type CreditNoteView = z.infer<typeof CreditNoteView>;

/** A draft's changes before Issue: fewer pieces on a line, or none (the line leaves the note). */
export const CreditNoteDraftWrite = z.object({
	version: z.number().int().nonnegative(),
	lines: z.array(z.object({ lineId: z.string(), quantity: z.number().int().nonnegative() })).default([]),
	reason: z.string().trim().min(1).max(300).optional(),
});
export type CreditNoteDraftWrite = z.infer<typeof CreditNoteDraftWrite>;

/**
 * B10: lower a line's price by an amount, tax included; or, when the fault is ours and the buyer keeps the piece, say which
 * pieces were wrong, and the server gives back exactly what is left of what was invoiced for them. One or the other.
 */
export const PriceAdjustmentWrite = z
	.object({
		lines: z
			.array(
				z.object({
					lineId: z.string(),
					lowerByINR: EnteredINR,
					/** Cancel pieces only: the invoiced pieces this adjustment cancels (NA-30); never sent by a screen. */
					piecesCancelled: z.number().int().positive().optional(),
				}),
			)
			.default([]),
		fault: z
			.object({
				reason: FaultReturnReason,
				/** Each invoice line once. */
				pieces: z
					.array(z.object({ lineId: z.string(), quantity: z.number().int().positive() }))
					.min(1)
					.refine((pieces) => new Set(pieces.map((piece) => piece.lineId)).size === pieces.length),
			})
			.optional(),
		reason: z.string().trim().min(1).max(300),
		refundTo: z.enum(['original_payment', 'customer_account']),
	})
	.refine((write) => (write.fault ? write.lines.length === 0 : write.lines.length > 0), { path: ['lines'] });
export type PriceAdjustmentWrite = z.infer<typeof PriceAdjustmentWrite>;

/**
 * Refund now (B5): back through the gateway the order was paid with, or paid by hand (bank transfer or UPI) from a
 * cash or bank ledger, with its reference.
 */
const CreditNotePayout = z.discriminatedUnion('how', [
	z.object({ how: z.literal('gateway') }),
	/**
	 * An order paid through PayPal: its refunds go only to the customer's wallet, in full (owner, 29 Nov). A rupee share
	 * goes there too only with `buyerAsked` (owner, 7 Dec 2026), else refused `refund_wallet_needs_buyer_request`.
	 */
	z.object({ how: z.literal('wallet'), buyerAsked: BuyerAskedWrite.nullable().default(null) }),
	z.object({
		how: z.literal('by_hand'),
		method: z.enum(['bank_transfer', 'upi', 'cash']),
		ledgerId: Id,
		reference: z.string().trim().min(4).max(60),
	}),
	/**
	 * Brief "Refunds, fees and draft entries" §1 (19 Dec 2026): one instruction per payment the rest goes back to, each
	 * its own way for its own share (`RefundWay`); the gift card and wallet shares go back where they always do.
	 */
	z.object({ how: z.literal('each'), payments: RefundPaymentWays }),
]);

export const CreditNoteRefundWrite = z.discriminatedUnion('how', [
	...CreditNotePayout.options,
	/**
	 * Wallet brief W24: set off against the business account's unpaid tax invoices, oldest first; `rest` is how anything
	 * over what they owe goes back.
	 */
	z.object({ how: z.literal('set_off'), rest: CreditNotePayout.nullable().default(null) }),
]);
export type CreditNoteRefundWrite = z.infer<typeof CreditNoteRefundWrite>;

/** One payment a refund can go back to, as Refund now names it: its method, its gateway and its reference. */
export const RefundPaidFrom = z.object({
	method: PaymentMethod,
	gateway: PaymentGateway.nullable(),
	reference: z.string().nullable(),
});
export type RefundPaidFrom = z.infer<typeof RefundPaidFrom>;

/** One payment the rest of a credit note's refund goes back to, as its row in the refund table shows it. */
export const CreditNoteRefundSplitPayment = z.object({
	paymentId: Id,
	method: PaymentMethod,
	gateway: PaymentGateway.nullable(),
	reference: z.string().nullable(),
	/** The card machine or QR it was taken on, "Pine Labs › Plutus 2"; null when none was picked. */
	instrumentName: z.string().nullable().default(null),
	paidINR: z.number().nonnegative(),
	backINR: z.number().nonnegative(),
});
export type CreditNoteRefundSplitPayment = z.infer<typeof CreditNoteRefundSplitPayment>;

/** Wallet brief W10: how much of a credit note's refund goes back to the customer's wallet, and the rest. */
export const CreditNoteRefundSplit = z.object({
	walletINR: z.number().nonnegative(),
	restINR: z.number().nonnegative(),
	/** CA A2.10: the PayPal mark-up that goes to the wallet on top of `walletINR`; older servers leave it out. */
	markupINR: z.number().nonnegative().default(0),
	/** W10: the order's mark-up percent on the PayPal share (0 without one), and why it goes back or stays. */
	markupPercent: z.number().nonnegative().default(0),
	markupWhy: z.union([ReturnReason, CreditNoteKind]).nullable().default(null),
	/**
	 * The payments the rest goes back to, for "Back to the … it was paid from (…)" (owner, 7 Dec 2026): each one's method,
	 * its gateway and the reference it was taken with. Older servers leave it out.
	 */
	paidFrom: z.array(RefundPaidFrom).default([]),
	/** The order has a customer account whose wallet can take the rupee share when the buyer asks (owner, 7 Dec 2026). */
	walletAskable: z.boolean().default(false),
	/**
	 * Brief "Gift cards" (7 Dec 2026): the gift card share, split by how the order was paid, coming back as new lots
	 * (each with its date and why); 0 and none when no gift card paid. `walletINR` and `restINR` are the other shares.
	 */
	giftCardINR: z.number().nonnegative().optional(),
	giftCardLots: z.array(GiftCardRefundLot).optional(),
	/**
	 * Brief "Refunds, fees and draft entries" §1 (19 Dec 2026): each payment the rest goes back to, one row each, with what
	 * it paid and its share of the rest. Older servers leave it out.
	 */
	rest: z.array(CreditNoteRefundSplitPayment).optional(),
	/** What each way of paying paid, for the popup's "Paid by · Paid · Back · Goes to" table. */
	paidINR: z
		.object({
			giftCard: z.number().nonnegative(),
			wallet: z.number().nonnegative(),
			rest: z.number().nonnegative(),
		})
		.optional(),
});
export type CreditNoteRefundSplit = z.infer<typeof CreditNoteRefundSplit>;

export const CreditNoteCancel = z.object({ reason: z.string().trim().min(5).max(300) });
export type CreditNoteCancel = z.infer<typeof CreditNoteCancel>;

/**
 * Issuing a draft credit note: the version the screen last read, so a change made meanwhile is never issued unseen, and
 * the kind it showed (`commercial`), so a note that passed the GST deadline while the page stood open is not issued as
 * the other kind unseen either.
 */
export const CreditNoteIssue = z.object({
	version: z.number().int().nonnegative(),
	commercial: z.boolean().optional(),
});
export type CreditNoteIssue = z.infer<typeof CreditNoteIssue>;

/** Accounts › Credit notes: the period, a search, a status and the page. */
export const CreditNoteListQuery = z.object({
	from: IsoDate,
	to: IsoDate,
	search: z.string().trim().max(80).default(''),
	status: CreditNoteStatus.nullable().default(null),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type CreditNoteListQuery = z.infer<typeof CreditNoteListQuery>;

/**
 * Audit F-17 (option a): an issued credit note still "kept on the customer's account" for a buyer with no business
 * account, kept before that was refused (`refund_customer_account_business_only`). Nothing holds the money, so it is
 * owed back: Refund now pays each out. Read-only, `GET /admin/accounts/credit-notes/kept-for-persons`.
 */
export const PersonKeptCreditNote = z.object({
	id: Id,
	number: z.string().nullable(),
	date: IsoDate,
	orderId: Id,
	orderNumber: z.string(),
	buyerName: z.string(),
	totalINR: z.number().nonnegative(),
});
export type PersonKeptCreditNote = z.infer<typeof PersonKeptCreditNote>;

export const PersonsKeptCreditNotes = z.object({ items: z.array(PersonKeptCreditNote) });
export type PersonsKeptCreditNotes = z.infer<typeof PersonsKeptCreditNotes>;

/** B8's checks: why a credit note may (or may not) be cancelled. */
/**
 * B7-ED5: Reverse this refund. `never_left`: the money never went out (typed by mistake), its entries reversed today;
 * `came_back`: it went out and came back on `on` into a cash or bank ledger, with the UTR or reference.
 */
export const CreditNoteRefundUndoWrite = z.object({
	how: z.enum(['never_left', 'came_back']),
	on: IsoDate.nullable().default(null),
	ledgerId: Id.nullable().default(null),
	reference: z.string().trim().max(60).default(''),
	reason: z.string().trim().min(3).max(300),
});
export type CreditNoteRefundUndoWrite = z.infer<typeof CreditNoteRefundUndoWrite>;

export const CreditNoteRefundUndoQuery = z.object({ on: IsoDate.optional() });
export type CreditNoteRefundUndoQuery = z.infer<typeof CreditNoteRefundUndoQuery>;

/**
 * B7-ED5: what Reverse this refund checks for the day: whether the refund is paid and the note open (no debit note),
 * whether a bank statement line matched any of its entries or a closed cash sheet holds one (then it went out), how it
 * went (a gateway, card machine or PayPal refund, once accepted, can't be taken back; a wallet share only while the
 * wallet's free balance covers it; a gift card share or a set-off can't be undone here), and the books for the day.
 * `offered` lists the answers that may be chosen; `entries` names the refund's entries.
 */
export const CreditNoteRefundUndoChecks = z.object({
	on: IsoDate,
	paid: z.boolean(),
	debitNote: z.boolean(),
	bankMatched: z.boolean(),
	cashSheetClosed: z.boolean(),
	/** How the money went: by hand (bank transfer, UPI, cash), through a gateway, card machine or PayPal, or the rest. */
	ways: z.array(z.string()),
	walletShortINR: z.number().nonnegative(),
	giftCard: z.boolean(),
	/** The approved rule: a gift card share is taken back only while its new lots are unspent. */
	giftCardSpent: z.boolean(),
	setOff: z.boolean(),
	booksOpen: z.boolean(),
	offered: z.array(z.enum(['never_left', 'came_back'])),
	entries: z.array(z.string()),
	amountINR: z.number().nonnegative(),
});
export type CreditNoteRefundUndoChecks = z.infer<typeof CreditNoteRefundUndoChecks>;

export const CreditNoteCancelChecks = z.object({
	monthFiled: z.boolean(),
	booksClosed: z.boolean(),
	/** Money has gone back on the note: its refund is paid, or a part was set off or taken by a lost dispute. */
	refundPaid: z.boolean(),
	/** A refund of the note was started and has not finished (`refund.sending`): it is finished first. */
	refundSending: z.boolean(),
	superAdmin: z.boolean(),
	allowed: z.boolean(),
	month: z.string(),
});
export type CreditNoteCancelChecks = z.infer<typeof CreditNoteCancelChecks>;

/**
 * What a debit note is for: undoing a credit note (B9), or an extra charge on an earlier invoice, such as a split
 * order's extra delivery when the parcel's pieces were invoiced before (s.34(3); a supplementary invoice in law; orders
 * Q1, 30 Nov).
 */
export const DebitNoteKind = z.enum(['undoes_credit_note', 'extra_charge']);
export type DebitNoteKind = z.infer<typeof DebitNoteKind>;

export const DebitNote = z
	.object({
		id: Id,
		kind: DebitNoteKind.default('undoes_credit_note'),
		number: z.string().min(1),
		date: IsoDate,
		gstRegistrationId: Id,
		gstin: z.string(),
		locationId: Id,
		orderId: Id,
		orderNumber: z.string(),
		invoiceId: Id,
		invoiceNumber: z.string(),
		/**
		 * The invoice's date, for "For tax invoice TI/… of 22 Dec 2026" on a supplementary invoice (Order to Invoice brief,
		 * picture 24). Kept as issued on purpose (an invoice's date never changes); absent on notes made before.
		 */
		invoiceDate: IsoDate.nullable().optional(),
		/** The credit note it undoes; null for an extra charge. */
		creditNoteId: Id.nullable(),
		creditNoteNumber: z.string().nullable(),
		/** An extra charge's parcel (the split's shipment), so the same charge is never billed twice. */
		shipmentId: Id.nullable().default(null),
		buyer: TaxInvoiceParty,
		/**
		 * The parcel's address when it is not the billed one, from the invoice this adds to, for the supplementary
		 * invoice's "Shipped to". Kept as issued on purpose, as the invoice keeps it; absent on every other note.
		 */
		shippedTo: InvoiceAddress.optional(),
		placeOfSupply: z.string().regex(/^\d{2}$/),
		interState: z.boolean(),
		reason: z.string().trim().min(5).max(300),
		/** It undoes a commercial credit note, so it is one too: no GST on it, its own series, in no return. */
		commercial: z.boolean().default(false),
		lines: z.array(CreditNoteLine).min(1),
		taxableINR: z.number().nonnegative(),
		cgstINR: z.number().nonnegative(),
		sgstINR: z.number().nonnegative(),
		igstINR: z.number().nonnegative(),
		roundOffINR: z.number(),
		totalINR: z.number().nonnegative(),
		voucherId: Id.nullable().default(null),
		/**
		 * An extra charge: how far the order's money had paid it when the note was made, for the supplementary invoice's
		 * Payment line. Copied values, kept as issued on purpose, written with the note in its own transaction. The money
		 * that came after it is read when the paper is printed. Absent on every other note, and on a note made before they
		 * were kept, which prints without the line.
		 */
		paidAhead: z
			.object({
				/** The part of the charge already paid, and the payments it came from. */
				amountINR: PriceINR,
				payments: z.array(PaperPayment),
				/** What the order still owed for what was billed before the note: later money goes there first. */
				owedBeforeINR: PriceINR,
			})
			.optional(),
		createdAt: IsoDateTime,
		createdBy: Id.nullable().default(null),
	})
	.refine((note) => note.kind === 'extra_charge' || (note.creditNoteId !== null && note.creditNoteNumber !== null), {
		message: 'debit_note_needs_credit_note',
		path: ['creditNoteId'],
	});
export type DebitNote = z.infer<typeof DebitNote>;

export const DebitNoteWrite = z.object({ reason: z.string().trim().min(5).max(300) });
export type DebitNoteWrite = z.infer<typeof DebitNoteWrite>;

/**
 * An extra charge on an earlier invoice (orders Q1 case B): the amount includes GST, as a delivery charge does, and is
 * taxed at the rate given (the parcel's goods' highest rate on that invoice until the CA answers D20.1).
 */
export const ExtraChargeDebitNoteWrite = z.object({
	orderId: Id,
	invoiceId: Id,
	shipmentId: Id,
	amountINR: EnteredINR.positive().max(10_000_000),
	ratePercent: z.number().min(0).max(40),
	reason: z.string().trim().min(5).max(300),
});
export type ExtraChargeDebitNoteWrite = z.infer<typeof ExtraChargeDebitNoteWrite>;

/** The company's return settings (D4, `accounts.returns`). They have no screen yet. */
export const ReturnSettings = z.object({
	/** Days after delivery a return may be started. */
	windowDays: z.number().int().min(0).max(90).default(7),
	/**
	 * Whether pieces are taken back from a parcel delivered outside the company's own country. Off: the returns desk
	 * refuses them, and a defect or a wrong piece is refunded with a price adjustment while the buyer keeps the piece
	 * (the owner's Refund & Returns page; confirmed 24 Dec 2026).
	 */
	acceptFromAbroad: z.boolean().default(false),
});
export type ReturnSettings = z.infer<typeof ReturnSettings>;

/** B1 Documents card: every document of the order, each with what it can open and print. */
export const OrderDocumentKind = z.enum([
	'taxInvoice',
	'receipt',
	'packingSlip',
	'return',
	'creditNote',
	'debitNote',
	'refundVoucher',
	// Order to Invoice brief, picture 17: a parcel's delivery challan, an extra-charge debit note (printed as a
	// supplementary invoice) and a place's stock-out note.
	'deliveryChallan',
	'supplementaryInvoice',
	'stockOutNote',
]);
export type OrderDocumentKind = z.infer<typeof OrderDocumentKind>;

export const OrderDocumentRow = z.object({
	kind: OrderDocumentKind,
	/** The invoice, payment, parcel, return, credit note or debit note. */
	id: Id,
	number: z.string().nullable(),
	date: IsoDate.nullable(),
	amountINR: z.number().nullable(),
	/** Draft, cancelled and the like; null when it is simply in force. */
	status: z.string().nullable(),
	/** A debit note opens the credit note it undoes. */
	creditNoteId: Id.nullable().default(null),
	/** A commercial credit or debit note: its own title, and no GST on it (date rules, QG). */
	commercial: z.boolean().default(false),
});
export type OrderDocumentRow = z.infer<typeof OrderDocumentRow>;

/** The order page's Returns and credit notes card (B1). */
export const OrderReturnsView = z.object({
	invoiceId: Id.nullable(),
	invoiceNumber: z.string().nullable(),
	deliveredOn: IsoDate.nullable(),
	windowEnds: IsoDate.nullable(),
	windowOpen: z.boolean(),
	/**
	 * Set when the order was delivered outside the company's own country and `acceptFromAbroad` is off: nothing of it is
	 * taken back. Both as ISO codes (an older address may hold the delivery country's name).
	 */
	noReturnFromAbroad: z.object({ deliveryCountry: z.string(), homeCountry: z.string() }).optional(),
	/** The last day a credit note on the invoice can still lower GST (s.34(2)). */
	deadline: IsoDate.nullable(),
	/** That day has passed: a credit note made now is a commercial one, with no GST reduced (date rules, QG). */
	deadlinePassed: z.boolean().default(false),
	returnable: z.array(
		z.object({
			lineId: z.string(),
			sku: z.string(),
			title: z.string(),
			bought: z.number().int().nonnegative(),
			returnedBefore: z.number().int().nonnegative(),
			/** Pieces, or tenths of a metre for fabric (MTR); bought, returned and the price follow it. */
			unit: z.enum(['PCS', 'MTR']).default('PCS'),
			returnable: z.boolean(),
			categoryName: z.string().nullable(),
			unitPriceINR: z.number().nonnegative(),
			/** The whole invoice line, read from the invoice each time: what a part of it is worth comes from its total. */
			invoiced: z.object({ quantity: z.number().int().positive(), totalINR: z.number().nonnegative() }),
		}),
	),
	/**
	 * The order's parcels: one not delivered can be brought back with a credit note (B11). OD11 Q3: each delivered
	 * parcel has its own return window, from its own delivery day, and holds its own pieces.
	 */
	parcels: z.array(
		z.object({
			shipmentId: Id,
			number: z.string(),
			courier: z.string(),
			delivered: z.boolean(),
			/** The parcel's own status; a parcel that came back or was lost is neither delivered nor on its way. */
			status: ShipmentStatus.default('shipped'),
			deliveredOn: IsoDate.nullable().default(null),
			windowEnds: IsoDate.nullable().default(null),
			windowOpen: z.boolean().default(false),
			pieces: z.array(ParcelPiece).default([]),
		}),
	),
	returns: z.array(OrderReturn),
	creditNotes: z.array(CreditNote),
	debitNotes: z.array(DebitNote),
	documents: z.array(OrderDocumentRow).default([]),
});
export type OrderReturnsView = z.infer<typeof OrderReturnsView>;
