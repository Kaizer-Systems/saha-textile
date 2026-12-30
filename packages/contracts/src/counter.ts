import { z } from 'zod';

import { Id } from './common';
import { EnteredINR, FormKey, PriceINR } from './common';
import { AdminCartLine } from './order-admin';
import { YearMonth } from './ledger';
import { LeafDigits } from './paper-book';
import { BundleChoice } from './product-bundle';
import { IsoDate } from './purchasing';
import { OrderSalesman } from './order';
import { OrderReturnsView, ReturnReason } from './returns';

/**
 * Counter mode (accounts brief P1–P4): a store sells over the counter from the same Create order screen. The sale is
 * invoiced at once, its stock leaves the store at once, and its payments land in the store's cash box (its open day
 * sheet) or the UPI and card clearing, posted in the same step. An exchange takes items back on a credit note and
 * sells others on a new invoice; the counter summary adds up a store's day.
 */

export const CounterPaymentMethod = z.enum(['cash', 'upi', 'card']);
export type CounterPaymentMethod = z.infer<typeof CounterPaymentMethod>;

export const CounterPaymentWrite = z.object({
	method: CounterPaymentMethod,
	amountINR: EnteredINR.positive().max(100_000_000),
	/** UPI or card reference; none for cash. */
	reference: z.string().trim().max(120).default(''),
	/** Brief 26 revision 9 (F3): the row of Settings › Payment methods and the instrument ("Which") picked. */
	methodId: Id.nullable().optional(),
	instrumentId: Id.nullable().optional(),
});
export type CounterPaymentWrite = z.infer<typeof CounterPaymentWrite>;

export const CounterLineWrite = z.object({
	productId: Id,
	variationId: Id.nullable().default(null),
	quantity: z.number().int().min(1).max(999),
	/** Found by scanning its SKU (shown on the line, P1). */
	scanned: z.boolean().default(false),
	/** A set's choices, made in the Configure pop-up, as Create order takes them. */
	bundle: BundleChoice.optional(),
	/**
	 * Only on a sale from a paper book: what the leaf says for the whole line, tax included (for a set, the set). The
	 * customer paid it on that day, so it stands in place of today's price.
	 */
	priceINR: EnteredINR.max(100_000_000).optional(),
});
export type CounterLineWrite = z.infer<typeof CounterLineWrite>;

export const CounterBuyerWrite = z.object({
	phone: z.string().trim().max(20).default(''),
	name: z.string().trim().max(120).default(''),
	/** Optional under ₹50,000 for a buyer without a GSTIN (CGST rule 46). */
	address: z.string().trim().max(500).default(''),
	gstin: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^(\d{2}[A-Z0-9]{13})?$/, { message: 'gstin_shape' })
		.default(''),
});
export type CounterBuyerWrite = z.infer<typeof CounterBuyerWrite>;

/**
 * The leaf a sale was written on by hand while the system was down (date rules version 2, pictures 3 and 4, approved
 * 26 Dec 2026). The customer holds that paper: its number and its day are the invoice's own and never change.
 */
export const CounterPaperLeaf = z.object({
	bookId: Id,
	/** As written on the paper, with or without its zeros. */
	leaf: LeafDigits,
	day: IsoDate,
});
export type CounterPaperLeaf = z.infer<typeof CounterPaperLeaf>;

export const CounterSaleWrite = z
	.object({
		locationId: Id,
		lines: z.array(CounterLineWrite).min(1).max(200),
		buyer: CounterBuyerWrite,
		payments: z.array(CounterPaymentWrite).min(1).max(5),
		/** The cash the buyer handed over; the change is worked out and is never a line on the sheet. */
		cashHandedINR: EnteredINR.max(100_000_000).default(0),
		/** The full tax invoice on its format's paper (A4 by default, Settings › Document formats), or the 80 mm roll. */
		print: z.enum(['a4', 'roll80']).default('roll80'),
		/** The total the screen showed, so a price that changed meanwhile is refused instead of charged. */
		expectedTotalINR: PriceINR.nonnegative(),
		/**
		 * Sold by (Salesman and commission brief, a1, a2): one of the counter shop's own staff on the payroll, required on
		 * every counter sale, whether Sales commission is on or off (the owner's note on R3-2). The server enforces it: a
		 * sale without one is refused with `counter_salesman_needed`, and one naming anyone but that shop's own staff with
		 * `counter_salesman_not_here`, each worded for the screen in both languages. The counter's Sold by card sends it.
		 */
		salesmanEmployeeId: Id,
		/**
		 * The bill's own key, made by the counter when the bill is first paid for and kept until it is sold, so a second
		 * press, or a press after an answer that never came, is answered with the bill the first one made. The same key with
		 * other items, payments or buyer is refused with `counter_sale_already_made`, naming that bill.
		 */
		requestKey: FormKey,
		/**
		 * Entered from a paper book: the leaf, and the day the screen said the books take the sale (the leaf's own, or the
		 * first open day when its month is shut). Another day by the time it is saved is refused with the new one.
		 */
		paper: CounterPaperLeaf.extend({ booksOn: IsoDate }).optional(),
	})
	// A leaf's lines all carry the price written on it, and no other sale's line may bring a price of its own.
	.superRefine(({ paper, lines }, context) => {
		for (const [index, { priceINR }] of lines.entries())
			if ((priceINR !== undefined) !== (paper !== undefined))
				context.addIssue({
					code: 'custom',
					path: ['lines', index, 'priceINR'],
					message: paper ? 'leaf_price_needed' : 'price_only_on_a_leaf',
				});
	});
export type CounterSaleWrite = z.infer<typeof CounterSaleWrite>;

/** Where this person sells over a counter: stores in their reach with a day-sheet box, and whether its sheet is open. */
export const CounterHere = z.object({
	/** The header chip's location when it is one of these stores. */
	current: Id.nullable(),
	stores: z.array(
		z.object({
			locationId: Id,
			name: z.string(),
			/** "Kolkata, West Bengal": what a bill without the buyer's address says (P1). */
			place: z.string(),
			sheetOpen: z.boolean(),
		}),
	),
});
export type CounterHere = z.infer<typeof CounterHere>;

export const CounterScanQuery = z.object({ code: z.string().trim().min(1).max(80) });
export type CounterScanQuery = z.infer<typeof CounterScanQuery>;

/** What a scanned SKU is. */
export const CounterScan = z.object({
	productId: Id,
	variationId: Id.nullable(),
	sku: z.string(),
	title: z.string(),
	soldBy: z.enum(['piece', 'metre']),
});
export type CounterScan = z.infer<typeof CounterScan>;

export const CounterQuoteWrite = z.object({
	locationId: Id,
	lines: z.array(CounterLineWrite).max(200),
	/** The leaf being entered, once its book, number and day are all given. */
	paper: CounterPaperLeaf.optional(),
});
export type CounterQuoteWrite = z.infer<typeof CounterQuoteWrite>;

/** Where a leaf goes (picture 3): the day the books take it, the return that reports it, and a bill that looks the same. */
export const CounterPaperPlan = z.object({
	/** The invoice's number, as printed on the paper (`HB/0041`). */
	number: z.string(),
	/** The leaf's own day, or the first open day when that day's month is shut; null when no month can take it yet. */
	booksOn: IsoDate.nullable(),
	/** Why the leaf's own month can't take it; null when it does. */
	why: z.enum(['gst_filed', 'month_locked', 'month_closed']).nullable(),
	/**
	 * A GST return that takes the sale in another month than its own: that month (`2026-12`; null once the time to add
	 * it to any return is over), with the day its own month's return was filed. Null while its own month's still takes it.
	 */
	laterReturn: z.object({ month: YearMonth.nullable(), filedOn: IsoDate.nullable() }).nullable(),
	/** Another bill of the same shop, day and amount: a warning, since two real sales can be alike. */
	repeat: z.object({ number: z.string(), orderId: Id }).nullable(),
});
export type CounterPaperPlan = z.infer<typeof CounterPaperPlan>;

/** P1's items and totals: priced as the sale will be, with the tax the invoice will show (sold in the store's State). */
export const CounterQuote = z.object({
	lines: z.array(AdminCartLine),
	taxableINR: z.number(),
	cgstINR: z.number(),
	sgstINR: z.number(),
	totalINR: z.number(),
	/** The whole-rupee rule: the paise added (+) or taken off (−) to make the bill a whole rupee; 0 for most bills. */
	roundOffINR: z.number().optional(),
	/** A line the invoice can't take yet (no HSN, or no rate for it), by SKU. */
	problems: z.array(z.object({ sku: z.string(), problem: z.string() })),
	/**
	 * CGST rule 46(e) proviso: the bill value from which a buyer without a GSTIN must give an address, from RS-GST by
	 * today's date (the screen never keeps its own copy); null: no limit in force, only a GSTIN needs one.
	 */
	addressLimitINR: z.number().nonnegative().nullable().default(null),
	/** Set when the leaf of a paper book was given and may be entered. */
	paper: CounterPaperPlan.optional(),
});
export type CounterQuote = z.infer<typeof CounterQuote>;

export const CounterSale = z.object({
	orderId: Id,
	orderNumber: z.string(),
	invoiceId: Id,
	invoiceNumber: z.string(),
	totalINR: PriceINR,
	changeINR: PriceINR,
	receiptNumbers: z.array(z.string()),
	print: z.enum(['a4', 'roll80']),
});
export type CounterSale = z.infer<typeof CounterSale>;

export const CounterExchangeWrite = z.object({
	/** What comes back, from the bill's lines. */
	back: z
		.array(
			z.object({
				lineId: z.string().min(1),
				quantity: z.number().int().min(1),
				goes: z.enum(['stock', 'damaged']),
			}),
		)
		.min(1)
		.max(50),
	/** What goes out instead (may be none: a plain return). */
	out: z
		.array(CounterLineWrite.omit({ priceINR: true }))
		.max(50)
		.default([]),
	reason: ReturnReason.default('changed_mind'),
	/**
	 * How the difference is settled at the counter: money the shop gives back is cash from the till; money the buyer
	 * pays may be cash, UPI or card.
	 */
	settle: CounterPaymentMethod,
	reference: z.string().trim().max(120).default(''),
	/** What the screen showed coming back and going out, so a price that changed meanwhile is refused. */
	expectedBackINR: PriceINR.nonnegative(),
	expectedOutINR: PriceINR.nonnegative(),
	/** The new bill's salesman: the old bill's when not given, and it can be changed (Salesman and commission brief). */
	salesmanEmployeeId: Id.nullable().optional(),
	/**
	 * The exchange's own key, made by the page and kept until the exchange is made: a repeat is answered with the first
	 * one's credit note and bill; the same key with other pieces is refused with `counter_exchange_already_made`.
	 */
	requestKey: FormKey,
});
export type CounterExchangeWrite = z.infer<typeof CounterExchangeWrite>;

/** P3: the credit note for what came back, the new sale for what went out, and the difference settled. */
export const CounterExchange = z.object({
	creditNoteId: Id,
	creditNoteNumber: z.string(),
	backINR: z.number(),
	outINR: z.number(),
	/** Positive: the buyer paid it; negative: given back in cash. */
	differenceINR: z.number(),
	sale: CounterSale.nullable(),
});
export type CounterExchange = z.infer<typeof CounterExchange>;

/** A counter bill as the exchange page reads it: the lines that can still come back, at what was paid. */
export const CounterBill = z.object({
	orderId: Id,
	orderNumber: z.string(),
	locationId: Id,
	buyerName: z.string(),
	buyerPhone: z.string(),
	invoiceNumber: z.string().nullable(),
	deliveredOn: IsoDate.nullable(),
	windowOpen: z.boolean(),
	lines: OrderReturnsView.shape.returnable,
	/** The bill's salesman, which the exchange's new bill starts with; null on bills made before salesmen were kept. */
	salesman: OrderSalesman.nullable().optional(),
});
export type CounterBill = z.infer<typeof CounterBill>;

export const CounterFindQuery = z.object({ number: z.string().trim().min(3).max(40) });
export type CounterFindQuery = z.infer<typeof CounterFindQuery>;

export const CounterSummaryQuery = z.object({ date: IsoDate, locationId: Id });
export type CounterSummaryQuery = z.infer<typeof CounterSummaryQuery>;

/** P4: a store's day at the counter; the cashier's copy leaves out cash. */
export const CounterSummary = z.object({
	date: IsoDate,
	locationId: Id,
	locationName: z.string(),
	byMethod: z.array(
		z.object({ method: CounterPaymentMethod, bills: z.number().int(), amountINR: z.number().nullable() }),
	),
	returns: z.object({ notes: z.number().int(), amountINR: z.number() }),
	exchangeNew: z.object({ bills: z.number().int(), amountINR: z.number() }),
	netSalesINR: z.number().nullable(),
	billNumbers: z.array(z.string()),
	firstAt: z.string().nullable(),
	lastAt: z.string().nullable(),
	discountsINR: z.number(),
	sheetStatus: z.string().nullable(),
	/** False on the cashier's copy (no cash figures). */
	cash: z.boolean(),
	/**
	 * Brief 26 revision 11 (K7): card and UPI taken at the store that day, by machine and QR code (counter bills and
	 * payments marked there), to match each machine's settlement slip.
	 */
	byInstrument: z
		.array(
			z.object({
				method: z.enum(['card', 'upi']),
				instrumentId: Id,
				name: z.string(),
				payments: z.number().int(),
				amountINR: z.number(),
			}),
		)
		.optional(),
});
export type CounterSummary = z.infer<typeof CounterSummary>;
