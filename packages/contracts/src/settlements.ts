import { z } from 'zod';

import { EnteredINR, Id, IsoDateTime } from './common';
import { PaymentGatewayId } from './fx';
import { DocumentUndone } from './ledger';
import { IsoDate } from './purchasing';

/**
 * Settlements (accounts brief Q10, D27): the payout files of the payment gateways and the couriers' cash-on-delivery
 * remittances, each payout matched to the order payments it pays and posted as Bank, charges and the input GST on
 * them against what the gateway or courier held. A gateway payment missing from every payout after 7 days is flagged.
 */

/** Revision 6, C2: a store's card machine pays out the counter's card takings, less the bank's charges and GST. */
export const SettlementKind = z.enum(['gateway', 'cod', 'card_machine']);
export type SettlementKind = z.infer<typeof SettlementKind>;

/** One row of a payout file: the payment (gateway id or order number) and its money, in paise. */
export const SettlementRowWrite = z.object({
	payoutReference: z.string().trim().min(1).max(80),
	date: IsoDate,
	reference: z.string().trim().min(1).max(120),
	grossPaise: z.number().int().nonnegative(),
	chargesPaise: z.number().int().nonnegative().default(0),
	gstPaise: z.number().int().nonnegative().default(0),
	/** A card machine's batch: the day of the card sales it pays (the payout's day before, when the file has none). */
	salesDate: IsoDate.nullable().default(null),
	/**
	 * Brief 26 revision 7, D2: what a payment gateway kept back from this payout to make up its balance below zero (a
	 * dispute it took the money for). It never reached the bank, and was already taken out of the gateway's clearing.
	 */
	keptBackPaise: z.number().int().nonnegative().default(0),
	/** Brief 26 revision 9 (F5): the machine's terminal ID, which matches the row to it in Payment methods. */
	terminalId: z.string().trim().max(60).nullable().optional(),
	/** Revision 10, R10-D7: the card type or network the file names ("RuPay debit", "Visa credit", "UPI"). */
	cardType: z.string().trim().max(40).nullable().optional(),
	/**
	 * Brief "Refunds, fees and draft entries" F1 (19 Dec 2026): a refund the gateway or card machine took out of this
	 * payout ("Refund taken"). Such a row is a refund row: its gross is 0, its reference the refunded payment's gateway id
	 * or order number, and its charges and GST the fee on the refund. Left out: 0.
	 */
	refundPaise: z.number().int().nonnegative().optional(),
});
export type SettlementRowWrite = z.infer<typeof SettlementRowWrite>;

export const SettlementImportWrite = z
	.object({
		kind: SettlementKind,
		/**
		 * Who paid out, as typed ("CCAvenue", "Shiprocket"): read only for a provider with no row in Settings › Payment
		 * methods, because a name can be written in more ways than one (core `payoutPayer`).
		 */
		provider: z.string().trim().min(2).max(40),
		bankAccountId: Id,
		fileName: z.string().trim().max(200).default(''),
		rows: z.array(SettlementRowWrite).min(1).max(5000),
		/** A card machine's store: whose counter card sales the payout clears. */
		locationId: Id.nullable().default(null),
		/**
		 * Brief 26 revision 9 (F5): the gateway, provider or courier picked from Settings › Payment methods; a card
		 * machine's rows are then matched to its machines by terminal ID, at whatever store they are.
		 */
		methodRowId: Id.nullable().optional(),
		/**
		 * C-13: payouts the person chose to book though a row pays its payment more than is left of it: the `accept` of
		 * each, as the check showed it. A payout that pays beyond and is not among these is left out and named.
		 */
		acceptedPayouts: z.array(z.string().trim().min(1).max(64)).max(5000).default([]),
	})
	.refine((write) => write.kind !== 'card_machine' || write.locationId !== null || !!write.methodRowId, {
		message: 'settlement_store_needed',
		path: ['locationId'],
	})
	.refine((write) => write.kind === 'gateway' || write.rows.every((row) => row.keptBackPaise === 0), {
		message: 'settlement_kept_back_gateway_only',
		path: ['rows'],
	})
	// F1: a row pays a payment or takes a refund, never both.
	.refine((write) => write.rows.every((row) => !row.refundPaise || row.grossPaise === 0), {
		message: 'settlement_row_payment_or_refund',
		path: ['rows'],
	})
	// F1: only a gateway or a card machine takes refunds out of its payouts; a courier remits cash it collected.
	.refine((write) => write.kind !== 'cod' || write.rows.every((row) => !row.refundPaise), {
		message: 'settlement_refund_gateway_or_machine',
		path: ['rows'],
	});
export type SettlementImportWrite = z.infer<typeof SettlementImportWrite>;

/**
 * F1: what a refund row was matched to: the refund voucher of a refund before any invoice (RF/…), or the credit note a
 * refund after the invoice paid back (CN/…), each refunded through the same gateway or card machine.
 */
export const SettlementRefundDocument = z.object({
	type: z.enum(['refundVoucher', 'creditNote']),
	id: Id,
	number: z.string(),
});
export type SettlementRefundDocument = z.infer<typeof SettlementRefundDocument>;

export const SettlementRow = SettlementRowWrite.omit({ payoutReference: true, date: true }).extend({
	orderId: Id.nullable(),
	orderNumber: z.string().nullable(),
	paymentId: Id.nullable(),
	/** A card machine's batch: what the store took by card on its sales day (0: none, so it is not matched). */
	cardSalesPaise: z.number().int().nonnegative().nullable().default(null),
	/** Brief 26 revision 8 (R8-D2): the charges and GST its payment was expected to cost (null: nothing expected). */
	expectedChargesPaise: z.number().int().nonnegative().nullable().default(null),
	/** Revision 9 (F5): the machine its terminal ID matched (null: none, or a payout matched by store). */
	instrumentId: Id.nullable().optional(),
	/**
	 * F1: a refund row's refund (null: none matched, which Import refuses). Its order is the refunded order; its
	 * `paymentId` stays null, so the refunded payment is never read as paid by this payout.
	 */
	refundDocument: SettlementRefundDocument.nullable().optional(),
	/**
	 * A-11: a gateway's or courier's row that matched no payment when its payout was booked: its money waits in Suspense
	 * ("Payouts not matched"). `cleared`: its payment was found since, and the entry that took the money out of Suspense
	 * (null: the payout itself was saved before the books were set up). Left out: nothing of this row ever waited.
	 */
	waiting: z
		.object({
			paise: z.number().int().positive(),
			cleared: z.object({ on: IsoDate, at: IsoDateTime, voucherId: Id.nullable() }).nullable().default(null),
		})
		.optional(),
});
export type SettlementRow = z.infer<typeof SettlementRow>;

export const Settlement = z.object({
	id: Id,
	kind: SettlementKind,
	/** The provider's name on the day of the import, kept as issued: the gateway and the row below say who it is. */
	provider: z.string(),
	/** A gateway's payout: the gateway's own id (left out: not a gateway's, or a provider with no gateway here). */
	gateway: PaymentGatewayId.nullable().optional(),
	/** The payout's own reference (the bank UTR), which its statement line carries. */
	payoutReference: z.string(),
	date: IsoDate,
	bankAccountId: Id,
	rows: z.array(SettlementRow),
	grossPaise: z.number().int(),
	chargesPaise: z.number().int(),
	gstPaise: z.number().int(),
	/** Revision 7, D2: what the gateway kept back from the payout to make up its balance below zero. */
	keptBackPaise: z.number().int().nonnegative().default(0),
	/** F1: refunds the gateway or card machine took out of the payout (left out: none). */
	refundPaise: z.number().int().nonnegative().optional(),
	/** What reached the bank: gross less refunds taken, charges, their GST and anything kept back. */
	netPaise: z.number().int(),
	/**
	 * Revision 8 (R8-D2, E4): what should have reached the bank (null: no payment in it said what it would cost), what
	 * reached it less that, and how many of its payments cost something else.
	 */
	expectedPaise: z.number().int().nullable().default(null),
	differencePaise: z.number().int().default(0),
	differingRows: z.number().int().nonnegative().default(0),
	/** Rows matched to an order payment (a card machine's: to card sales on their day). */
	matched: z.number().int().nonnegative(),
	/** A-11: what of it still waits in Suspense for its payments, the sum of its rows' (left out: nothing ever waited). */
	waitingPaise: z.number().int().nonnegative().optional(),
	/** A card machine's store. */
	locationId: Id.nullable().default(null),
	/** Revision 9 (F5): the gateway's, provider's or courier's row in Payment methods. */
	methodRowId: Id.nullable().optional(),
	/** Revision 11 (K8), worked out when listed: the stores of its machines on the payout's day, by name. */
	stores: z.array(z.string()).optional(),
	/** K8, worked out when listed: its matched machines and how many rows each ("Plutus 1 (2)"). */
	machines: z.array(z.string()).optional(),
	voucherId: Id.nullable(),
	fileName: z.string(),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
	/** C-13: an import taken back: its entry is turned round, and its file can be imported again (left out: it stands). */
	undone: DocumentUndone.nullable().optional(),
});
export type Settlement = z.infer<typeof Settlement>;

/**
 * C-13: a row that pays its order payment more than is left of it, in the payment's own currency (rupees when the
 * gateway never told its rate), with the payouts that paid it before, oldest first.
 */
export const SettlementRowBeyond = z.object({
	currency: z.string().length(3),
	/** The payment, what payouts already paid of it, what is left, and what this row pays. */
	amount: z.number().nonnegative(),
	paid: z.number().nonnegative(),
	left: z.number().nonnegative(),
	pays: z.number().nonnegative(),
	by: z.array(z.object({ provider: z.string(), payoutReference: z.string(), date: IsoDate })),
});
export type SettlementRowBeyond = z.infer<typeof SettlementRowBeyond>;

/** Q10 before saving: each payout of the file, its rows matched, and whether it was imported already. */
export const SettlementPreview = z.object({
	payouts: z.array(
		Settlement.pick({
			payoutReference: true,
			date: true,
			rows: true,
			grossPaise: true,
			chargesPaise: true,
			gstPaise: true,
			keptBackPaise: true,
			refundPaise: true,
			netPaise: true,
			expectedPaise: true,
			differencePaise: true,
			differingRows: true,
			matched: true,
		}).extend({
			rows: z.array(SettlementRow.extend({ beyond: SettlementRowBeyond.optional() })),
			/**
			 * C-13: set when a row pays its payment beyond what is left. Import books the payout only when this comes back in
			 * `acceptedPayouts`; it changes with what other payouts have paid, so a tick counts only for what was shown.
			 */
			accept: z.string().nullable().default(null),
			already: z.boolean(),
			/** The payout of this reference that is in the books: the name and the day it was imported under. */
			importedAs: z.object({ provider: z.string(), date: IsoDate }).nullable().optional(),
		}),
	),
});
export type SettlementPreview = z.infer<typeof SettlementPreview>;

/** What Import did with each payout of the file. */
export const SettlementImported = z.object({
	saved: z.array(Settlement),
	/** In the books already, by their references. */
	skipped: z.array(z.string()),
	/** A card machine's, with no card sales on their day. */
	unmatched: z.array(z.string()),
	/** C-13: left out because a row pays its payment beyond what is left, and nobody chose to book it. */
	paidBefore: z.array(z.string()),
});
export type SettlementImported = z.infer<typeof SettlementImported>;

export const SettlementListQuery = z.object({
	kind: SettlementKind.default('gateway'),
	from: IsoDate,
	to: IsoDate,
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(20),
	/** Revision 8 (E4): every payout of the kind, or only those that differ from what was expected. */
	show: z.enum(['all', 'differences']).default('all'),
	/** Revision 11 (K8): payouts of one store (its own, or matched to its machines). */
	locationId: Id.optional(),
});
export type SettlementListQuery = z.infer<typeof SettlementListQuery>;

export const SettlementList = z.object({
	items: z.array(Settlement),
	total: z.number().int().nonnegative(),
	counts: z.record(SettlementKind, z.number().int().nonnegative()),
	/** Revision 8 (E4): payouts of the kind in the period that differ from what was expected. */
	differences: z.number().int().nonnegative().default(0),
	/** Gateway payments received more than 7 days ago that no payout has paid yet, or has paid only in part. */
	unsettled: z.array(
		z.object({
			paymentId: Id,
			orderId: Id,
			gateway: z.string(),
			reference: z.string().nullable(),
			receivedOn: IsoDate,
			/** What is still to come. */
			amountINR: z.number(),
			/** C-13: what payouts have paid of it so far (0: none has). */
			paidINR: z.number().default(0),
		}),
	),
});
export type SettlementList = z.infer<typeof SettlementList>;

/*
 * Brief 26 revision 10, H8: the monthly invoice of a provider that keeps its charges (a card machine provider, a
 * gateway, a courier): its lines typed from the invoice, each saying how it was paid. Charges kept from payouts are
 * already booked there and only matched; charges debited from our bank or still to be paid post once, on Match; a
 * difference from what the payouts booked posts as an adjustment on Match (R10-D4).
 */
export const FeeChargeHow = z.enum(['keptFromPayouts', 'debitedFromBank', 'toBePaid']);
export type FeeChargeHow = z.infer<typeof FeeChargeHow>;

export const FeeInvoiceLine = z.object({
	what: z.string().trim().min(1).max(120),
	taxableINR: EnteredINR.max(1e9),
	gstINR: EnteredINR.max(1e9),
	how: FeeChargeHow,
	/** Debited from our bank: the bank ledger it left from. */
	bankLedgerId: Id.nullable().optional(),
});
export type FeeInvoiceLine = z.infer<typeof FeeInvoiceLine>;

export const FeeInvoiceWrite = z.object({
	/** The provider's row in Settings › Payment methods (a gateway's row for CCAvenue or PayPal), or `bankInvoiceOf` a bank account. */
	methodRowId: Id,
	/** A bank's invoice: the supplier the bank is. A payment method's row names its own. */
	supplierId: Id.nullable().optional(),
	month: z.string().regex(/^\d{4}-\d{2}$/, { message: 'month_shape' }),
	/** Their invoice number and date. */
	number: z.string().trim().min(1).max(40),
	date: IsoDate,
	lines: z.array(FeeInvoiceLine).min(1).max(30),
});
export type FeeInvoiceWrite = z.infer<typeof FeeInvoiceWrite>;

/** H8: Accounts › Settlements › Fee invoices, for one month (`YYYY-MM`) or all. */
export const FeeInvoiceListQuery = z.object({
	month: z
		.string()
		.regex(/^\d{4}-\d{2}$/)
		.optional(),
});
export type FeeInvoiceListQuery = z.infer<typeof FeeInvoiceListQuery>;

/** H8: what a provider's month of payouts booked, read before its fee invoice is typed. */
export const FeeInvoiceBookedQuery = z.object({
	methodRowId: z.string().min(1),
	month: z.string().regex(/^\d{4}-\d{2}$/),
});
export type FeeInvoiceBookedQuery = z.infer<typeof FeeInvoiceBookedQuery>;

/** What the month's payouts of the provider booked as its charges and their GST; a bank's: its charges in the month's entries. */
export const FeeInvoiceBooked = z.object({
	chargesPaise: z.number().int(),
	gstPaise: z.number().int(),
	payouts: z.number().int().nonnegative(),
});
export type FeeInvoiceBooked = z.infer<typeof FeeInvoiceBooked>;

export const FeeInvoice = FeeInvoiceWrite.extend({
	id: Id,
	provider: z.string(),
	/** The supplier who sends it (H9), whose GSTIN the 2B check matches. */
	supplierId: Id,
	supplierName: z.string(),
	supplierGstin: z.string().nullable(),
	/** Where its charges book, when that isn't the default stock location: a bank's, at its account's own location. */
	locationId: Id.optional(),
	/** IGST: the supplier's State isn't the booking location's. */
	interState: z.boolean(),
	status: z.enum(['saved', 'matched']),
	booked: FeeInvoiceBooked,
	adjustmentVoucherId: Id.nullable(),
	bankVoucherId: Id.nullable(),
	/** Charges to be paid become a posted expense bill of the supplier, paid like any bill. */
	expenseBillId: Id.nullable(),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
	matchedAt: IsoDateTime.nullable(),
	/**
	 * NB-01: how many times its match was undone. A match after an undo carries this number in its keys, so it is a
	 * new entry that still posts once. Missing on an invoice never undone: read as 0.
	 */
	matchRun: z.number().int().nonnegative().optional(),
	/** NB-01: each undo of its match, oldest first. */
	matchesUndone: z.array(DocumentUndone).optional(),
});
export type FeeInvoice = z.infer<typeof FeeInvoice>;
