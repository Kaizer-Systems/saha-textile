import { z } from 'zod';

import { FieldIssue, Id, IsoDateTime, isCalendarDate } from './common';

/**
 * Manual stock-adjustment reason codes (owner lock — the list is fixed, not free text).
 *
 * A note is OPTIONAL for the first nine and MANDATORY for `other`, so "other" can never
 * become an unexplained hole in the audit trail. `InventoryAdjustmentRequest` enforces it.
 */
export const InventoryReasonCode = z.enum([
	'damage',
	'lost_missing',
	'manual_recount_correction',
	'supplier_shortage',
	'return_restocked',
	'return_not_restocked',
	'internal_use_sample',
	'photoshoot_display_use',
	'system_migration_correction',
	'other',
]);
export type InventoryReasonCode = z.infer<typeof InventoryReasonCode>;

/** The one reason code that cannot stand without an explanation. */
export const REASON_CODE_REQUIRING_NOTE: InventoryReasonCode = 'other';

/**
 * What caused a stock movement. `manual_adjustment` carries a reason code; the rest are
 * system-generated provenance so every ledger row can be traced to its cause.
 */
export const InventoryMovementSource = z.enum([
	'manual_adjustment',
	/** A posted purchase entry (the supplier's bill taken into stock). */
	'purchase_invoice',
	'order_placed',
	'order_cancelled',
	'return_restocked',
	'reservation',
	'reservation_released',
	'system_migration',
	/** Goods sent back to a supplier on a purchase return (debit note). */
	'purchase_return',
	/** The one-time load of stock already in the shop, with its cost. */
	'opening_stock',
	/** A posted stock count's difference. */
	'stock_count',
	/** Pieces moved to or from held: on-hand does not change, free-to-sell does. */
	'hold',
	'release',
	/** A stock transfer between locations: kept, let go, sent and received (accounts brief N; REQUEST-37). */
	'transfer',
]);
export type InventoryMovementSource = z.infer<typeof InventoryMovementSource>;

/**
 * One append-only stock movement (`inventoryLedger`).
 *
 * Owner locks: stock lives on VARIANTS, movements are typed and audited, and the ledger
 * is the source of truth for how a quantity got where it is. `quantityDelta` is signed —
 * negative removes stock. Corrections are new compensating rows, never edits.
 */
export const InventoryLedgerEntry = z
	.object({
		id: Id,
		variantId: Id,
		productId: Id,
		quantityDelta: z.number().int(),
		/** Running balance AFTER this movement, recorded for audit and fast reads. */
		balanceAfter: z.number().int(),
		/** Change to held pieces (holds and releases; a write-off of held pieces). */
		heldDelta: z.number().int().default(0),
		heldAfter: z.number().int().default(0),
		source: InventoryMovementSource,
		/** Required when `source` is `manual_adjustment`. */
		reasonCode: InventoryReasonCode.nullable().default(null),
		/** As written: an opening stock sheet's note is kept whole. */
		note: z.string().nullable().default(null),
		/** Order / purchase-invoice / return id that caused a system movement. */
		referenceType: z.string().min(1).nullable().default(null),
		referenceId: Id.nullable().default(null),
		actorUserId: Id.nullable().default(null),
		/** Where the pieces moved (accounts brief F4); absent or null on rows written before locations. */
		locationId: Id.nullable().optional(),
		createdAt: IsoDateTime,
	})
	.superRefine((entry, ctx) => {
		if (entry.source === 'manual_adjustment' && !entry.reasonCode) {
			ctx.addIssue({
				code: 'custom',
				message: 'a manual adjustment requires a reason code',
				path: ['reasonCode'],
			});
		}
		if (entry.reasonCode === REASON_CODE_REQUIRING_NOTE && !entry.note?.trim()) {
			ctx.addIssue({ code: 'custom', message: 'reason code `other` requires a note', path: ['note'] });
		}
		if (entry.quantityDelta === 0 && entry.heldDelta === 0) {
			ctx.addIssue({ code: 'custom', message: 'a ledger row must move stock', path: ['quantityDelta'] });
		}
	});
export type InventoryLedgerEntry = z.infer<typeof InventoryLedgerEntry>;

/** `POST /admin/inventory/adjust` — the admin-facing manual adjustment. */
export const InventoryAdjustmentRequest = z
	.object({
		variantId: Id,
		quantityDelta: z.number().int(),
		reasonCode: InventoryReasonCode,
		note: z.string().max(1000).optional(),
	})
	.superRefine((request, ctx) => {
		if (request.quantityDelta === 0) {
			ctx.addIssue({
				code: 'custom',
				message: 'an adjustment must change the quantity',
				path: ['quantityDelta'],
			});
		}
		if (request.reasonCode === REASON_CODE_REQUIRING_NOTE && !request.note?.trim()) {
			ctx.addIssue({ code: 'custom', message: 'reason code `other` requires a note', path: ['note'] });
		}
	});
export type InventoryAdjustmentRequest = z.infer<typeof InventoryAdjustmentRequest>;

/**
 * A FIFO cost layer (`inventoryCostLayers`): a quantity bought at a unit cost, consumed
 * oldest-first.
 *
 * Owner lock: valuation is FIFO, and **FIFO/COGS detail is never customer-facing** —
 * this shape belongs to admin/reporting responses only and must never appear in a public
 * DTO.
 */
export const InventoryCostLayer = z
	.object({
		id: Id,
		variantId: Id,
		/** The purchase entry the pieces were bought on: it made the layer, or they left its layer on a transfer. */
		purchaseInvoiceId: Id.nullable().default(null),
		/** What created the layer; a purchase return draws from the layers its entry's pieces are in. */
		sourceType: z
			.enum(['purchase_invoice', 'opening_stock', 'return_restock', 'manual_adjustment', 'transfer'])
			.default('purchase_invoice'),
		sourceLineId: Id.nullable().default(null),
		/**
		 * On a layer a transfer or a cancelled return made: the line of `purchaseInvoiceId` its pieces were bought on. With
		 * `purchaseInvoiceId` it is copied from the layer they left, and kept as it was on purpose: a posted entry's lines
		 * never change. Absent or null on the layer the entry itself made (its line is `sourceLineId`) and on pieces no
		 * entry brought in.
		 */
		entryLineId: Id.nullable().optional(),
		/** The document number shown in Cost layers (PE/…, OS/…). */
		sourceNumber: z.string().nullable().default(null),
		unitCostINR: z.number().finite().nonnegative(),
		quantityReceived: z.number().int().positive(),
		quantityRemaining: z.number().int().nonnegative(),
		receivedAt: IsoDateTime,
		createdAt: IsoDateTime.optional(),
		/** The location the pieces sit at; the layer travels with them (D15). Absent or null before locations. */
		locationId: Id.nullable().optional(),
		/**
		 * Audit R-04: the GST rate on the bill these pieces came in on (the input tax claimed), kept through transfers, so
		 * a loss takes back what was claimed. Absent or null (opening stock, older layers): the HSN's rate at the cost on
		 * the day they came in.
		 */
		inputTaxRatePct: z.number().min(0).max(100).nullable().optional(),
	})
	.superRefine((layer, ctx) => {
		if (layer.quantityRemaining > layer.quantityReceived) {
			ctx.addIssue({
				code: 'custom',
				message: '`quantityRemaining` may not exceed `quantityReceived`',
				path: ['quantityRemaining'],
			});
		}
	});
export type InventoryCostLayer = z.infer<typeof InventoryCostLayer>;

/**
 * Current stock for one variant, as read by admin surfaces.
 *
 * `reserved` is a SEAM for the checkout hold (owner decision round 2026-11-17, orders). Whether
 * `available` may go below zero is now per product: backorders up to a set limit where switched
 * on (OD2, replacing DEC-BACKORDER's "oversell stays off"). The shape is stable; no reservation
 * engine reads it yet.
 */
export const VariantStockSnapshot = z.object({
	variantId: Id,
	onHand: z.number().int(),
	/** Pieces set aside (photoshoot, display, waiting for supplier): on hand but not for sale. */
	held: z.number().int().nonnegative().default(0),
	/** Seam — `DEC-STOCK-RESERVE`. */
	reserved: z.number().int().nonnegative().default(0),
	/** `onHand - held - reserved`; recomputed, never client-supplied. */
	available: z.number().int(),
	lowStockThreshold: z.number().int().nonnegative().nullable().default(null),
	updatedAt: IsoDateTime.optional(),
});
export type VariantStockSnapshot = z.infer<typeof VariantStockSnapshot>;

/**
 * One variant's stock at one location (accounts brief F4, N1). The variant's own stock stays the company-wide
 * total every existing reader uses; these rows split it by location and always add up to it.
 */
export const LocationStock = z.object({
	variantId: Id,
	productId: Id,
	locationId: Id,
	onHand: z.number().int(),
	held: z.number().int().default(0),
	reserved: z.number().int().default(0),
	updatedAt: IsoDateTime.nullable().default(null),
});
export type LocationStock = z.infer<typeof LocationStock>;

/* =====================================================================================
 * Stock screens (purchases and stock brief, revision 2). Quantities are whole numbers of the
 * product's unit: pieces, or tenths of a metre for a product sold by the metre (P11).
 * ===================================================================================== */

const IsoDay = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'date_shape' })
	.refine(isCalendarDate, { message: 'date_shape' });
const NoteText = z.string().trim().max(1000);

/** One row of All stock (i01). Cost fields are null for anyone without `stock.cost` (P8). */
export const StockListRow = z.object({
	productId: Id,
	variantId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	imageUrl: z.string().nullable(),
	categoryName: z.string().nullable(),
	soldBy: z.enum(['piece', 'metre']),
	onHand: z.number().int(),
	held: z.number().int(),
	inOrders: z.number().int(),
	freeToSell: z.number().int(),
	lowStockLevel: z.number().int().nullable(),
	status: z.enum(['in_stock', 'low', 'out', 'made_to_order']),
	valueAtCostINR: z.number().nullable(),
	lastReceivedOn: IsoDay.nullable(),
	/** Days since `lastReceivedOn`, counted on the server's India day like `oldestPieceDays`. */
	lastReceivedDays: z.number().int().nullable().default(null),
	oldestPieceDays: z.number().int().nullable(),
	/**
	 * Pieces off the shelf on a started stock-out note, being checked for an order. Still ours: they are inside
	 * `onHand` and `inOrders`, and a stock count counts them.
	 */
	beingChecked: z.number().int().default(0),
	/**
	 * Pieces sold on a tax invoice that have not left in a parcel yet. No longer our stock, so they are not in
	 * `onHand`; a stock count leaves them out.
	 */
	soldToShip: z.number().int().default(0),
	/** The open holds behind `held`, added up by reason ("1 held: at an exhibition"). */
	heldBy: z.array(z.object({ reason: z.lazy(() => HoldReason), quantity: z.number().int() })).default([]),
});
export type StockListRow = z.infer<typeof StockListRow>;

export const StockListQuery = z.object({
	q: z.string().trim().max(100).optional(),
	filter: z.enum(['all', 'low', 'out', 'held', 'sold_to_ship', 'older_180']).default('all'),
	categoryId: Id.optional(),
	/**
	 * One location's stock (brief "Locations, refunds and money from abroad" §2, approved 2026-12-07): every figure,
	 * tile, filter and count is that location's. Left out, the company's totals (All locations).
	 */
	locationId: Id.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type StockListQuery = z.infer<typeof StockListQuery>;

/**
 * A location that holds stock, as the stock screens offer it (brief §2–3): every active one, marked when the reader
 * works there. Quantities everywhere are open to anyone who may see stock; cost and changes only where they work.
 */
export const StockPlace = z.object({
	id: Id,
	name: z.string(),
	shortCode: z.string(),
	/** The reader works there: they see its cost (with `stock.cost`) and may change its stock. */
	inReach: z.boolean(),
	/** The default stock location (stock and cost layers placed before locations count as its). */
	isDefault: z.boolean(),
});
export type StockPlace = z.infer<typeof StockPlace>;

/** The holds on one item, at one location when named (§2: the Adjust window's release list). */
export const StockHoldsQuery = z.object({ locationId: Id.optional() });
export type StockHoldsQuery = z.infer<typeof StockHoldsQuery>;

export const StockListResponse = z.object({
	items: z.array(StockListRow),
	total: z.number().int(),
	counts: z.object({
		low: z.number().int(),
		out: z.number().int(),
		held: z.number().int(),
		older180: z.number().int(),
		/** Pieces sold and waiting to ship (a cut of fabric counts as one), among the items the list is showing. */
		soldToShip: z.number().int().default(0),
	}),
	tiles: z.object({
		valueAtCostINR: z.number().nullable(),
		pieces: z.number().int(),
		metresTenths: z.number().int(),
		low: z.number().int(),
		out: z.number().int(),
		outSoldLast30Days: z.number().int(),
		held: z.number().int(),
		heldWaitingForSupplier: z.number().int(),
	}),
	/**
	 * Whose figures these are (brief §2–3): the location chosen (null for All locations), whether the reader works
	 * there (else view only: quantities, no cost, no changes) and whether value at cost is shown (with `stock.cost`,
	 * for their own locations only; on All locations only to someone who works at every one).
	 */
	scope: z
		.object({ locationId: Id.nullable(), inReach: z.boolean(), seesCost: z.boolean() })
		.default({ locationId: null, inReach: true, seesCost: false }),
});
export type StockListResponse = z.infer<typeof StockListResponse>;

/** A ledger row as Stock history shows it (i02): the document it came from, linked. */
export const StockHistoryRow = z.object({
	id: Id,
	at: IsoDateTime,
	source: InventoryMovementSource,
	reasonCode: InventoryReasonCode.nullable(),
	documentType: z.string().nullable(),
	documentId: Id.nullable(),
	documentNumber: z.string().nullable(),
	actorName: z.string().nullable(),
	approverName: z.string().nullable(),
	quantityDelta: z.number().int(),
	heldDelta: z.number().int(),
	onHandAfter: z.number().int(),
	heldAfter: z.number().int(),
	note: z.string().nullable(),
});
export type StockHistoryRow = z.infer<typeof StockHistoryRow>;

export const StockVariantDetail = z.object({
	row: StockListRow,
	barcode: z.string().nullable(),
	history: z.array(StockHistoryRow),
	historyTotal: z.number().int(),
	/** Null without `stock.cost`. */
	layers: z
		.array(
			z.object({
				id: Id,
				receivedAt: IsoDateTime,
				sourceType: z.string(),
				sourceNumber: z.string().nullable(),
				quantityReceived: z.number().int(),
				quantityRemaining: z.number().int(),
				unitCostINR: z.number(),
				valueRemainingINR: z.number(),
				sellsNext: z.boolean(),
			}),
		)
		.nullable(),
	costBreakdown: z.string().nullable(),
});
export type StockVariantDetail = z.infer<typeof StockVariantDetail>;

/**
 * Accounts brief E1, for a removal: written off (its input tax credit is reversed, s.17(5)(h)), or kept and held as
 * damaged (still ours, nothing reversed).
 */
export const AdjustmentOutcome = z.enum(['writtenOff', 'keptDamaged']);
export type AdjustmentOutcome = z.infer<typeof AdjustmentOutcome>;

/** The four things the Adjust window does (i04). */
export const AdjustmentAction = z.enum(['remove', 'add', 'hold', 'release']);
export type AdjustmentAction = z.infer<typeof AdjustmentAction>;

/** Why pieces are held; `damaged` comes only from a checked return (accounts brief B3: damaged, keep it). */
/** `missing`: a piece a stock-out note found missing from its shelf, held until it turns up or is written off. */
/** `exhibition` and `with_a_tailor`: pieces away from the shelf for a while, still ours and not for sale meanwhile. */
export const HoldReason = z.enum([
	'waiting_for_supplier',
	'photoshoot',
	'store_display',
	'quality_check',
	'exhibition',
	'with_a_tailor',
	'damaged',
	'missing',
]);
export type HoldReason = z.infer<typeof HoldReason>;

/** Reasons Adjust offers per action; `photoshoot_display_use` is now a hold (kept for history). */
export const ADJUSTMENT_REASONS: Readonly<Record<'remove' | 'add', readonly InventoryReasonCode[]>> = {
	remove: [
		'damage',
		'lost_missing',
		'manual_recount_correction',
		'supplier_shortage',
		'internal_use_sample',
		'other',
	],
	add: ['manual_recount_correction', 'system_migration_correction', 'other'],
};

export const StockAdjustmentWrite = z
	.object({
		variantId: Id,
		action: AdjustmentAction,
		quantity: z.number().int().positive(),
		reasonCode: InventoryReasonCode.nullable().default(null),
		holdReason: HoldReason.nullable().default(null),
		/** For a release or a held write-off: which hold. */
		holdId: Id.nullable().default(null),
		note: NoteText,
		photoAssetIds: z.array(Id).max(6).default([]),
		requestKey: z.string().min(8).max(80),
		/** Accounts brief E1 "What happens to it" for a removal; written off when left out. */
		outcome: AdjustmentOutcome.optional(),
		/**
		 * Where the stock changes (brief "Locations, refunds and money from abroad" §1, 2026-12-07): a write-off draws the
		 * oldest pieces there and is booked there. Left out: the location picked in the header, else the person's first
		 * location, else the default stock location.
		 */
		locationId: Id.nullable().default(null),
	})
	.superRefine((value, ctx) => {
		if (value.action === 'remove' || value.action === 'add') {
			if (!value.reasonCode) ctx.addIssue({ code: 'custom', path: ['reasonCode'], message: 'reason_required' });
			else if (!ADJUSTMENT_REASONS[value.action].includes(value.reasonCode))
				ctx.addIssue({ code: 'custom', path: ['reasonCode'], message: 'reason_not_for_action' });
		}
		if (value.action === 'hold' && !value.holdReason)
			ctx.addIssue({ code: 'custom', path: ['holdReason'], message: 'hold_reason_required' });
		if (value.action === 'release' && !value.holdId)
			ctx.addIssue({ code: 'custom', path: ['holdId'], message: 'hold_required' });
		// P12: every write-off carries a note; "other" always does.
		if ((value.action === 'remove' || value.reasonCode === 'other') && value.note.length < 3)
			ctx.addIssue({ code: 'custom', path: ['note'], message: 'note_required' });
	});
export type StockAdjustmentWrite = z.infer<typeof StockAdjustmentWrite>;

export const AdjustmentRequestStatus = z.enum(['pending', 'approved', 'rejected', 'applied']);
export type AdjustmentRequestStatus = z.infer<typeof AdjustmentRequestStatus>;

/** One cost layer an adjustment drew (a write-off) or made (pieces added), as it was at the time (E3). */
export const AdjustmentLayer = z.object({
	quantity: z.number().int(),
	/** Per stock unit (per piece, or per tenth of a metre), as the cost layers keep it. */
	unitCostINR: z.number(),
	/** The document that brought the layer in (OS/…, a purchase entry), or this adjustment's own number. */
	source: z.string().nullable(),
	/** Audit R-04: when the drawn pieces came in and the GST rate on their bill, for the input tax a loss takes back. */
	receivedAt: IsoDateTime.optional(),
	inputTaxRatePct: z.number().min(0).max(100).nullable().optional(),
});
export type AdjustmentLayer = z.infer<typeof AdjustmentLayer>;

/** A write-off or addition waiting for someone with `stock.approve` (P2), or one applied. */
export const AdjustmentRequest = z.object({
	id: Id,
	kind: z.enum(['adjustment', 'count']),
	variantId: Id.nullable(),
	productId: Id.nullable(),
	sku: z.string().nullable(),
	title: z.string(),
	imageUrl: z.string().nullable(),
	soldBy: z.enum(['piece', 'metre']),
	action: z.enum(['remove', 'add']).nullable(),
	quantity: z.number().int(),
	reasonCode: InventoryReasonCode.nullable(),
	holdId: Id.nullable(),
	note: z.string(),
	photoAssetIds: z.array(Id),
	valueAtCostINR: z.number().nullable(),
	costBreakdown: z.string().nullable(),
	countId: Id.nullable(),
	countNumber: z.string().nullable(),
	countSummary: z
		.object({
			skus: z.number().int(),
			differences: z.number().int(),
			/** Pieces short and over; fabric short and over in tenths of a metre, kept apart (owner, 24 Nov). */
			missing: z.number().int(),
			found: z.number().int(),
			missingTenths: z.number().int().default(0),
			foundTenths: z.number().int().default(0),
		})
		.nullable(),
	status: AdjustmentRequestStatus,
	requestedBy: Id.nullable(),
	requestedByName: z.string().nullable(),
	requestedAt: IsoDateTime,
	decidedBy: Id.nullable(),
	decidedByName: z.string().nullable(),
	decidedAt: IsoDateTime.nullable(),
	rejectReason: z.string().nullable(),
	selfApproved: z.boolean(),
	/** Where the stock changed (§1); absent on adjustments made before it, which stay visible to everyone. */
	locationId: Id.nullable().optional(),
	/*
	 * Accounts brief D5 (E1, E3), left out on adjustments made before it: the SA number taken when posted, what
	 * happened to removed pieces, the input tax reversed and its journal voucher, and the reversal links.
	 */
	number: z.string().nullable().optional(),
	outcome: AdjustmentOutcome.nullable().optional(),
	itcReversedINR: z.number().nullable().optional(),
	journalNumber: z.string().nullable().optional(),
	/** The adjustment this one reverses (on a count's record: the count), and the one that reversed this. */
	reverses: Id.nullable().optional(),
	reversedBy: Id.nullable().optional(),
	reversedAt: IsoDateTime.nullable().optional(),
	/** What applying it did to the stock (E3 "What it changed"): on hand before and after, and the cost layers. */
	applied: z
		.object({
			onHandBefore: z.number().int(),
			onHandAfter: z.number().int(),
			layers: z.array(AdjustmentLayer),
		})
		.nullable()
		.optional(),
});
export type AdjustmentRequest = z.infer<typeof AdjustmentRequest>;

export const AdjustmentResult = z.object({
	outcome: z.enum(['applied', 'requested']),
	request: AdjustmentRequest.nullable(),
	onHandAfter: z.number().int(),
	heldAfter: z.number().int(),
});
export type AdjustmentResult = z.infer<typeof AdjustmentResult>;

export const AdjustmentPreview = z.object({
	onHandAfter: z.number().int(),
	heldAfter: z.number().int(),
	freeAfter: z.number().int(),
	valueAtCostINR: z.number().nullable(),
	costBreakdown: z.string().nullable(),
	needsApproval: z.boolean(),
	/** Why it cannot go ahead (free-to-sell below paid orders, not enough held…), or null. */
	refusal: z.string().nullable(),
	/** The same reason as the admin words it: its code, and the values its words name. */
	refusalIssue: FieldIssue.pick({ code: true, params: true }).nullable().optional(),
	/** E1's note: the SA number it takes when posted, and for a write-off the input tax reversed and its voucher. */
	posting: z
		.object({ number: z.string(), itcINR: z.number().nullable(), journalNumber: z.string().nullable() })
		.nullable()
		.optional(),
});
export type AdjustmentPreview = z.infer<typeof AdjustmentPreview>;

/** Accounts brief E3: a posted adjustment with what it changed. */
export const AdjustmentDetail = z.object({
	request: AdjustmentRequest,
	whatChanged: z.object({
		ledger: z
			.object({ change: z.number().int(), onHandBefore: z.number().int(), onHandAfter: z.number().int() })
			.nullable(),
		layers: z.array(AdjustmentLayer),
		/** Value at cost and the input tax reversed: null without `stock.cost`. */
		valueINR: z.number().nullable(),
		itc: z.object({ amountINR: z.number().nullable(), journalNumber: z.string().nullable() }).nullable(),
	}),
	/** The adjustment this one reverses, and the one that reversed it (the edit log names both). */
	reverses: z.object({ id: Id, number: z.string().nullable() }).nullable(),
	reversedBy: z
		.object({
			id: Id,
			number: z.string().nullable(),
			byName: z.string().nullable(),
			/** B9-HIST: why it was reversed, the reversing adjustment's own note, for this page's History. */
			note: z.string().optional(),
		})
		.nullable(),
	/** Reverse shows for a super admin on a posted adjustment nobody has reversed (and that reverses nothing). */
	canReverse: z.boolean(),
	/** The SA number Reverse would take (not taken), when it may be reversed. */
	reverseNumber: z.string().nullable(),
});
export type AdjustmentDetail = z.infer<typeof AdjustmentDetail>;

/** E3 Reverse (super admin): an opposite adjustment, with why. */
export const AdjustmentReverseWrite = z.object({ reason: NoteText });
export type AdjustmentReverseWrite = z.infer<typeof AdjustmentReverseWrite>;

export const AdjustmentDecision = z.object({ reason: NoteText.default('') });
export type AdjustmentDecision = z.infer<typeof AdjustmentDecision>;
export const AdjustmentRequestListQuery = z.object({
	status: z.enum(['pending', 'approved', 'rejected']).default('pending'),
	q: z.string().trim().max(100).optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type AdjustmentRequestListQuery = z.infer<typeof AdjustmentRequestListQuery>;

/** A held set of pieces (i06). */
export const StockHold = z.object({
	id: Id,
	variantId: Id,
	productId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	imageUrl: z.string().nullable(),
	soldBy: z.enum(['piece', 'metre']),
	quantity: z.number().int().positive(),
	reason: HoldReason,
	note: z.string(),
	since: IsoDateTime,
	byName: z.string().nullable(),
	status: z.enum(['open', 'released', 'written_off', 'returned']),
	overdue: z.boolean(),
	/** Where the pieces are held; a return to the supplier leaves from there. None on holds made before locations. */
	locationId: Id.nullable().optional(),
});
export type StockHold = z.infer<typeof StockHold>;

export const StockHoldListQuery = z.object({
	reason: HoldReason.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
	q: z.string().trim().max(100).optional(),
	/** Part 7 (locations brief §8, 8.2): the holds at one location, as All Stock's Location choice; left out, all. */
	locationId: Id.optional(),
});
export type StockHoldListQuery = z.infer<typeof StockHoldListQuery>;

/* ------------------------------------------------------------------ stock counts */

export const StockCountScope = z.object({
	kind: z.enum(['all', 'categories', 'skus', 'last_differences']),
	categoryIds: z.array(Id).default([]),
	variantIds: z.array(Id).default([]),
});
export type StockCountScope = z.infer<typeof StockCountScope>;

export const StockCountStatus = z.enum(['counting', 'review', 'awaiting_approval', 'posted', 'cancelled']);
export type StockCountStatus = z.infer<typeof StockCountStatus>;

export const StockCountLine = z.object({
	variantId: Id,
	productId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	imageUrl: z.string().nullable(),
	soldBy: z.enum(['piece', 'metre']),
	/** Hidden from counters on a blind count (null in their view). */
	atStart: z.number().int().nullable(),
	soldDuring: z.number().int().nullable(),
	expected: z.number().int().nullable(),
	counted: z.number().int().nullable(),
	difference: z.number().int().nullable(),
	valueINR: z.number().nullable(),
	note: z.string().nullable(),
	countedBy: Id.nullable(),
	countedAt: IsoDateTime.nullable(),
	recount: z.boolean(),
	/**
	 * Read each time the count is opened (a saved line's own copy is not used), and 0 once the count is posted or
	 * cancelled. `beingChecked`: pieces off the shelf
	 * on a stock-out note, still ours, so they are counted. `soldToShip`: pieces sold on a tax invoice and waiting
	 * for their parcel, no longer in stock, so they are left out of the count.
	 */
	beingChecked: z.number().int().default(0),
	soldToShip: z.number().int().default(0),
	/**
	 * What moved at the place counted after this line was counted (net; out of stock is below nought), by the time each
	 * move was recorded: the difference does not count it, so the reviewer sees why. Worked out each time the count is
	 * read while it waits for review or approval; null to a counter on a blind count, left out otherwise.
	 */
	movedAfter: z.number().int().nullable().optional(),
	/**
	 * The bills entered after this count whose goods were among the pieces it found over (developer, 26 Dec 2026): they
	 * took those pieces' place, so the count's gain on them is turned back. The count's own figures stay as counted.
	 * Copied values: the bill's number and days are kept as issued on purpose; a voided bill takes its row off in its own
	 * transaction. `gainINR` is null for anyone without `stock.cost`.
	 */
	cameWith: z
		.array(
			z.object({
				entryId: Id,
				number: z.string(),
				units: z.number().int().positive(),
				goodsOn: IsoDay,
				enteredOn: IsoDay,
				gainINR: z.number().nonnegative().nullable(),
			}),
		)
		.optional(),
});
export type StockCountLine = z.infer<typeof StockCountLine>;

export const StockCount = z.object({
	id: Id,
	number: z.string(),
	label: z.string(),
	scope: StockCountScope,
	/** SC1: the location counted; null for every location (and for counts made before locations). */
	locationId: Id.nullable().default(null),
	blind: z.boolean(),
	counterIds: z.array(Id),
	counterNames: z.array(z.string()),
	status: StockCountStatus,
	startedAt: IsoDateTime,
	startedBy: Id.nullable(),
	lines: z.array(StockCountLine),
	totals: z.object({
		skus: z.number().int(),
		counted: z.number().int(),
		differences: z.number().int(),
		/**
		 * Pieces and fabric (tenths of a metre) kept apart, short, over and net: they never add up (owner, 24 Nov).
		 * Money is the one total across both. A count saved before the split reads 0 until it is worked out again.
		 */
		missingPieces: z.number().int().default(0),
		missingTenths: z.number().int().default(0),
		missingValueINR: z.number().nullable(),
		foundPieces: z.number().int().default(0),
		foundTenths: z.number().int().default(0),
		foundValueINR: z.number().nullable(),
		netPieces: z.number().int().default(0),
		netTenths: z.number().int().default(0),
		netValueINR: z.number().nullable(),
	}),
	postedAt: IsoDateTime.nullable(),
	postedBy: Id.nullable(),
	approvalRequestId: Id.nullable(),
	/**
	 * What posting it made in the books (accounts brief D5): the stock adjustment number, a journal voucher per item
	 * that differed, and the input tax taken back on shortages (s.17(5)(h)). Null before posting, or with no books.
	 */
	posting: z
		.object({
			adjustmentNumber: z.string(),
			journalNumbers: z.array(z.string()),
			itcReversedINR: z.number().nonnegative(),
			/** Where the stock was corrected: the location counted, or the default stock location of that day. */
			locationId: Id.nullable().optional(),
			/**
			 * The cost layers each difference touched: the ones a shortage drew, the one a surplus made. An undo puts the
			 * pieces back into exactly these. Left out on counts posted before it was kept.
			 */
			layers: z.array(z.object({ variantId: Id, layerId: Id, quantity: z.number().int().positive() })).optional(),
		})
		.nullable()
		.default(null),
	/**
	 * The count reversed by the super admin: every difference it posted turned round, in stock, cost layers and books. The
	 * count stays posted and as it was; this says by which stock adjustment, why, when and by whom. The name is kept as on
	 * that day on purpose.
	 */
	reversal: z
		.object({
			adjustmentNumber: z.string(),
			journalNumbers: z.array(z.string()),
			reason: z.string(),
			by: Id.nullable(),
			byName: z.string(),
			at: IsoDateTime,
		})
		.nullable()
		.optional(),
	updatedBy: Id.nullable().default(null),
	/**
	 * V-17: the empty lines (nothing in the books) confirmed in one logged step, "none found for the rest": who, when,
	 * and how many lines it counted as nought. Null until done.
	 */
	zeroLinesConfirmed: z
		.object({ by: Id.nullable(), byName: z.string(), at: IsoDateTime, lines: z.number().int().nonnegative() })
		.nullable()
		.default(null),
	/** V-17: why a year-end count was finished or posted with lines not counted. */
	uncountedReason: z.string().nullable().default(null),
	/**
	 * SB-04: who gave that reason, when, and how many lines were not counted then, for the review page. The name is kept
	 * as on that day on purpose. Null with no reason, and on counts finished before it was kept.
	 */
	uncountedGiven: z
		.object({ by: Id.nullable(), byName: z.string(), at: IsoDateTime, lines: z.number().int().positive() })
		.nullable()
		.default(null),
	/**
	 * A-27: a count taken after a year's end, within the company's distance, while that year is open: where its
	 * differences go (the closing year as at its last day, the default; or the new year), with the poster's reason.
	 */
	yearEnd: z
		.object({
			year: z.string().regex(/^\d{4}-\d{2}$/),
			yearEnd: IsoDay,
			/** The year after it, where the differences go when they are not booked to the closing one. */
			newYear: z.string().default(''),
			differencesTo: z.enum(['closing_year', 'new_year']),
			reason: z.string(),
			by: Id.nullable(),
			/** The poster's name, kept as on that day on purpose. */
			byName: z.string().default(''),
			at: IsoDateTime,
			/** Booked as a year-end adjustment into a month locked for ordinary entries (the poster held accounts.lock). */
			mayPostLocked: z.boolean().default(false),
		})
		.nullable()
		.default(null),
	/** V-17: Finish and Post say how many lines are not counted (left out when every line is). */
	warning: z.object({ code: z.literal('lines_uncounted'), uncounted: z.number().int().positive() }).optional(),
	/**
	 * SB-04: while it is being counted, how many lines not counted yet have nothing in the books ("None found for the
	 * rest" counts them as nought). Worked out when the count is opened, never kept; only the number, so a blind count
	 * still says nothing about any one line.
	 */
	emptyLines: z.number().int().nonnegative().optional(),
	/**
	 * V-17, A-27: until it is posted, the end of an open year this count was taken near, as Finish and Post ask by it:
	 * days after it (below nought before it), whether that lies within the company's distance, and whether lines left
	 * uncounted need a reason. Worked out when the count is opened, never kept; null near no open year's end.
	 */
	nearYearEnd: z
		.object({
			year: z.string(),
			newYear: z.string(),
			yearEnd: IsoDay,
			days: z.number().int(),
			within: z.boolean(),
			reasonForUncounted: z.boolean(),
		})
		.nullable()
		.optional(),
	version: z.number().int(),
});
export type StockCount = z.infer<typeof StockCount>;

/** V-17: "Counting done", with the reason a year-end count is finished with lines not counted. */
export const StockCountFinish = z.object({ reason: z.string().trim().min(3).max(500).optional() }).default({});
export type StockCountFinish = z.infer<typeof StockCountFinish>;

/**
 * V-17, A-27: Post, with the reason a year-end count goes with lines not counted, and for a count after a year's end
 * within the distance where its differences go and why.
 */
export const StockCountPost = z
	.object({
		reason: z.string().trim().min(3).max(500).optional(),
		differencesTo: z.enum(['closing_year', 'new_year']).optional(),
		yearEndReason: z.string().trim().min(3).max(500).optional(),
	})
	.default({});
export type StockCountPost = z.infer<typeof StockCountPost>;

/** Reverse a posted count (super admin), with the reason. */
export const StockCountReverse = z.object({ reason: z.string().trim().min(3).max(500) });
export type StockCountReverse = z.infer<typeof StockCountReverse>;

export const StockCountStart = z.object({
	scope: StockCountScope,
	/** Brief 25 SC1: where the count is taken; null counts every location as one. */
	locationId: Id.nullable().default(null),
	blind: z.boolean().default(true),
	counterIds: z.array(Id).max(20).default([]),
	label: z.string().trim().max(120).default(''),
});
export type StockCountStart = z.infer<typeof StockCountStart>;

export const StockCountEntry = z.object({
	lines: z
		.array(
			z.object({
				variantId: Id,
				counted: z.number().int().nonnegative(),
				note: z.string().trim().max(500).nullable().default(null),
			}),
		)
		.min(1)
		.max(500),
});
export type StockCountEntry = z.infer<typeof StockCountEntry>;

export const StockCountListQuery = z.object({
	filter: z.enum(['all', 'counting', 'review', 'posted']).default('all'),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type StockCountListQuery = z.infer<typeof StockCountListQuery>;

/* ------------------------------------------------------------------ opening stock */

export const OpeningStockRow = z.object({
	row: z.number().int().positive(),
	sku: z.string().trim().max(80),
	quantity: z.number(),
	unitCostINR: z.number().nullable(),
	/** The day the goods came, up to the day before the books start; null (left blank) means that day. */
	receivedOn: IsoDay.nullable().default(null),
	/** As the sheet has it, however long: it goes on the stock movement and into the load. */
	note: z.string().trim().default(''),
});
export type OpeningStockRow = z.infer<typeof OpeningStockRow>;

export const OpeningStockCheck = z.object({ rows: z.array(OpeningStockRow).min(1).max(20000) });
export type OpeningStockCheck = z.infer<typeof OpeningStockCheck>;

export const OpeningStockCheckResult = z.object({
	rows: z.array(
		OpeningStockRow.extend({
			variantId: Id.nullable(),
			title: z.string().nullable(),
			soldBy: z.enum(['piece', 'metre']).nullable(),
			result: z.enum([
				'ready',
				'cost_missing',
				'unknown_sku',
				'already_has_stock',
				'quantity_invalid',
				'date_invalid',
				'repeated',
			]),
		}),
	),
	counts: z.object({
		ready: z.number().int(),
		/** Ready pieces, and ready metres in tenths, kept apart so they are never added together. */
		readyPieces: z.number().int(),
		readyTenths: z.number().int(),
		costMissing: z.number().int(),
		unknownSku: z.number().int(),
		alreadyHasStock: z.number().int(),
		/** Quantity off the step or below 1, goods received once the books had started, or the SKU twice. */
		invalid: z.number().int(),
	}),
	/** The load's own day, the day before the books start: a row left blank was received by then. */
	on: IsoDay,
	/** The number the load will get if posted now (OS/25-26/000001), of the year of its own day; a later post may take it first. */
	nextNumber: z.string(),
});
export type OpeningStockCheckResult = z.infer<typeof OpeningStockCheckResult>;

export const OpeningStockPost = OpeningStockCheck.extend({ requestKey: z.string().min(8).max(80) });
export type OpeningStockPost = z.infer<typeof OpeningStockPost>;

/**
 * Audit F-05: opening stock at cost (every posted load) against Stock in hand in the books the day before they start
 * (the opening balances). The two are keyed apart, so nothing else ties them; a difference means the books' stock
 * will not match the pieces as they sell.
 */
export const OpeningStockBooksCheck = z.object({
	/** The day the books start (company profile); null when not set, and then nothing is compared. */
	booksStartOn: IsoDay.nullable(),
	/** Every posted opening-stock load at cost. */
	openingStockINR: z.number(),
	/** Stock in hand (its whole group) in the books at the end of the day before they start; null with no start day. */
	booksINR: z.number().nullable(),
	/** Opening stock less the books; null with no start day. */
	differenceINR: z.number().nullable(),
	/** True when both agree to the paisa; false when they differ or there is no start day to compare at. */
	agrees: z.boolean(),
});
export type OpeningStockBooksCheck = z.infer<typeof OpeningStockBooksCheck>;

/* ------------------------------------------------------------------ reorder and reports */

export const ReorderRow = z.object({
	variantId: Id,
	productId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	imageUrl: z.string().nullable(),
	soldBy: z.enum(['piece', 'metre']),
	freeToSell: z.number().int(),
	soldLast60Days: z.number().int(),
	daysLeft: z.number().int().nullable(),
	lastSupplierId: Id.nullable(),
	lastSupplierName: z.string().nullable(),
	lastCostINR: z.number().nullable(),
	suggested: z.number().int(),
});
export type ReorderRow = z.infer<typeof ReorderRow>;

export const ReorderToOrders = z.object({
	lines: z
		.array(
			z.object({
				variantId: Id,
				quantity: z.number().int().positive(),
				/** Needed only for items never bought before; otherwise the last supplier. */
				supplierId: Id.optional(),
			}),
		)
		.min(1)
		.max(500),
});
export type ReorderToOrders = z.infer<typeof ReorderToOrders>;

export const StockDetailQuery = z.object({
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type StockDetailQuery = z.infer<typeof StockDetailQuery>;

export const AgeingQuery = z.object({
	band: z.coerce.number().int().min(0).max(3).optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type AgeingQuery = z.infer<typeof AgeingQuery>;

export const ValuationQuery = z.object({
	asOn: IsoDay,
	groupBy: z.enum(['category', 'supplier', 'product']).default('category'),
});
export type ValuationQuery = z.infer<typeof ValuationQuery>;

export const PurchaseRegisterQuery = z.object({ from: IsoDay, to: IsoDay });
export type PurchaseRegisterQuery = z.infer<typeof PurchaseRegisterQuery>;

/** Marks decisions on my own requests as seen (the bell). */
export const StockAlertsSeen = z.object({ ids: z.array(Id).max(50) });
export type StockAlertsSeen = z.infer<typeof StockAlertsSeen>;

export const StockCountRecount = z.object({ variantIds: z.array(Id).min(1).max(500) });
export type StockCountRecount = z.infer<typeof StockCountRecount>;

export const AgeingRow = z.object({
	variantId: Id,
	productId: Id,
	sku: z.string(),
	title: z.string(),
	optionsLabel: z.string(),
	imageUrl: z.string().nullable(),
	soldBy: z.enum(['piece', 'metre']),
	onHand: z.number().int(),
	oldestPieceDays: z.number().int(),
	lastSoldOn: IsoDay.nullable(),
	valueAtCostINR: z.number().nullable(),
	canReturnToSupplier: z.boolean(),
});
export type AgeingRow = z.infer<typeof AgeingRow>;

export const AgeingReport = z.object({
	bands: z.array(
		z.object({
			label: z.string(),
			fromDays: z.number().int(),
			toDays: z.number().int().nullable(),
			valueINR: z.number().nullable(),
			units: z.number().int(),
		}),
	),
	rows: z.array(AgeingRow),
	total: z.number().int(),
});

export const ValuationReport = z.object({
	asOn: IsoDay,
	groupBy: z.enum(['category', 'supplier', 'product']),
	rows: z.array(
		z.object({
			label: z.string(),
			units: z.number().int(),
			valueAtCostINR: z.number(),
			sellingValueINR: z.number(),
			sharePct: z.number(),
		}),
	),
	totalUnits: z.number().int(),
	totalValueINR: z.number(),
	/** Units on hand with no cost layer behind them (typed in before purchases existed). */
	uncostedUnits: z.number().int().nonnegative(),
});

export const PurchaseRegisterRow = z.object({
	billDate: IsoDay,
	supplierName: z.string(),
	gstin: z.string().nullable(),
	billNumber: z.string(),
	placeOfSupply: z.string(),
	taxableINR: z.number(),
	cgstINR: z.number(),
	sgstINR: z.number(),
	igstINR: z.number(),
	totalINR: z.number(),
	entryNumber: z.string(),
	reverseCharge: z.boolean(),
});
export type PurchaseRegisterRow = z.infer<typeof PurchaseRegisterRow>;

export const MovementReportQuery = z.object({
	source: InventoryMovementSource.optional(),
	from: IsoDay.optional(),
	to: IsoDay.optional(),
	actorId: Id.optional(),
	q: z.string().trim().max(100).optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(200).default(30),
});
export type MovementReportQuery = z.infer<typeof MovementReportQuery>;

/** Label sheets (l01): A4 sizes, many items per sheet, start after used labels (P10). */
export const LabelSheetSize = z.enum(['a4_65', 'a4_40', 'a4_24', 'a4_21']);
export const LABEL_SHEETS: Readonly<
	Record<z.infer<typeof LabelSheetSize>, { columns: number; rows: number; widthMm: number; heightMm: number }>
> = {
	a4_65: { columns: 5, rows: 13, widthMm: 38.1, heightMm: 21.2 },
	a4_40: { columns: 4, rows: 10, widthMm: 48.5, heightMm: 25.4 },
	a4_24: { columns: 3, rows: 8, widthMm: 64, heightMm: 33.9 },
	a4_21: { columns: 3, rows: 7, widthMm: 70, heightMm: 42.3 },
};
