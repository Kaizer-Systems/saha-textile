import { z } from 'zod';

import {
	BOOKS_INR_MAX,
	EnteredINR,
	hasAtMostTwoDecimals,
	Id,
	IsoDate,
	IsoDateTime,
	LINE_UNITS_MAX,
	PriceINR,
	UNIT_PRICE_INR_MAX,
} from './common';
import { DetailChange, DetailRow } from './dated-details';
import { Gstin, GstStateCode, HsnCode, OUTSIDE_INDIA_STATE, Pan, UdyamNumber } from './gst';
import { ShopOnDocument } from './shop-details';

/**
 * Purchases: suppliers, purchase orders, purchase entries (a supplier's bill taken into stock),
 * payments and purchase returns (debit notes). Brief: purchases and stock revision 2, accepted
 * 2026-11-15 with P1–P13 (owner log).
 *
 * Quantities are whole numbers of the product's unit: pieces, or tenths of a metre for a product
 * sold by the metre (P11). Money is rupees with two decimals; the server works it out.
 */

export { IsoDate };

/**
 * A day as a saved record holds it. A day is judged when it is written (`IsoDate`, the date rules), never when it is
 * read: 31 June could be saved before 19 December 2026, and such an entry still has to open to be put right.
 */
export const SavedDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'date_shape' });

/** A stock quantity in the product's unit (pieces, or tenths of a metre). */
export const StockUnits = z.number().int();
export const PositiveUnits = z.number().int().positive();
export const NonNegativeUnits = z.number().int().nonnegative();
/** B-06: a quantity typed on a purchase line, within the line ceiling (`LINE_UNITS_MAX`). */
export const EnteredUnits = PositiveUnits.max(LINE_UNITS_MAX);
/** B-06: a price a unit typed from a supplier's bill or agreed on an order, within the unit ceiling. */
export const EnteredUnitPriceINR = EnteredINR.max(UNIT_PRICE_INR_MAX);
/** B-06: an amount typed for a whole bill (freight, its printed total), within the books' ceiling. */
export const EnteredBillINR = EnteredINR.max(BOOKS_INR_MAX);

const OptionalText = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.transform((value) => (value.length ? value : null))
		.nullable()
		.default(null);

/* ------------------------------------------------------------------ suppliers */

/** Regular suppliers charge GST we can claim; composition and unregistered suppliers charge none. */
export const SupplierKind = z.enum(['regular', 'composition', 'unregistered']);
export type SupplierKind = z.infer<typeof SupplierKind>;

/** How GST sits on a supplier's bills, worked out from the supplier (never typed). */
export const PurchaseTaxType = z.enum(['intra_state', 'inter_state', 'none']);
export type PurchaseTaxType = z.infer<typeof PurchaseTaxType>;

export const SupplierAddress = z.object({
	line: z.string().trim().min(1).max(300),
	city: z.string().trim().max(80).default(''),
	/** A PIN of six digits in India; abroad, the postal code as written there (or none). */
	pin: z
		.string()
		.trim()
		.regex(/^[A-Za-z0-9 -]{0,12}$/, { message: 'pin_shape' }),
});
export type SupplierAddress = z.infer<typeof SupplierAddress>;

/**
 * Brief 26 revision 10, H1: a supplier outside India. It has no GSTIN or State; its bills are an import of services, so
 * the GST is ours to pay under reverse charge, always IGST. It bills in its own currency.
 */
/**
 * Brief 26 revision 10 (H1, H3): a recharge paid before a supplier's bills is either held as an advance, their monthly
 * bill set against it (Shiprocket), or billed at each recharge and used up month by month (MSG91: Prepaid expenses).
 */
export const RechargeStyle = z.enum(['advance', 'prepaid']);
export type RechargeStyle = z.infer<typeof RechargeStyle>;

export const SupplierAbroad = z.object({
	/** ISO 3166 country code ("US"). */
	countryCode: z.string().regex(/^[A-Z]{2}$/, { message: 'country_shape' }),
	/** ISO 4217 currency it bills in ("USD"). */
	currency: z.string().regex(/^[A-Z]{3}$/, { message: 'currency_shape' }),
});
export type SupplierAbroad = z.infer<typeof SupplierAbroad>;

/** The supplier's place rules shared by the supplier and business forms (H1): India needs a State and a 6-digit PIN. */
export function supplierPlaceIssues(value: {
	abroad?: SupplierAbroad | null;
	kind: SupplierKind;
	gstin: string | null;
	stateCode: string;
	address: { pin: string };
}): { path: string[]; message: string }[] {
	if (value.abroad) {
		const issues: { path: string[]; message: string }[] = [];
		if (value.kind !== 'unregistered' || value.gstin)
			issues.push({ path: ['kind'], message: 'abroad_has_no_gstin' });
		if (value.stateCode !== OUTSIDE_INDIA_STATE) issues.push({ path: ['stateCode'], message: 'abroad_state' });
		return issues;
	}
	if (value.stateCode === OUTSIDE_INDIA_STATE) return [{ path: ['abroad'], message: 'abroad_needs_country' }];
	return /^\d{6}$/.test(value.address.pin) ? [] : [{ path: ['address', 'pin'], message: 'pin_shape' }];
}

/**
 * A supplier's Udyam (MSME) registration, as its certificate says it. The law gives a buyer a limited time to pay some
 * of these enterprises: which ones, and how many days, is dated rule data (RS-MSME), never decided here.
 */
export const SupplierMsme = z.object({
	udyam: UdyamNumber,
	size: z.enum(['micro', 'small', 'medium']),
	activity: z.enum(['manufacturer', 'service', 'trader']),
	/** The days to pay in that were agreed with them in writing; null: nothing is agreed in writing. */
	agreedDays: z.number().int().min(1).max(365).nullable().default(null),
});
export type SupplierMsme = z.infer<typeof SupplierMsme>;

/**
 * What papers print of a business or a supplier, from a day on ("When a detail changes", approved 31 Dec 2026). One
 * record is both, so both forms write these rows.
 */
export const PartyDetails = DetailRow.extend({
	legalName: z.string(),
	gstin: z.string().nullable(),
	pan: z.string().nullable(),
	stateCode: z.string(),
	address: SupplierAddress,
});
export type PartyDetails = z.infer<typeof PartyDetails>;

export const Supplier = z.object({
	id: Id,
	legalName: z.string(),
	shortName: z.string(),
	kind: SupplierKind,
	gstin: z.string().nullable(),
	pan: z.string().nullable(),
	stateCode: z.string(),
	/** The State's name, from its code (shown in lists and on the supplier page). */
	stateName: z.string(),
	address: SupplierAddress,
	/** H1: outside India, with its country and the currency it bills in; null for a supplier in India. */
	abroad: SupplierAbroad.nullable().optional(),
	/** H1, H3: how a recharge paid before their bills is billed (null: neither). */
	rechargeStyle: RechargeStyle.nullable().optional(),
	/** H3: for a recharge billed at once, the expense ledger "Used this month" moves the used amount to. */
	usedUpLedgerId: Id.nullable().optional(),
	/** H3: each "Used this month", newest last. */
	prepaidUses: z
		.array(
			z.object({
				id: Id,
				date: IsoDate,
				amountINR: z.number().positive(),
				note: z.string(),
				journalVoucherId: Id,
			}),
		)
		.optional(),
	contactName: z.string().nullable(),
	phone: z.string().nullable(),
	email: z.string().nullable(),
	paymentTermsDays: z.number().int().nonnegative(),
	usesItemCodes: z.boolean(),
	/** Split-charge brief DB3: a delivery partner: its bills can be matched to parcels and it shows on month-end shipping. */
	deliversParcels: z.boolean().default(false),
	/** Its Udyam registration; null: it has none; absent: nobody has asked it yet. */
	msme: SupplierMsme.nullable().optional(),
	notes: z.string().nullable(),
	active: z.boolean(),
	taxType: PurchaseTaxType,
	/** Every earlier name, GSTIN and address with the day it held from; absent before the first change. */
	details: z.array(PartyDetails).optional(),
	/** Raised by every save of either form: a save over somebody else's newer one is refused. */
	revision: z.number().int().nonnegative().optional(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type Supplier = z.infer<typeof Supplier>;

/** The supplier form. A regular supplier needs a GSTIN; its State and PAN then come from it. */
export const SupplierWrite = z
	.object({
		legalName: z.string().trim().min(1).max(200),
		shortName: z.string().trim().max(80).default(''),
		kind: SupplierKind,
		gstin: Gstin.nullable().default(null),
		pan: Pan.nullable().default(null),
		/** A State in India; abroad, OUTSIDE_INDIA_STATE. */
		stateCode: z.union([GstStateCode, z.literal(OUTSIDE_INDIA_STATE)]),
		address: SupplierAddress,
		abroad: SupplierAbroad.nullable().optional(),
		rechargeStyle: RechargeStyle.nullable().optional(),
		usedUpLedgerId: Id.nullable().optional(),
		contactName: OptionalText(120),
		phone: OptionalText(30),
		email: z
			.string()
			.trim()
			.max(200)
			.transform((value) => (value.length ? value : null))
			.pipe(z.string().email().nullable())
			.nullable()
			.default(null),
		paymentTermsDays: z.number().int().min(0).max(365),
		usesItemCodes: z.boolean().default(false),
		/** Split-charge brief DB3. Left out, the stored value stays (a writer that doesn't know it never resets it). */
		deliversParcels: z.boolean().optional(),
		/** Its Udyam registration, or null when it has none. Left out, the stored answer stays. */
		msme: SupplierMsme.nullable().optional(),
		notes: OptionalText(1000),
		active: z.boolean().default(true),
		/** The copy that was edited; asked when a saved supplier is changed. */
		revision: z.number().int().nonnegative().optional(),
		/** What kind of change a new name, GSTIN or address is; asked when papers carry the old one. */
		change: DetailChange.nullable().optional(),
	})
	.superRefine((value, ctx) => {
		if (value.kind !== 'unregistered' && !value.gstin) {
			ctx.addIssue({ code: 'custom', path: ['gstin'], message: 'gstin_required' });
		}
		if (value.gstin && value.gstin.slice(0, 2) !== value.stateCode) {
			ctx.addIssue({ code: 'custom', path: ['stateCode'], message: 'state_differs_from_gstin' });
		}
		for (const issue of supplierPlaceIssues(value)) ctx.addIssue({ code: 'custom', ...issue });
	});
export type SupplierWrite = z.infer<typeof SupplierWrite>;

export const SupplierListQuery = z.object({
	q: z.string().trim().max(100).optional(),
	filter: z.enum(['all', 'owed', 'inactive']).default('all'),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type SupplierListQuery = z.infer<typeof SupplierListQuery>;

export const SupplierListRow = Supplier.extend({
	owedINR: PriceINR,
	purchaseCount: z.number().int().nonnegative(),
	lastPurchaseOn: IsoDate.nullable(),
});
export type SupplierListRow = z.infer<typeof SupplierListRow>;

export const SupplierListResponse = z.object({
	items: z.array(SupplierListRow),
	total: z.number().int(),
	counts: z.object({ all: z.number().int(), owed: z.number().int(), inactive: z.number().int() }),
});
export type SupplierListResponse = z.infer<typeof SupplierListResponse>;

/** What the GSTIN check on the form says before saving (s02, s02b). */
export const SupplierGstinCheck = z.object({
	problem: z.enum(['shape', 'state', 'check_digit']).nullable(),
	expectedLastCharacter: z.string().nullable(),
	stateCode: z.string().nullable(),
	pan: z.string().nullable(),
	taxType: PurchaseTaxType.nullable(),
	/** Another supplier with this exact GSTIN: saving is refused. */
	sameGstin: z.object({ id: Id, name: z.string() }).nullable(),
	/** Another supplier with the same PAN under a different GSTIN: allowed, shown. */
	samePan: z.array(z.object({ id: Id, name: z.string(), gstin: z.string() })),
});
export type SupplierGstinCheck = z.infer<typeof SupplierGstinCheck>;

export const SupplierGstinCheckQuery = z.object({
	gstin: z.string().trim().min(1).max(20),
	excludeId: Id.optional(),
});
export type SupplierGstinCheckQuery = z.infer<typeof SupplierGstinCheckQuery>;

/** Links one of the supplier's own item codes to one of our variants. */
export const SupplierItemCodeWrite = z.object({ code: z.string().trim().min(1).max(60), variantId: Id });
export type SupplierItemCodeWrite = z.infer<typeof SupplierItemCodeWrite>;

/** One row of a supplier's statement: bills, debit notes and payments with a running balance. */
export const SupplierStatementRow = z.object({
	date: IsoDate,
	kind: z.enum([
		'bill',
		'debit_note',
		'credit_note',
		'payment',
		'payment_reversed',
		/** The supplier paid a debit note back in money. */
		'refund_received',
		/** The supplier refused a debit note and it was written off. */
		'claim_written_off',
		/** B7-ED5: a debit note cancelled (the goods never left, or came back): what it took off comes back. */
		'debit_note_cancelled',
		/** Reverse charge (accounts brief D): a self-invoice we made for their supply, and its payment vouchers. */
		'self_invoice',
		'self_invoice_cancelled',
		'self_invoice_payment',
		'self_invoice_payment_cancelled',
		/** Brief 25 EB: a bill for services or expenses, and the payment vouchers that paid it. */
		'expense_bill',
		'expense_bill_cancelled',
		'expense_bill_payment',
		'expense_bill_payment_cancelled',
		/** A bill still unpaid when the books started, and the payment vouchers that paid it. */
		'opening_bill',
		'opening_bill_payment',
		'opening_bill_payment_cancelled',
		/** A bill set against money its supplier was paid ahead; and its undo on a purchase entry or an opening bill. */
		'advance_set_off',
		'advance_set_off_undone',
		/** A set-off against what the same business owes us, on one paper; and its undo. */
		'business_set_off',
		'business_set_off_undone',
	]),
	documentId: Id,
	documentNumber: z.string(),
	details: z.string(),
	billINR: PriceINR,
	paidOrCreditedINR: PriceINR,
	balanceINR: z.number(),
});
export type SupplierStatementRow = z.infer<typeof SupplierStatementRow>;

export const SupplierSummary = z.object({
	supplier: Supplier,
	owedINR: z.number(),
	owedBills: z.number().int(),
	nextDueOn: IsoDate.nullable(),
	boughtThisYearINR: PriceINR,
	entriesThisYear: z.number().int(),
	returnedThisYearINR: PriceINR,
	debitNotesThisYear: z.number().int(),
	oldestUnpaidDays: z.number().int().nullable(),
	statement: z.array(SupplierStatementRow),
});
export type SupplierSummary = z.infer<typeof SupplierSummary>;

/* --------------------------------------------------------- lines shared by documents */

/** A product or variant as a purchase line picks it (search results, scanner, their code). */
export const PurchaseItemOption = z.object({
	productId: Id,
	variantId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	imageUrl: z.string().nullable(),
	soldBy: z.enum(['piece', 'metre']),
	status: z.string(),
	/** True when the product cannot take stock: discontinued, or a bundle. */
	blocked: z.enum(['discontinued', 'bundle']).nullable(),
	/** Shown greyed with a warning: disabled products can still take stock. */
	disabled: z.boolean(),
	hsnCode: z.string().nullable(),
	sellingPriceINR: PriceINR,
	mrpINR: PriceINR.nullable(),
	onHand: StockUnits,
	lastCostINR: PriceINR.nullable(),
	lastEntryNumber: z.string().nullable(),
	supplierItemCode: z.string().nullable(),
	/** Variants of the same product, for the variant grid (p04). */
	variantCount: z.number().int(),
});
export type PurchaseItemOption = z.infer<typeof PurchaseItemOption>;

export const PurchaseItemSearchQuery = z.object({
	q: z.string().trim().min(1).max(100),
	supplierId: Id.optional(),
	limit: z.coerce.number().int().min(1).max(20).default(8),
});
export type PurchaseItemSearchQuery = z.infer<typeof PurchaseItemSearchQuery>;

export const VariantGridQuery = z.object({ supplierId: Id.optional() });

/** Item details for lines that arrive as variant ids (an order's receive draft, a copied entry). */
export const PurchaseItemsByVariantQuery = z.object({
	ids: z
		.string()
		.trim()
		.min(1)
		.transform((value) => [
			...new Set(
				value
					.split(',')
					.map((id) => id.trim())
					.filter(Boolean),
			),
		])
		.pipe(z.array(Id).min(1).max(200)),
	supplierId: Id.optional(),
});
export type PurchaseItemsByVariantQuery = z.infer<typeof PurchaseItemsByVariantQuery>;
export type VariantGridQuery = z.infer<typeof VariantGridQuery>;

export const DraftProductDefaultsQuery = z.object({ categoryId: Id });
export type DraftProductDefaultsQuery = z.infer<typeof DraftProductDefaultsQuery>;

/* ------------------------------------------------------------------ purchase locations */

/**
 * A location a purchase may name (brief "Locations, refunds and money from abroad" §1, approved 2026-12-07): one of
 * the reader's active locations that hold stock, as the purchase order's Deliver to, the entry's Received at and the
 * return's Sent from list them. No stock value or settings: purchase staff see it without Settings rights.
 */
export const PurchasePlace = z.object({
	id: Id,
	name: z.string(),
	shortCode: z.string(),
	address: z.string(),
	city: z.string(),
	stateCode: GstStateCode,
	pin: z.string(),
	/** It bills under its own GST registration: a bill to it follows its State (Agartala, Tripura). */
	ownGstin: z.boolean(),
	/** The default stock location. */
	isDefault: z.boolean(),
});
export type PurchasePlace = z.infer<typeof PurchasePlace>;

/* ------------------------------------------------------------------ purchase orders */

export const PurchaseOrderStatus = z.enum(['draft', 'sent', 'part_received', 'received', 'closed_short', 'cancelled']);
export type PurchaseOrderStatus = z.infer<typeof PurchaseOrderStatus>;

export const PurchaseOrderLine = z.object({
	lineId: Id,
	productId: Id,
	variantId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	soldBy: z.enum(['piece', 'metre']),
	supplierItemCode: z.string().nullable(),
	quantity: PositiveUnits,
	/** Null until somebody types it: a draft made from the re-order list for an item whose last price isn't known. */
	agreedPriceINR: PriceINR.nullable(),
	/**
	 * For the order's GST estimate only; the supplier's bill sets the real tax. The rate of the item's own HSN at the
	 * agreed price on the day the order is saved; null while the price or the HSN is missing.
	 */
	gstRatePct: z.number().min(0).max(40).nullable(),
	/** The HSN that rate is read by: copied from the item at each save of the draft, and kept as sent from then on. */
	productHsn: z.string().nullish(),
	/** What the item cost last time, before GST; null when that isn't known. */
	lastCostINR: PriceINR.nullable(),
	receivedQuantity: NonNegativeUnits,
	/** The entries that brought this line's goods (po04 "Received on"). */
	receivedOn: z
		.array(z.object({ entryId: Id, number: z.string().nullable(), quantity: z.number().int() }))
		.default([]),
	/**
	 * Customer backorder lines this order line covers (owner decision OD2, 2026-11-17). Kept from
	 * the start so the Backorders screen and picker (their own brief) need no migration; empty
	 * until they are built.
	 */
	backorderLineIds: z.array(Id).default([]),
});
export type PurchaseOrderLine = z.infer<typeof PurchaseOrderLine>;

/**
 * C-04: the supplier as a purchase paper was issued to them (legal name, GSTIN and State, address, phone, email).
 * Copied value: kept as issued on purpose. It is written in the transaction that posts or sends the paper (a purchase
 * order on its first send) and never refreshed from the supplier record, so a re-print shows the party the paper went
 * to. `copied` is `atIssue` for one written then, `atMigration` for one release step 0079 wrote later from the supplier
 * record as it stood on that day (a paper issued before the block existed).
 */
export const SupplierOnPaper = z.object({
	legalName: z.string(),
	gstin: z.string().nullable(),
	stateCode: z.string(),
	stateName: z.string(),
	address: z.object({ line: z.string(), city: z.string(), pin: z.string() }),
	phone: z.string().nullable(),
	email: z.string().nullable(),
	/** `beforeChange`: a draft that was left out when the supplier's details changed goes out with the ones from before. */
	copied: z.enum(['atIssue', 'atMigration', 'beforeChange']),
});
export type SupplierOnPaper = z.infer<typeof SupplierOnPaper>;

export const PurchaseOrder = z.object({
	id: Id,
	number: z.string(),
	status: PurchaseOrderStatus,
	supplierId: Id,
	supplierName: z.string(),
	expectedBy: IsoDate,
	/**
	 * The address printed as Deliver to. Worked out from `deliverToLocationId` when the order is saved; an order made
	 * before purchases were tied to a location keeps the text typed then (brief "Locations, refunds and money from
	 * abroad" §1, approved 2026-12-07).
	 */
	deliverTo: z.string(),
	/** Where the goods are to arrive: one of the business's locations (§1). Null only on orders made before it. */
	deliverToLocationId: Id.nullable().default(null),
	noteToSupplier: z.string().nullable(),
	internalNote: z.string().nullable(),
	lines: z.array(PurchaseOrderLine),
	orderedValueINR: PriceINR,
	estimatedGstINR: PriceINR,
	sentAt: IsoDateTime.nullable(),
	sentVia: z.enum(['email', 'pdf']).nullable(),
	sentBy: Id.nullable(),
	/** The shop details printed when it was sent (R3-1): its PDF always shows these. */
	shopSnapshot: ShopOnDocument.nullable().default(null),
	/** C-04: the supplier as the order was first sent to them; a re-send and every later print show it. */
	supplierOnPaper: SupplierOnPaper.nullable().optional(),
	/** Ticked when the supplier's details changed: the next sending carries the ones of its day. */
	sendNewDetails: z.boolean().optional(),
	closedAt: IsoDateTime.nullable(),
	closedReason: z.string().nullable(),
	linkedEntryIds: z.array(Id),
	late: z.boolean(),
	createdBy: Id.nullable(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	/** Who saved last: named when a stale save is refused. */
	updatedBy: Id.nullable().default(null),
	version: z.number().int(),
});
export type PurchaseOrder = z.infer<typeof PurchaseOrder>;

export const PurchaseOrderLineWrite = z.object({
	lineId: Id.optional(),
	variantId: Id,
	quantity: EnteredUnits,
	/** Null: not agreed yet. The draft is kept, and can't be sent before it is typed. */
	agreedPriceINR: EnteredUnitPriceINR.nullable(),
	/** For the estimate only. Null or left out: the server reads the rate of the item's own HSN. */
	gstRatePct: z.number().min(0).max(40).nullable().default(null),
	supplierItemCode: OptionalText(60),
	/** Backorder lines this line covers (OD2); the Backorders screen fills it. */
	backorderLineIds: z.array(Id).max(500).default([]),
});
export type PurchaseOrderLineWrite = z.infer<typeof PurchaseOrderLineWrite>;

export const PurchaseOrderWrite = z.object({
	supplierId: Id,
	expectedBy: IsoDate,
	/** §1: the location the goods go to; the printed address comes from it. */
	deliverToLocationId: Id,
	noteToSupplier: OptionalText(1000),
	internalNote: OptionalText(1000),
	lines: z.array(PurchaseOrderLineWrite).max(500),
	/** The version the form loaded; a stale save is refused (two people on one draft). */
	version: z.number().int().optional(),
});
export type PurchaseOrderWrite = z.infer<typeof PurchaseOrderWrite>;

/** `PUT /admin/purchase-orders/:id`: a change always names the version the form loaded. */
export const PurchaseOrderUpdate = PurchaseOrderWrite.extend({ version: z.number().int() });
export type PurchaseOrderUpdate = z.infer<typeof PurchaseOrderUpdate>;

export const PurchaseOrderSend = z.object({
	via: z.enum(['email', 'pdf']),
	mailboxId: Id.optional(),
	/** One of the mailbox's send-as addresses. */
	from: z.string().trim().email().optional(),
	to: z.array(z.string().trim().email()).max(10).default([]),
	subject: z.string().trim().max(200).default(''),
	message: z.string().trim().max(5000).default(''),
});
export type PurchaseOrderSend = z.infer<typeof PurchaseOrderSend>;

export const PurchaseOrderListQuery = z.object({
	q: z.string().trim().max(100).optional(),
	filter: z.enum(['all', 'draft', 'sent', 'part_received', 'late', 'closed']).default('all'),
	/** The purchase entry's order picker: one supplier's orders (p02, po04b). */
	supplierId: Id.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type PurchaseOrderListQuery = z.infer<typeof PurchaseOrderListQuery>;

export const PurchaseOrderClose = z.object({ reason: z.string().trim().min(3).max(500) });
export type PurchaseOrderClose = z.infer<typeof PurchaseOrderClose>;

export const PurchaseOrderListResponse = z.object({
	items: z.array(PurchaseOrder),
	total: z.number().int(),
	counts: z.record(z.string(), z.number().int()),
});
export type PurchaseOrderListResponse = z.infer<typeof PurchaseOrderListResponse>;

/* ------------------------------------------------------------------ purchase entries */

/** Draft → Goods checked → Posted (stock in) → Void (only while nothing from it has moved on). */
export const PurchaseEntryStatus = z.enum(['draft', 'checked', 'posted', 'void']);
export type PurchaseEntryStatus = z.infer<typeof PurchaseEntryStatus>;

export const PaymentStatus = z.enum(['unpaid', 'part_paid', 'paid']);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

export const DamageReason = z.enum(['damaged_on_arrival', 'wrong_item', 'other']);
export type DamageReason = z.infer<typeof DamageReason>;

/** A warning the screen shows while typing; posting records the ones accepted (p06, p10b). */
export const PurchaseWarning = z.object({
	code: z.enum([
		'price_jump',
		'margin_floor',
		'hsn_mismatch',
		/** Brief 26 B12: the bill's GST rate is not the one our product carries. */
		'rate_mismatch',
		'disabled_product',
		'not_ordered',
		'date_order',
		'bill_in_future',
		/** P07: same supplier, same total and date, a different bill number. */
		'lookalike_bill',
		/** MC-03 (rule 46(b)): the supplier's same bill number in another financial year; allowed, worth a look. */
		'bill_seen_other_year',
	]),
	lineId: Id.nullable(),
	detail: z.string(),
	values: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).default({}),
});
export type PurchaseWarning = z.infer<typeof PurchaseWarning>;

/**
 * A warning's identity: its code and its line (blank for the whole bill). Posting sends the keys of the warnings the
 * poster saw, and the API compares them with the current ones, so the admin and the API must build them the same way.
 */
export const purchaseWarningKey = (warning: Pick<PurchaseWarning, 'code' | 'lineId'>): string =>
	`${warning.code}:${warning.lineId ?? ''}`;

export const PurchaseEntryLine = z.object({
	lineId: Id,
	productId: Id,
	variantId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	soldBy: z.enum(['piece', 'metre']),
	imageUrl: z.string().nullable(),
	supplierItemCode: z.string().nullable(),
	/** HSN as printed on the supplier's bill; the product keeps its own. */
	hsnOnBill: z.string().nullable(),
	productHsn: z.string().nullable(),
	gstRatePct: z.number().min(0).max(40),
	/** Brief 26 B12: the line as the supplier described it on the bill. */
	descriptionOnBill: z.string().nullable().default(null),
	/** B12: the GST rate our product carries (its HSN and price); null when unknown. */
	productRatePct: z.number().nullable().default(null),
	/** B12: why the bill's HSN or rate differs from our product's (needed before Post; read by the CA). */
	differReason: z.string().nullable().default(null),
	quantity: PositiveUnits,
	/** As on the bill: before GST, or including GST when the entry says so. */
	unitPriceINR: PriceINR,
	freeOnBill: z.boolean(),
	purchaseOrderLineId: Id.nullable(),
	notOrdered: z.boolean(),
	/** Goods check (p08): good + damaged + missing = quantity. */
	accepted: NonNegativeUnits.nullable(),
	damaged: NonNegativeUnits,
	missing: NonNegativeUnits,
	damageReason: DamageReason.nullable(),
	damageNote: z.string().nullable(),
	damagePhotoAssetIds: z.array(Id),
	/** Worked out by the server. */
	taxableINR: PriceINR,
	taxINR: PriceINR,
	lineTotalINR: PriceINR,
	freightShareINR: PriceINR,
	/**
	 * The price before GST for one piece or metre, whether the bill printed it with GST or without: what the next
	 * purchase of the item reads as its last price. Worked out from the line itself at each save, and kept as posted.
	 * Absent on a line nobody has worked it out for; readers then know no last price.
	 */
	unitPriceExGstINR: PriceINR.nullish(),
	/** Cost into stock per piece or metre; null for anyone without `stock.cost` (P8). */
	unitCostINR: z.number().nullable(),
	sellingPriceINR: PriceINR,
	marginPct: z.number().nullable(),
	/** What the item cost last time, before GST; null when that isn't known. */
	lastCostINR: PriceINR.nullable(),
	costLayerId: Id.nullable(),
});
export type PurchaseEntryLine = z.infer<typeof PurchaseEntryLine>;

export const PurchaseEntryTotals = z.object({
	linesINR: PriceINR,
	freightINR: PriceINR,
	taxableINR: PriceINR,
	cgstINR: PriceINR,
	sgstINR: PriceINR,
	igstINR: PriceINR,
	roundOffINR: z.number(),
	totalINR: PriceINR,
	/** The total typed from the paper, and whether it matches within ₹1. */
	printedTotalINR: PriceINR.nullable(),
	matchesPrinted: z.boolean(),
	differenceINR: z.number(),
	pieces: z.number().int(),
	/** Null for anyone without `stock.cost` (P8). */
	costIntoStockINR: z.number().nullable(),
});
export type PurchaseEntryTotals = z.infer<typeof PurchaseEntryTotals>;

/**
 * What a set-off between a business's customer account and its supplier account settled of one paper of ours to pay (a
 * purchase entry, an expense bill, a self-invoice): one more payment of that paper, with no money moved. Copied values,
 * written in the set-off's own transaction and never edited: the set-off's id, its number, its day and this paper's
 * part (TDS deducted with it included, as it is in `paidINR`). An undo marks the row in its own transaction, so what the
 * paper was settled by on a past day can still be read.
 */
export const BusinessSetOffShare = z.object({
	setOffId: Id,
	number: z.string(),
	date: IsoDate,
	amountINR: z.number().positive(),
	/** Settled from money paid to the supplier ahead, not against what they owe us. */
	from: z.literal('advance').optional(),
	/** On a customer's opening bill settled by a receipt: how much of it was cash (the limit on cash from one person). */
	cashINR: z.number().positive().optional(),
	/** The set-off was undone: the day, why, who, and the number of the entry that turned it round. */
	undone: z
		.object({ on: IsoDate, reason: z.string(), at: IsoDateTime, by: Id.nullable(), number: z.string().nullable() })
		.optional(),
});
export type BusinessSetOffShare = z.infer<typeof BusinessSetOffShare>;

/**
 * One item of a bill entered after a stock count that had its goods in hand already (developer, 26 Dec 2026). The bill
 * took the place of `units` the count had found over, so they are counted once, at the bill's cost.
 */
export const EntryAgainstCount = z.object({
	countId: Id,
	/** Copied values, kept as issued on purpose: the count's number and the day the item was counted. */
	number: z.string(),
	day: IsoDate,
	variantId: Id,
	units: z.number().int().positive(),
	/** What of the count's gain was turned back; null for anyone without `stock.cost`. */
	gainINR: z.number().nonnegative().nullable(),
	/** The count's cost layer they came off, and the bill's layers that stand in for those already gone from it. */
	countLayerId: Id,
	swapped: z.array(z.object({ layerId: Id, units: z.number().int().positive() })),
});
export type EntryAgainstCount = z.infer<typeof EntryAgainstCount>;

/** An item of a bill that a stock count after its goods' day didn't see: it came into stock, and is counted again. */
export const EntryCountAgain = z.object({
	variantId: Id,
	units: z.number().int().positive(),
	countId: Id,
	/** Copied values, kept as issued on purpose: the count's number and the day the item was counted. */
	countNumber: z.string(),
	countDay: IsoDate,
	/** The posted count that counted it since, set and taken off in that count's own transaction; null while it waits. */
	countedIn: Id.nullable(),
});
export type EntryCountAgain = z.infer<typeof EntryCountAgain>;

export const PurchaseEntry = z.object({
	id: Id,
	number: z.string().nullable(),
	status: PurchaseEntryStatus,
	paymentStatus: PaymentStatus,
	supplierId: Id,
	supplierName: z.string(),
	supplierGstin: z.string().nullable(),
	supplierStateCode: z.string(),
	supplierKind: SupplierKind,
	/** C-04: the supplier as the entry was posted; its goods receipt prints it. Absent before posting. */
	supplierOnPaper: SupplierOnPaper.nullable().optional(),
	taxType: PurchaseTaxType,
	purchaseOrderId: Id.nullable(),
	purchaseOrderNumber: z.string().nullable(),
	billNumber: z.string(),
	billDate: IsoDate,
	goodsReceivedOn: IsoDate,
	/**
	 * Received at (§1, approved 2026-12-07): the location the goods came in at. Posting puts the stock, its cost layers
	 * and the journal lines there, and the tax follows that location's GST registration. Null only on entries made
	 * before it.
	 */
	locationId: Id.nullable().default(null),
	pricesIncludeGst: z.boolean(),
	freightINR: PriceINR,
	/** Owner lock (12 Dec 2026): a technical bound only; the API checks the rate against RS-GST’s dated `gst_rate` list. */
	freightGstRatePct: z.number().min(0).max(100),
	roundOffINR: z.number(),
	billAttachment: z.object({ assetId: Id, name: z.string(), url: z.string().nullable() }).nullable(),
	lines: z.array(PurchaseEntryLine),
	totals: PurchaseEntryTotals,
	warnings: z.array(PurchaseWarning),
	acceptedWarnings: z.array(PurchaseWarning),
	/** ITC claimable: cost goes into stock before GST (P5). */
	itcClaimable: z.boolean(),
	dueOn: IsoDate,
	paidINR: PriceINR,
	/**
	 * Net credit from debit notes on this entry: sent debit notes, less refunds the supplier paid
	 * back and claims written off. Left to pay = total − paid − credited.
	 */
	creditedINR: z.number().default(0),
	/** Set-offs against what the same business owes us (counted in `paidINR`). */
	businessSetOffs: z.array(BusinessSetOffShare).optional(),
	createdBy: Id.nullable(),
	checkedBy: Id.nullable(),
	checkedAt: IsoDateTime.nullable(),
	postedBy: Id.nullable(),
	postedAt: IsoDateTime.nullable(),
	voidedBy: Id.nullable(),
	voidedAt: IsoDateTime.nullable(),
	voidReason: z.string().nullable(),
	returnDraftIds: z.array(Id),
	/** The stock counts that had its goods already, as pieces found over, and what each gave up to it. */
	againstCounts: z.array(EntryAgainstCount).optional(),
	/** Its items a stock count after the goods' day didn't see: on the list to count again until one counts them. */
	countAgain: z.array(EntryCountAgain).optional(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable().default(null),
	version: z.number().int(),
});
export type PurchaseEntry = z.infer<typeof PurchaseEntry>;

/**
 * A-21: where a posted entry booked late sits in the books, worked out when the entry is read and never stored: the day
 * its entry in the books is dated when that is not the day the goods were received, and the day its input tax was
 * claimed when the tax waited on "GST input awaiting claim". Null on an entry booked on its own day with its tax.
 */
export const PurchaseEntryBooked = z.object({ on: IsoDate, inputTaxClaimedOn: IsoDate.nullable() });
export type PurchaseEntryBooked = z.infer<typeof PurchaseEntryBooked>;

/** A month in a purchase's answer, `YYYY-MM`: worked out here and never sent in, so a person is never refused by it. */
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/**
 * The two places a supplier's bill goes, which a late one can part (developer, 26 Dec 2026): its day in the books and the
 * return its GST credit is claimed in. Worked out each time it is read, never kept.
 */
export const PurchaseTwoPlaces = z.object({
	/** The day the goods came, while the books take it there; null when they don't, and before they are set up. */
	booksOn: IsoDate.nullable(),
	/** Whether that day's month still takes purchases (a posted bill's month may have been shut since). */
	booksOpen: z.boolean(),
	/** The return its credit is claimed in (a quarter by its last month); null with no credit, or none left to claim. */
	creditIn: Month.nullable(),
	/** The return its credit would have been in, filed already; null when it goes there. */
	filedMonth: Month.nullable(),
});
export type PurchaseTwoPlaces = z.infer<typeof PurchaseTwoPlaces>;

/** The two days of a bill being entered; the credit needs its supplier and the place its goods came to as well. */
export const PurchaseTwoPlacesQuery = z.object({
	billDate: IsoDate,
	goodsReceivedOn: IsoDate,
	supplierId: Id.optional(),
	locationId: Id.optional(),
});
export type PurchaseTwoPlacesQuery = z.infer<typeof PurchaseTwoPlacesQuery>;

/** One entry as its page reads it: the entry, where a late one was booked, and a posted one's two places. */
export const PurchaseEntryRead = PurchaseEntry.extend({
	booked: PurchaseEntryBooked.nullable().default(null),
	twoPlaces: PurchaseTwoPlaces.nullable().default(null),
});
export type PurchaseEntryRead = z.infer<typeof PurchaseEntryRead>;

export const PurchaseEntryLineWrite = z.object({
	lineId: Id.optional(),
	variantId: Id,
	quantity: EnteredUnits,
	unitPriceINR: EnteredUnitPriceINR,
	freeOnBill: z.boolean().default(false),
	hsnOnBill: z
		.string()
		.trim()
		.transform((value) => (value.length ? value : null))
		.pipe(HsnCode.nullable())
		.nullable()
		.default(null),
	gstRatePct: z.number().min(0).max(40),
	supplierItemCode: OptionalText(60),
	purchaseOrderLineId: Id.nullable().default(null),
	/** Brief 26 B12: the line as billed, and why it differs from our product when it does. */
	descriptionOnBill: OptionalText(200),
	differReason: OptionalText(300),
});
export type PurchaseEntryLineWrite = z.infer<typeof PurchaseEntryLineWrite>;

/** Brief 26 B12: the CA's review list: posted bill lines whose HSN or GST rate differs from our product's. */
export const PurchaseDifferenceQuery = z.object({ from: IsoDate, to: IsoDate });
export type PurchaseDifferenceQuery = z.infer<typeof PurchaseDifferenceQuery>;

export const PurchaseDifference = z.object({
	entryId: Id,
	entryNumber: z.string(),
	supplierName: z.string(),
	billNumber: z.string(),
	billDate: IsoDate,
	lineId: Id,
	title: z.string(),
	descriptionOnBill: z.string().nullable(),
	hsnOnBill: z.string().nullable(),
	rateOnBill: z.number(),
	productHsn: z.string().nullable(),
	productRatePct: z.number().nullable(),
	differReason: z.string().nullable(),
});
export type PurchaseDifference = z.infer<typeof PurchaseDifference>;

export const PurchaseEntryWrite = z.object({
	supplierId: Id,
	purchaseOrderId: Id.nullable().default(null),
	billNumber: z.string().trim().min(1).max(40),
	billDate: IsoDate,
	goodsReceivedOn: IsoDate,
	/** §1 Received at: required to save; left out, the purchase order's Deliver to is taken. */
	locationId: Id.nullable().default(null),
	pricesIncludeGst: z.boolean().default(false),
	freightINR: EnteredBillINR.default(0),
	/** Owner lock (12 Dec 2026): a technical bound only; the API checks the rate against RS-GST’s dated `gst_rate` list. */
	freightGstRatePct: z.number().min(0).max(100).default(0),
	roundOffINR: z.number().min(-10).max(10).refine(hasAtMostTwoDecimals, { message: 'two_decimals' }).default(0),
	printedTotalINR: EnteredBillINR.nullable().default(null),
	billAttachmentAssetId: Id.nullable().default(null),
	lines: z.array(PurchaseEntryLineWrite).max(500),
	version: z.number().int().optional(),
});
export type PurchaseEntryWrite = z.infer<typeof PurchaseEntryWrite>;

/**
 * An entry's form filled from a purchase order: what is still to come, at the order's own prices and rates. A price or a
 * rate the order doesn't have is null, never 0, and the form asks the person for it.
 */
export const PurchaseReceiveDraft = PurchaseEntryWrite.extend({
	lines: z.array(
		PurchaseEntryLineWrite.extend({
			unitPriceINR: EnteredUnitPriceINR.nullable(),
			gstRatePct: z.number().min(0).max(40).nullable(),
		}),
	),
});
export type PurchaseReceiveDraft = z.infer<typeof PurchaseReceiveDraft>;

/** The goods check (p08, g01): per line, good / damaged / missing, with a reason when not good. */
export const PurchaseGoodsCheck = z.object({
	lines: z.array(
		z.object({
			lineId: Id,
			accepted: NonNegativeUnits,
			damaged: NonNegativeUnits,
			missing: NonNegativeUnits,
			damageReason: DamageReason.nullable().default(null),
			damageNote: OptionalText(500),
			damagePhotoAssetIds: z.array(Id).max(6).default([]),
		}),
	),
	version: z.number().int().optional(),
});
export type PurchaseGoodsCheck = z.infer<typeof PurchaseGoodsCheck>;

export const PurchasePost = z.object({
	/** The keys (`purchaseWarningKey`) of the warnings the poster saw and accepted; the server checks they are the current ones. */
	acceptWarningCodes: z.array(z.string()).default([]),
	requestKey: z.string().min(8).max(80),
	version: z.number().int().optional(),
	/**
	 * The late-document rule (contracts `LateDocumentChoice`): the first open day the poster was offered and accepted
	 * when the goods-received month is shut for purchases. The entry keeps its bill and goods-received dates.
	 */
	bookOn: IsoDate.nullable().optional(),
	/**
	 * Whether goods that came on the very day of a stock count were counted. Asked only when that count found some of
	 * them over; the preview says so (`PurchaseCountMet.asks`), and posting without the answer is refused.
	 */
	counted: z.boolean().nullable().optional(),
});
export type PurchasePost = z.infer<typeof PurchasePost>;

/** The answer the posting window already has, for its preview. */
export const PurchasePostPreviewQuery = z.object({ counted: z.enum(['true', 'false']).optional() });
export type PurchasePostPreviewQuery = z.infer<typeof PurchasePostPreviewQuery>;

/** An item of the bill that a posted stock count counted on or after the day its goods came, before it is posted. */
export const PurchaseCountMet = z.object({
	variantId: Id,
	sku: z.string(),
	soldBy: z.enum(['piece', 'metre']),
	/** How many of it the bill brings. */
	units: z.number().int().positive(),
	/** The count, and the day it counted the item. */
	number: z.string(),
	day: IsoDate,
	/** What the count still has over, what of it the bill takes the place of, and what the count didn't see. */
	found: z.number().int().nonnegative(),
	takes: z.number().int().nonnegative(),
	unseen: z.number().int().nonnegative(),
	/** The count's gain on `takes`, turned back; null for anyone without `stock.cost`. */
	gainINR: z.number().nonnegative().nullable(),
	/** The goods came on the count's own day and it found some over: a person says whether they were counted. */
	asks: z.boolean(),
});
export type PurchaseCountMet = z.infer<typeof PurchaseCountMet>;

/** One item to count again: goods a stock count didn't see, whose bill was entered after it. */
export const CountAgainItem = z.object({
	item: PurchaseItemOption,
	locationId: Id.nullable(),
	units: z.number().int().positive(),
	entryId: Id,
	entryNumber: z.string().nullable(),
	goodsOn: IsoDate,
	countNumber: z.string(),
	countDay: IsoDate,
});
export type CountAgainItem = z.infer<typeof CountAgainItem>;

export const PurchaseVoid = z.object({ reason: z.string().trim().min(3).max(500) });
export type PurchaseVoid = z.infer<typeof PurchaseVoid>;

/** Why a void is refused: which pieces have moved on, and where to (p12). */
export const VoidBlocker = z.object({
	sku: z.string(),
	soldUnits: z.number().int(),
	reservedUnits: z.number().int(),
	returnedUnits: z.number().int(),
	documents: z.array(z.string()),
});
export type VoidBlocker = z.infer<typeof VoidBlocker>;

export const PurchaseEntryListQuery = z.object({
	q: z.string().trim().max(100).optional(),
	filter: z.enum(['all', 'draft', 'checked', 'unpaid', 'void']).default('all'),
	supplierId: Id.optional(),
	from: IsoDate.optional(),
	to: IsoDate.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type PurchaseEntryListQuery = z.infer<typeof PurchaseEntryListQuery>;

export const PurchaseEntryListRow = PurchaseEntry.pick({
	id: true,
	number: true,
	status: true,
	paymentStatus: true,
	supplierId: true,
	supplierName: true,
	billNumber: true,
	billDate: true,
	dueOn: true,
	paidINR: true,
	createdAt: true,
}).extend({
	pieces: z.number().int(),
	/** The bill before GST: what TDS is worked on when it is paid from the supplier's page. */
	taxableINR: PriceINR,
	totalINR: PriceINR,
	/** Still to pay after payments and settled debit notes (0 for drafts and void entries). */
	leftINR: z.number(),
});
export type PurchaseEntryListRow = z.infer<typeof PurchaseEntryListRow>;

export const PurchaseEntryListResponse = z.object({
	items: z.array(PurchaseEntryListRow),
	total: z.number().int(),
	counts: z.record(z.string(), z.number().int()),
	tiles: z.object({
		boughtThisMonthINR: PriceINR,
		postedThisMonth: z.number().int(),
		piecesThisMonth: z.number().int(),
		owedINR: PriceINR,
		owedBills: z.number().int(),
		dueIn7DaysINR: PriceINR,
		dueIn7DaysNext: z.object({ supplierName: z.string(), dueOn: IsoDate }).nullable(),
		drafts: z.number().int(),
	}),
});
export type PurchaseEntryListResponse = z.infer<typeof PurchaseEntryListResponse>;

/** A spreadsheet of lines from a supplier (p13), read in the browser and sent as rows. */
export const PurchaseImportRow = z.object({
	row: z.number().int().positive(),
	code: z.string().trim().max(80),
	quantity: z.number(),
	unitPriceINR: z.number(),
	hsn: z.string().trim().max(10).default(''),
	/** Null when the sheet gives none; below nothing when it gives one that can't be read, which is named as a problem. */
	gstRatePct: z.number().nullable().default(null),
});
export type PurchaseImportRow = z.infer<typeof PurchaseImportRow>;
export const PurchaseImportRequest = z.object({ supplierId: Id, rows: z.array(PurchaseImportRow).max(2000) });
export type PurchaseImportRequest = z.infer<typeof PurchaseImportRequest>;

export const PurchaseImportResult = z.object({
	rows: z.array(
		z.object({
			row: z.number().int(),
			code: z.string(),
			result: z.enum(['ready', 'needs_product', 'problem']),
			problem: z
				.enum([
					'repeated_at_other_price',
					'quantity_below_one',
					'price_invalid',
					'gst_rate_invalid',
					'blocked_product',
				])
				.nullable(),
			match: PurchaseItemOption.nullable(),
			quantity: z.number(),
			unitPriceINR: z.number(),
			hsn: z.string(),
			gstRatePct: z.number().nullable(),
		}),
	),
	counts: z.object({ ready: z.number().int(), needsProduct: z.number().int(), problems: z.number().int() }),
});
export type PurchaseImportResult = z.infer<typeof PurchaseImportResult>;

/** A draft product made from a purchase line (p05): the minimum the bill needs. */
export const DraftProductFromLine = z.object({
	name: z.string().trim().min(1).max(200),
	categoryId: Id,
	sellingPriceINR: z.number().int().positive(),
	mrpINR: z.number().int().positive().nullable().default(null),
	supplierId: Id.optional(),
	supplierItemCode: OptionalText(60),
	soldBy: z.enum(['piece', 'metre']).default('piece'),
	/** Typed only when the category has no numbered SKUs yet; otherwise its own prefix is used. */
	skuPrefix: z
		.string()
		.trim()
		.max(20)
		.regex(/^[A-Za-z0-9-]*$/, { message: 'sku_prefix_shape' })
		.nullable()
		.default(null),
});
export type DraftProductFromLine = z.infer<typeof DraftProductFromLine>;

/* ------------------------------------------------------------------ payments */

/**
 * Brief 26 B2: a payment's TDS as the pay pop-ups send it: the section (any of its entries in the TDS sections rule
 * set, RS-TDS) and what it is worked on (the bill before GST). The server works out the rate and the amount.
 */
export const TdsOnPayment = z.object({
	key: z.string().trim().min(1).max(60),
	baseINR: EnteredINR.refine((value) => value > 0, { message: 'tds_base_positive' }),
	/** MC-01, 194-IB: this payment is the tenancy's last month, when the year's TDS is deducted. */
	tenancyEnds: z.boolean().optional(),
});
export type TdsOnPayment = z.infer<typeof TdsOnPayment>;

export const PaymentMode = z.enum(['bank_transfer', 'upi', 'cheque', 'cash']);
export type PaymentMode = z.infer<typeof PaymentMode>;

/**
 * Audit A-70 (owner, 24 Dec 2026): cash paid to one person above the day's limit (rule data, by the payment's own day)
 * is recorded only with an answer: the key of one of the exceptions the law allows (RS-CASH-EXCEPTIONS), or
 * `not_deductible`: paid anyway, and not counted as an expense for income tax.
 */
export const CASH_NOT_DEDUCTIBLE = 'not_deductible';
export const CashOverLimitPick = z.string().trim().min(1).max(60);
export type CashOverLimitPick = z.infer<typeof CashOverLimitPick>;

/** The answer as the payment keeps it: what was picked, the limit it passed, who answered and when. */
export const CashOverLimit = z.object({
	/** Copied value: the exception as its rule stood on the payment's day, kept as answered on purpose. Null: not deductible. */
	exception: z
		.object({
			key: z.string(),
			name: z.string(),
			source: z.string(),
			ruleSet: z.string(),
			version: z.number().int().positive(),
		})
		.nullable(),
	limitINR: PriceINR,
	/** Cash the same person had been paid that day before this payment. */
	paidBeforeINR: PriceINR,
	at: IsoDateTime,
	by: Id.nullable(),
});
export type CashOverLimit = z.infer<typeof CashOverLimit>;

/** The limit on cash to one person on a day, and what a payment above it may be answered with. */
export const CashOverLimitChoicesQuery = z.object({
	day: IsoDate,
	/** The person's cash of the day with this payment, in rupees: an exception with a limit of its own stops at it. */
	totalINR: z.coerce.number().nonnegative().max(BOOKS_INR_MAX),
});
export type CashOverLimitChoicesQuery = z.infer<typeof CashOverLimitChoicesQuery>;
export const CashOverLimitChoices = z.object({
	limitINR: PriceINR.nullable(),
	exceptions: z.array(z.object({ key: z.string(), name: z.string() })),
});
export type CashOverLimitChoices = z.infer<typeof CashOverLimitChoices>;

export const SupplierPayment = z.object({
	id: Id,
	supplierId: Id,
	purchaseEntryId: Id,
	amountINR: PriceINR,
	paidOn: IsoDate,
	mode: PaymentMode,
	reference: z.string().nullable(),
	proofAssetId: Id.nullable(),
	createdBy: Id.nullable(),
	createdAt: IsoDateTime,
	reversedAt: IsoDateTime.nullable(),
	reversedBy: Id.nullable(),
	reverseReason: z.string().nullable(),
	/** Brief 26 B2: TDS deducted on top of what was paid; the bill is settled by both. */
	tdsINR: PriceINR.default(0),
	/** A-70: cash above the day's limit for one person: the exception picked, or paid anyway. */
	cashOverLimit: CashOverLimit.nullable().optional(),
	/**
	 * The bank or the cash ledger it left from; null or absent (cash with no box named, or a payment recorded before the
	 * books): where money lands says. Kept as paid on purpose.
	 */
	paidFromLedgerId: Id.nullable().optional(),
});
export type SupplierPayment = z.infer<typeof SupplierPayment>;

export const SupplierPaymentWrite = z.object({
	amountINR: EnteredINR.refine((value) => value > 0, { message: 'amount_positive' }),
	paidOn: IsoDate,
	mode: PaymentMode,
	reference: OptionalText(80),
	proofAssetId: Id.nullable().default(null),
	/** Brief 26 B2: TDS to deduct; `amountINR` is then what reaches the supplier. */
	tds: TdsOnPayment.nullable().default(null),
	/**
	 * Where it left from: the cash ledger (a store's cash box, or Cash) for a payment in cash, the bank or overdraft
	 * ledger for the other ways. Left out, cash is the ledger playing cash, and a bank the only one the books have:
	 * with several, the payment is refused until one is named.
	 */
	paidFromLedgerId: Id.nullable().optional(),
	/** A-70: the answer for cash above the day's limit; left out, such a payment is refused with the figures to ask with. */
	cashOverLimit: CashOverLimitPick.nullable().optional(),
	/**
	 * The late-document rule: the first open day the person accepted when the day the money left lies in a month shut
	 * for its part of the books. The payment keeps its own day; only its entry in the books takes this one. Left out,
	 * a payment in a shut month is refused with the day to offer.
	 */
	bookOn: IsoDate.nullable().optional(),
});
export type SupplierPaymentWrite = z.infer<typeof SupplierPaymentWrite>;

export const SupplierPaymentReverse = z.object({ reason: z.string().trim().min(3).max(500) });
export type SupplierPaymentReverse = z.infer<typeof SupplierPaymentReverse>;

/* ------------------------------------------------------------------ purchase returns */

export const PurchaseReturnReason = z.enum([
	'damaged_on_arrival',
	'wrong_item',
	'short_supplied',
	'quality_after_accepting',
	'extra_sent',
	'other',
]);
export type PurchaseReturnReason = z.infer<typeof PurchaseReturnReason>;

/** Return goods (stock leaves when sent), or a claim for goods that never came (no stock). */
export const PurchaseReturnKind = z.enum(['return_goods', 'short_supply']);
export type PurchaseReturnKind = z.infer<typeof PurchaseReturnKind>;

/** B7-ED5: a sent return with nothing settled can be cancelled; its number stays in the series, marked cancelled. */
export const PurchaseReturnStatus = z.enum(['draft', 'sent', 'settled', 'cancelled']);
export type PurchaseReturnStatus = z.infer<typeof PurchaseReturnStatus>;

export const SettlementHow = z.enum(['credit_note', 'refund', 'later_bill', 'written_off']);
export type SettlementHow = z.infer<typeof SettlementHow>;

export const PurchaseReturnLine = z.object({
	lineId: Id,
	entryLineId: Id,
	productId: Id,
	variantId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	soldBy: z.enum(['piece', 'metre']),
	imageUrl: z.string().nullable(),
	quantity: PositiveUnits,
	unitCostINR: z.number(),
	gstRatePct: z.number(),
	taxableINR: PriceINR,
	taxINR: PriceINR,
	totalINR: PriceINR,
	/**
	 * The cost layers the pieces left when the return was sent, for its undo. Kept as sent on purpose. Absent before
	 * sending, on a return that moved no stock, and on returns sent before it was kept, which took each line from the one
	 * layer its entry had made.
	 */
	drawn: z.array(z.object({ layerId: Id, quantity: PositiveUnits })).optional(),
});
export type PurchaseReturnLine = z.infer<typeof PurchaseReturnLine>;

/**
 * The paper a purchase return's number is issued on (numbering review, 23 Dec 2026, N3; owner: "Their own series").
 * `purchaseReturnNote`: our own commercial paper, titled Purchase return note, in the PR series the company counts.
 * `debitNote`: a return sent before, which keeps its DN number and its Debit note print for ever.
 */
export const PurchaseReturnPaper = z.enum(['debitNote', 'purchaseReturnNote']);
export type PurchaseReturnPaper = z.infer<typeof PurchaseReturnPaper>;

export const PurchaseReturn = z.object({
	id: Id,
	number: z.string().nullable(),
	/**
	 * The paper `number` was issued on, written when the return is sent. Copied value: kept as issued on purpose (an
	 * issued paper is never renumbered or retitled). Absent on a draft; a sent return without it was sent before the PR
	 * series and reads as `debitNote` (release step 0048 writes that on each).
	 */
	paper: PurchaseReturnPaper.optional(),
	kind: PurchaseReturnKind,
	status: PurchaseReturnStatus,
	origin: z.enum(['goods_check', 'manual', 'held', 'ageing']),
	purchaseEntryId: Id,
	purchaseEntryNumber: z.string().nullable(),
	supplierId: Id,
	supplierName: z.string(),
	/** C-04: the supplier as the return was sent; its note and challan print it. Absent on a draft. */
	supplierOnPaper: SupplierOnPaper.nullable().optional(),
	/** Sent from (§1, approved 2026-12-07): the pieces leave this location. Null only on returns made before it. */
	locationId: Id.nullable().default(null),
	taxType: PurchaseTaxType,
	reason: PurchaseReturnReason,
	noteToSupplier: z.string().nullable(),
	photoAssetIds: z.array(Id),
	lines: z.array(PurchaseReturnLine),
	taxableINR: PriceINR,
	cgstINR: PriceINR,
	sgstINR: PriceINR,
	igstINR: PriceINR,
	totalINR: PriceINR,
	challanNumber: z.string().nullable(),
	/**
	 * The GST registration whose Delivery challan series counted `challanNumber` (null: the company has none). Copied
	 * value: kept as issued on purpose, so the challan stays in that registration's series whatever its location's
	 * link says later. Absent on a return with no challan and on one sent before 23 Dec 2026.
	 */
	challanRegistrationId: Id.nullable().optional(),
	courier: z.string().nullable(),
	docket: z.string().nullable(),
	sentAt: IsoDateTime.nullable(),
	sentBy: Id.nullable(),
	/** Each settlement in order: a part settlement leaves the rest open (r04). */
	settlements: z.array(
		z.object({
			id: Id,
			how: SettlementHow,
			reference: z.string().nullable(),
			/** The supplier credit note's own date (it can settle several returns, each keeping its share in `amountINR`). */
			noteDate: IsoDate.nullable().optional(),
			date: IsoDate,
			amountINR: PriceINR,
			attachmentAssetId: Id.nullable(),
			/** A refund: the bank ledger the money arrived in, kept as recorded on purpose; absent on older ones. */
			receivedInLedgerId: Id.nullable().optional(),
			by: Id.nullable(),
			at: IsoDateTime,
		}),
	),
	settledINR: PriceINR,
	settledAt: IsoDateTime.nullable(),
	settledBy: Id.nullable(),
	/**
	 * B7-ED5 (owner, 22 Dec 2026): a sent return with nothing settled, cancelled. `never_left`: sent by mistake or the
	 * pickup never came, the pieces back on the cost layer they left from; `came_back`: the supplier sent them back,
	 * arriving at `locationId` on `on`. Its entry is reversed (`voucherId`, `voucherNumber`); the name of who did it is a
	 * copy kept as on that day on purpose, as a posted document keeps the names of its day.
	 */
	cancellation: z
		.object({
			how: z.enum(['never_left', 'came_back']),
			on: IsoDate,
			locationId: Id.nullable(),
			courier: z.string().default(''),
			reason: z.string(),
			at: IsoDateTime,
			by: Id.nullable(),
			byName: z.string().default(''),
			voucherId: Id.nullable(),
			voucherNumber: z.string().nullable(),
		})
		.nullable()
		.optional(),
	/**
	 * What the goods check kept out, written off because the supplier will neither take it back nor give credit for it
	 * (core `canWriteOffKeptOut`); `status` is then `cancelled`. `id` keys its entries, so a return written off again
	 * after an undo posts new ones; undoing it clears this. The amounts, entry numbers and name are copies kept as on that
	 * day on purpose, as a posted document keeps them.
	 */
	writeOff: z
		.object({
			id: Id,
			on: IsoDate,
			reason: z.string(),
			at: IsoDateTime,
			by: Id.nullable(),
			byName: z.string().default(''),
			/** Out of Stock in hand into Stock loss, and the input tax taken back with it. */
			valueINR: PriceINR,
			inputTaxINR: PriceINR,
			voucherNumbers: z.array(z.string()),
		})
		.nullable()
		.optional(),
	holdId: Id.nullable(),
	createdBy: Id.nullable(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable().default(null),
	version: z.number().int(),
});
export type PurchaseReturn = z.infer<typeof PurchaseReturn>;

/** "The supplier will not take them back", and its undo: each says why. */
export const PurchaseReturnWriteOffWrite = z.object({
	reason: z.string().trim().min(3).max(300),
	version: z.number().int(),
});
export type PurchaseReturnWriteOffWrite = z.infer<typeof PurchaseReturnWriteOffWrite>;

/** What writing off a goods check's return, or undoing that, changes today, and whether the books take it. */
export const PurchaseReturnWriteOffChecks = z.object({
	on: IsoDate,
	booksOpen: z.boolean(),
	valueINR: PriceINR,
	inputTaxINR: PriceINR,
	/** The entries an undo turns round; none before the write-off, or when the books weren't set up then. */
	entries: z.array(z.string()),
	allowed: z.boolean(),
});
export type PurchaseReturnWriteOffChecks = z.infer<typeof PurchaseReturnWriteOffChecks>;

/**
 * B7-ED5: cancel a sent return with nothing settled. `never_left` is dated today; `came_back` the day the goods arrived
 * back (from the day they were sent to today), at a location, with the courier and docket they came by.
 */
export const PurchaseReturnUndoWrite = z.object({
	how: z.enum(['never_left', 'came_back']),
	on: IsoDate.nullable().default(null),
	locationId: Id.nullable().default(null),
	courier: z.string().trim().max(80).default(''),
	reason: z.string().trim().min(3).max(300),
	version: z.number().int(),
});
export type PurchaseReturnUndoWrite = z.infer<typeof PurchaseReturnUndoWrite>;

export const PurchaseReturnUndoQuery = z.object({ on: IsoDate.optional() });
export type PurchaseReturnUndoQuery = z.infer<typeof PurchaseReturnUndoQuery>;

/**
 * B7-ED5: what cancelling a return checks for the day the books would date it: nothing settled with the supplier, the
 * books open (purchases that month, no GSTR-3B or CMP-08 filed for it, stock books not closed), and for goods that
 * never left, the cost layer they left from still there. `entry` names the entry it reverses.
 */
export const PurchaseReturnUndoChecks = z.object({
	on: IsoDate,
	sentOn: IsoDate,
	settled: z.boolean(),
	booksOpen: z.boolean(),
	layerFound: z.boolean(),
	entry: z.string().nullable(),
	itcClaimable: z.boolean(),
	allowed: z.boolean(),
});
export type PurchaseReturnUndoChecks = z.infer<typeof PurchaseReturnUndoChecks>;

export const PurchaseReturnWrite = z.object({
	purchaseEntryId: Id,
	/** §1 Sent from; left out, the entry's Received at. The pieces must be there. */
	locationId: Id.nullable().default(null),
	kind: PurchaseReturnKind.default('return_goods'),
	reason: PurchaseReturnReason,
	noteToSupplier: OptionalText(1000),
	photoAssetIds: z.array(Id).max(10).default([]),
	lines: z
		.array(z.object({ entryLineId: Id, quantity: EnteredUnits }))
		.min(1)
		.max(500),
	holdId: Id.nullable().default(null),
	/**
	 * The goods check's own return drafts the person has seen: a "damaged on arrival" return typed by hand for a line that
	 * one of them covers is refused until it names them, since it takes good pieces out of stock on top of those.
	 */
	acceptedCheckReturnIds: z.array(Id).max(10).default([]),
	version: z.number().int().optional(),
});
export type PurchaseReturnWrite = z.infer<typeof PurchaseReturnWrite>;

/** `PUT /admin/purchase-returns/:id`: a change always names the version the form loaded. */
export const PurchaseReturnUpdate = PurchaseReturnWrite.extend({ version: z.number().int() });
export type PurchaseReturnUpdate = z.infer<typeof PurchaseReturnUpdate>;

export const PurchaseReturnSend = z.object({
	courier: OptionalText(80),
	docket: OptionalText(80),
	requestKey: z.string().min(8).max(80),
});
export type PurchaseReturnSend = z.infer<typeof PurchaseReturnSend>;

export const PurchaseReturnSettle = z.object({
	how: SettlementHow,
	reference: OptionalText(80),
	date: IsoDate,
	/** What this return settles; on a credit note, this return's own share of it. */
	amountINR: EnteredINR,
	attachmentAssetId: Id.nullable().default(null),
	/** Credit note only: the date printed on it; left out, `date`. */
	noteDate: IsoDate.nullable().optional(),
	/**
	 * Credit note only: the total printed on it. The shares of every return it settles never come to more. Left out, the
	 * total kept from its first share, or (never used before) this share alone.
	 */
	noteTotalINR: EnteredBillINR.nullable().optional(),
	/** Refund only: the bank ledger the money arrived in; left out, the only one the books have. */
	receivedInLedgerId: Id.nullable().optional(),
});
export type PurchaseReturnSettle = z.infer<typeof PurchaseReturnSettle>;

/** The supplier's credit note a return is about to be settled with, by its number and own date. */
export const ReturnCreditNoteQuery = z.object({ number: z.string().trim().min(1).max(80), date: IsoDate });
export type ReturnCreditNoteQuery = z.infer<typeof ReturnCreditNoteQuery>;

/** What that credit note already settles: its total, what is left of it, and each return's share. */
export const ReturnCreditNoteUse = z.object({
	number: z.string(),
	/** Null when no total was kept for it yet. */
	totalINR: PriceINR.nullable(),
	usedINR: PriceINR,
	leftINR: PriceINR.nullable(),
	returns: z.array(z.object({ id: Id, number: z.string(), amountINR: PriceINR })),
});
export type ReturnCreditNoteUse = z.infer<typeof ReturnCreditNoteUse>;

export const ReturnableQuery = z.object({
	entryId: Id,
	/** §1: what can go back from this location (the return's Sent from); left out, the entry's Received at. */
	locationId: Id.optional(),
	kind: PurchaseReturnKind.default('return_goods'),
	holdId: Id.optional(),
	excludeReturnId: Id.optional(),
});
export type ReturnableQuery = z.infer<typeof ReturnableQuery>;

/** What a return may take per entry line (r02, r03): received, already returned, free now. */
export const ReturnableLine = z.object({
	entryLineId: Id,
	variantId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	soldBy: z.enum(['piece', 'metre']),
	imageUrl: z.string().nullable(),
	received: z.number().int(),
	returnedBefore: z.number().int(),
	onHand: z.number().int(),
	held: z.number().int(),
	inOrders: z.number().int(),
	freeToReturn: z.number().int(),
	unitCostINR: z.number(),
	gstRatePct: z.number(),
	/** Why the most that can go back is smaller than received less returned (r03), or null. */
	capReason: z.string().nullable(),
	/**
	 * Audit F-10: pieces of this line kept out as damaged at the goods check, on that check's own return: still a draft
	 * (`draftReturnId` is it, to send that one instead) or already sent. A manual "damaged on arrival" return on top of
	 * these takes good pieces out of stock, so the screen warns.
	 */
	keptOutAtCheck: z
		.object({ draft: z.number().int(), sent: z.number().int(), draftReturnId: Id.nullable() })
		.default({ draft: 0, sent: 0, draftReturnId: null }),
});
export type ReturnableLine = z.infer<typeof ReturnableLine>;

export const PurchaseReturnListQuery = z.object({
	q: z.string().trim().max(100).optional(),
	filter: z.enum(['all', 'draft', 'sent', 'waiting', 'settled']).default('all'),
	/** The supplier page's Returns tab (s03). */
	supplierId: Id.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type PurchaseReturnListQuery = z.infer<typeof PurchaseReturnListQuery>;

export const PurchaseReturnListResponse = z.object({
	items: z.array(PurchaseReturn),
	total: z.number().int(),
	counts: z.record(z.string(), z.number().int()),
});
export type PurchaseReturnListResponse = z.infer<typeof PurchaseReturnListResponse>;

/* ------------------------------------------------------------------ barcode labels (l01) */

/** A4 label sheets (P10): 65, 40, 24 or 21 labels; a label printer can be added later. */
export const LabelSheetKind = z.enum(['a4_65', 'a4_40', 'a4_24', 'a4_21']);
export type LabelSheetKind = z.infer<typeof LabelSheetKind>;

export const LabelField = z.enum(['name', 'sku', 'barcode', 'price', 'mrp']);
export type LabelField = z.infer<typeof LabelField>;

/** Labels to print: many items on one sheet, starting after labels already used on a part-used sheet. */
export const LabelSheetRequest = z
	.object({
		sheet: LabelSheetKind,
		/** The first free label on the first sheet, counted across then down from 1. */
		startAt: z.number().int().min(1).max(65),
		fields: z.array(LabelField).min(1).max(5),
		items: z
			.array(z.object({ variantId: Id, count: z.number().int().min(1).max(1000) }))
			.min(1)
			.max(200),
		/** Where the labels came from, for the activity line (a posted entry). */
		purchaseEntryId: Id.optional(),
	})
	.superRefine((value, ctx) => {
		const total = value.items.reduce((sum, item) => sum + item.count, 0);
		if (total > 2000) ctx.addIssue({ code: 'custom', path: ['items'], message: 'too_many_labels' });
	});
export type LabelSheetRequest = z.infer<typeof LabelSheetRequest>;

/* ------------------------------------------------------------------ settings */

/**
 * P1: who may do each purchase-entry step, and which steps need a second person. A role id
 * narrows a step from "anyone with the step's permission" to holders of that one role. All open
 * and off by default (one person may do every step); only the super admin changes them.
 */
export const PurchaseStepRules = z.object({
	draftRoleId: Id.nullable().default(null),
	checkRoleId: Id.nullable().default(null),
	postRoleId: Id.nullable().default(null),
	paymentRoleId: Id.nullable().default(null),
	checkByDifferentPerson: z.boolean().default(false),
	postByDifferentPerson: z.boolean().default(false),
	paymentByDifferentPerson: z.boolean().default(false),
});
export type PurchaseStepRules = z.infer<typeof PurchaseStepRules>;
export type PurchaseStep = 'draft' | 'check' | 'post' | 'payment';

/**
 * No longer read (numbering review, 23 Dec 2026): purchase entries, purchase orders, opening stock and stock counts
 * are numbered by the one allocator from Settings › Document numbering's series, like every other paper. A database
 * that had issued numbers from these formats keeps them: release step 0038 writes each used format onto its series
 * and locks it. Kept so saved settings still read (on the end-of-project clean-up list).
 */
export const NumberFormats = z.object({
	purchaseEntry: z.string().default('PE/{fy}/{seq6}'),
	purchaseOrder: z.string().default('PO/{fy}/{seq6}'),
	openingStock: z.string().default('OS/{fy}/{seq6}'),
	stockCount: z.string().default('SC/{fy}/{seq6}'),
	/**
	 * No longer read (owner, 23 Dec 2026, "Their own series"): a purchase return's note is numbered in Settings ›
	 * Document numbering's Purchase return note series (PR), counted for the company. Kept so saved settings still read
	 * (on the end-of-project clean-up list).
	 */
	debitNote: z.string().default('DN/{fy}/{seq6}'),
	/**
	 * No longer read (owner, 23 Dec 2026, "One DC series"): a purchase return's challan is numbered in Settings ›
	 * Document numbering's Delivery challan series, as transfers and order parcels are. Kept so saved settings still read
	 * (on the end-of-project clean-up list).
	 */
	deliveryChallan: z.string().default('DC/{fy}/{seq6}'),
});
export type NumberFormats = z.infer<typeof NumberFormats>;

export const InventorySettings = z.object({
	stepRules: PurchaseStepRules.default({
		draftRoleId: null,
		checkRoleId: null,
		postRoleId: null,
		paymentRoleId: null,
		checkByDifferentPerson: false,
		postByDifferentPerson: false,
		paymentByDifferentPerson: false,
	}),
	priceChangeWarnPct: z.number().min(0).max(500).default(10),
	marginFloorPct: z.number().min(0).max(100).default(20),
	heldReminderDays: z.number().int().min(1).max(365).default(21),
	unpaidAlertDays: z.number().int().min(1).max(365).default(150),
	defaultPaymentTermsDays: z.number().int().min(0).max(365).default(30),
	/** Kept so settings saved before §1 still read; new orders take `defaultDeliverToLocationId`. */
	defaultDeliverTo: z.string().default(''),
	/**
	 * §1 (approved 2026-12-07): the location a new purchase order delivers to, and where orders made from the reorder
	 * list go. Null: the default stock location.
	 */
	defaultDeliverToLocationId: Id.nullable().default(null),
	/**
	 * A-27 (owner-approved 12 Dec 2026): how the company settles its year-end stock, a company practice whose defaults
	 * are dated rule data (owner lock: no law value in code).
	 */
	yearEndCount: z
		.object({
			/**
			 * The most days between a full count and the year's last day that may be worked back or forward to it. Left
			 * out: RS-STOCK `count_roll_days` in force on the year's last day.
			 */
			rollDays: z.number().int().min(0).max(120).optional(),
			/** Cycle counts during the year that together count every item held at its end settle a warehouse. */
			cycleCounts: z.boolean().default(false),
		})
		.optional(),
	/**
	 * The shop's own identity as printed on purchase orders (and later on GST documents). Empty
	 * until set: the order PDF then prints the Brand Kit's shop name and leaves the GSTIN out.
	 */
	business: z
		.object({
			legalName: z.string().trim().max(200).default(''),
			gstin: z.string().trim().max(15).nullable().default(null),
			addressLines: z.array(z.string().trim().max(200)).max(4).default([]),
		})
		.default({ legalName: '', gstin: null, addressLines: [] }),
	numberFormats: NumberFormats.default({
		purchaseEntry: 'PE/{fy}/{seq6}',
		purchaseOrder: 'PO/{fy}/{seq6}',
		openingStock: 'OS/{fy}/{seq6}',
		stockCount: 'SC/{fy}/{seq6}',
		debitNote: 'DN/{fy}/{seq6}',
		deliveryChallan: 'DC/{fy}/{seq6}',
	}),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type InventorySettings = z.infer<typeof InventorySettings>;

export const InventorySettingsWrite = InventorySettings.omit({
	updatedAt: true,
	updatedBy: true,
	numberFormats: true,
}).extend({
	/** `updatedAt` of the copy the page read: saved only over that one, so nobody's change is lost. Null: never saved. */
	expectedUpdatedAt: IsoDateTime.nullable(),
	/** The last day purchases and stock are closed up to (ruling 25: it sets the month locks); null opens them all. */
	booksClosedUpTo: IsoDate.nullable().default(null),
	/**
	 * The day the page showed. Locks also change on Accounts › Periods and locks, so a day that is no longer the one
	 * shown is changed by nobody; left out by a page of an older version, which can then change nothing about it.
	 */
	booksClosedSeen: IsoDate.nullable().optional(),
});
export type InventorySettingsWrite = z.infer<typeof InventorySettingsWrite>;

/** x02 as the admin reads it: the settings, the step roles' names, and whether this reader may change the steps. */
export const InventorySettingsView = InventorySettings.extend({
	/** Read from the month locks of purchases and stock at every reading, never kept: the last day both are shut up to. */
	booksClosedUpTo: IsoDate.nullable().default(null),
	stepRoleLabels: z.record(z.string(), z.string()).default({}),
	canChangeSteps: z.boolean().default(false),
});
export type InventorySettingsView = z.infer<typeof InventorySettingsView>;
