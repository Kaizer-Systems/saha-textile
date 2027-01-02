import type {
	AdjustmentRequest,
	HoldReason,
	InventorySettings,
	IssuedNumber,
	LocationStock,
	NumberHolder,
	NumberSeries,
	NumberSeriesKey,
	OpeningNumber,
	PaperReturnMonth,
	PurchaseEntry,
	PurchaseOrder,
	PurchaseReturn,
	ShopDetails,
	StockCount,
	StockCountLine,
	Supplier,
	SupplierMsme,
	SupplierPayment,
} from '@saha-textile/contracts';

import type { SameBillByYear } from '../purchasing/purchase-rules';
import type { ReturnCreditNote } from '../purchasing/return-credit-note';
import type { TransactionContext } from './transaction-manager.port';

/**
 * Purchases and stock persistence. Each aggregate (supplier, order, entry, return, count…) is
 * stored whole, with its lines inside, and carries a `version`: a save names the version it read
 * and is refused when someone else saved in between (two people on one draft). Writes take an
 * optional transaction, because posting an entry writes the entry, stock, ledger rows, cost
 * layers, the order's received quantities and the number counter as one unit.
 */

/** Raised by a save whose expected version is no longer current. */
export class StaleVersionError extends Error {
	constructor(
		readonly entity: string,
		readonly id: string,
		readonly current: { version: number; updatedAt: string; updatedBy: string | null },
	) {
		super(`${entity} ${id} was changed by someone else`);
		this.name = 'StaleVersionError';
	}
}

/**
 * Raised when a stock movement would leave held above on-hand or held below zero, or a cost
 * layer no longer holds what was asked of it: someone else moved the stock meanwhile.
 */
export class StockMovementRefusedError extends Error {
	constructor(
		readonly variantId: string,
		/**
		 * What the place the pieces were to leave holds now, read as the move was refused: set when it was the place's own
		 * row that did not cover the move (`guardLocation`), so the screen says how many are there.
		 */
		readonly here: { locationId: string; onHand: number; held: number; reserved: number } | null = null,
	) {
		super(`stock movement refused for ${variantId}`);
		this.name = 'StockMovementRefusedError';
	}
}

/**
 * Raised when a stored party is read as a supplier but its supplier side was never saved (a business marked "sells to
 * us" before the Businesses form kept its GST kind and payment terms, or one that only buys from us). The store checks
 * every party against the Supplier contract instead of handing a half-filled record to the services; nothing is
 * assumed for the missing fields. The API answers it as a refusal in words wherever a supplier is read.
 */
export class SupplierIncompleteError extends Error {
	constructor(
		readonly id: string,
		readonly legalName: string,
		/** The contract fields the record lacks or holds wrongly. */
		readonly missing: readonly string[],
	) {
		super(`party ${id} is not a complete supplier: ${missing.join(', ')}`);
		this.name = 'SupplierIncompleteError';
	}
}

/** Raised by a save when another party already holds the GSTIN (one record per GSTIN, held by a unique index). */
export class GstinTakenError extends Error {
	constructor(readonly gstin: string | null) {
		super('another party already has this GSTIN');
		this.name = 'GstinTakenError';
	}
}

/** Who a party is, for a look-up that only names it (the GSTIN and PAN checks): read whether or not it is a supplier. */
export type PartyIdentity = Pick<Supplier, 'id' | 'legalName' | 'gstin'>;

export interface ListPage<T> {
	items: T[];
	total: number;
}

export interface SupplierListFilter {
	q?: string;
	filter: 'all' | 'owed' | 'inactive';
	page: number;
	pageSize: number;
}

export interface SupplierRepository {
	/**
	 * The party as a supplier, checked against the Supplier contract. Null when no such party exists; a party whose
	 * supplier side is not complete raises `SupplierIncompleteError` (never a half-filled record).
	 */
	findById(id: string, context?: TransactionContext): Promise<Supplier | null>;
	/** The party holding a GSTIN, supplier or not (one record per GSTIN). */
	findByGstin(gstin: string): Promise<PartyIdentity | null>;
	/** The parties under one PAN, suppliers or not. */
	findByPan(pan: string): Promise<PartyIdentity[]>;
	/** Parties that sell to us and whose supplier side is complete. */
	list(
		filter: SupplierListFilter,
		owedBySupplier: ReadonlyMap<string, number>,
		context?: TransactionContext,
	): Promise<ListPage<Supplier>>;
	/**
	 * The Udyam registration each of these suppliers answered with, by their id: null for one that has none, or is
	 * outside India; one nobody has asked yet is left out.
	 */
	registrations(ids: readonly string[]): Promise<Map<string, SupplierMsme | null>>;
	/** Parties marked as selling to us whose supplier side was never saved: listed for staff to complete. */
	listIncomplete(): Promise<Array<PartyIdentity & { missing: string[] }>>;
	/**
	 * Whether any paper names the supplier (a purchase entry or order, an expense bill, a self-invoice; drafts too):
	 * it then cannot be deleted, nor stop being a supplier.
	 */
	hasDocuments(id: string): Promise<boolean>;
	/**
	 * Whether anything names the party, on either side: a paper of `hasDocuments`, a payment to it, an opening balance or
	 * money of its account, an order it placed. One record is the supplier and the customer, so it then can't be deleted.
	 */
	hasDealings(id: string, context?: TransactionContext): Promise<boolean>;
	/** Raises `GstinTakenError` when another party holds the GSTIN (the index decides between two saves at once). */
	/** Never writes `prepaidUses`: a form open since before a use would put the old list back (`addPrepaidUse`). */
	/** With `expectedRevision`, raises `StaleRevisionError` when either form saved the party since that copy was read. */
	save(supplier: Supplier, context?: TransactionContext, expectedRevision?: number): Promise<void>;
	/**
	 * Takes the supplier's money paid ahead (advances, prepaid recharges) for this transaction: a write on the one record
	 * every use of it shares. A second transaction doing the same waits, starts again and reads what the first one left,
	 * so what is held is read after this, never before.
	 */
	claimPrepayments(id: string, context: TransactionContext): Promise<void>;
	/** Adds one use of a prepaid recharge to the supplier, beside whatever else is saved on the record. */
	addPrepaidUse(
		id: string,
		use: NonNullable<Supplier['prepaidUses']>[number],
		at: string,
		context: TransactionContext,
	): Promise<void>;
	/** Takes one use of a prepaid recharge off the supplier (undone), and leaves everything else on the record. */
	removePrepaidUse(id: string, useId: string, at: string, context: TransactionContext): Promise<void>;
	/** Soft delete: the record stays for history and audit, hidden from lists and pickers. */
	softDelete(id: string, actorId: string | null, at: string): Promise<void>;
	countActive(): Promise<{ all: number; inactive: number }>;
}

export interface SupplierItemCodeRepository {
	findVariant(supplierId: string, code: string): Promise<string | null>;
	codesFor(supplierId: string, variantIds: readonly string[]): Promise<Map<string, string>>;
	remember(supplierId: string, code: string, variantId: string, context?: TransactionContext): Promise<void>;
}

export interface DocumentListFilter {
	q?: string;
	filter: string;
	supplierId?: string;
	from?: string;
	to?: string;
	page: number;
	pageSize: number;
	today: string;
	/**
	 * V-19 (owner, 2026-12-06): the location ids the reader works for, or null (left out) for every location. Records
	 * at another location are left out; records with no location stay in every list.
	 */
	reach?: readonly string[] | null;
}

export interface PurchaseOrderRepository {
	findById(id: string, context?: TransactionContext): Promise<PurchaseOrder | null>;
	list(filter: DocumentListFilter): Promise<ListPage<PurchaseOrder> & { counts: Record<string, number> }>;
	/** Insert (version 1) or update when `expectedVersion` matches; returns the saved version. */
	save(order: PurchaseOrder, expectedVersion: number | null, context?: TransactionContext): Promise<number>;
	remove(id: string, context?: TransactionContext): Promise<void>;
	openForSupplier(supplierId: string): Promise<PurchaseOrder[]>;
	/**
	 * Pieces (tenths of a metre for fabric) still to come per variant on orders sent to suppliers and not yet fully
	 * received (Create order's hover panel, co-hover); a variant with none is left out.
	 */
	stillToCome(variantIds: readonly string[]): Promise<Map<string, number>>;
}

export interface LastPurchaseFact {
	variantId: string;
	/** Null when the last entry doesn't say it: never 0, which would read as a free item. */
	unitPriceExGstINR: number | null;
	entryNumber: string | null;
	supplierId: string;
	supplierName: string;
	billDate: string;
}

export interface PurchaseEntryRepository {
	findById(id: string, context?: TransactionContext): Promise<PurchaseEntry | null>;
	list(filter: DocumentListFilter): Promise<ListPage<PurchaseEntry> & { counts: Record<string, number> }>;
	/**
	 * Keeps at most one entry that is not void per supplier, normalized bill number and GST financial year of the bill
	 * date; another is refused as a duplicate key (MC-03, CGST rule 46(b)).
	 */
	save(entry: PurchaseEntry, expectedVersion: number | null, context?: TransactionContext): Promise<number>;
	/** Deletes a draft; in the caller's transaction when one is given (its keys in the bill register go with it). */
	remove(id: string, context?: TransactionContext): Promise<void>;
	/**
	 * The supplier's entries that are not void with the same (normalized) bill number, sorted by the GST financial year
	 * of `billDate` (MC-03, CGST rule 46(b)): the one in that year (this bill again) and the nearest in another year.
	 * The year is the store's, the same one `save` keys the bill by.
	 */
	findByBill(
		supplierId: string,
		normalizedBillNumber: string,
		excludeId: string | null,
		billDate: string,
	): Promise<SameBillByYear<PurchaseEntry>>;
	/** Same supplier, same total and bill date, another number: a softer warning. */
	findLookalike(
		supplierId: string,
		billDate: string,
		totalINR: number,
		excludeId: string | null,
	): Promise<PurchaseEntry | null>;
	/** The latest posted price per variant (before GST, per piece or metre). */
	lastPurchases(variantIds: readonly string[], excludeEntryId: string | null): Promise<Map<string, LastPurchaseFact>>;
	/**
	 * Posted entries with anything left on them, either way (owed money, due dates): still to pay, or paid beyond what
	 * is owed because a debit note came after the payment.
	 */
	openPayables(supplierId?: string): Promise<PurchaseEntry[]>;
	/**
	 * Posted entries whose bill is dated between two days; with `orReceived`, those whose goods came between them too,
	 * as the books and the credit of a bill may stand on either day.
	 */
	postedBetween(from: string, to: string, orReceived?: boolean): Promise<PurchaseEntry[]>;
	/** Every day a posted entry's bill is dated or its goods came on, as saved, once each. */
	postedDays(): Promise<string[]>;
	/** The posted entries billed on one of these days, or whose goods came on one. */
	postedOn(days: readonly string[]): Promise<PurchaseEntry[]>;
	forSupplier(supplierId: string): Promise<PurchaseEntry[]>;
	/** Records a request key so a repeated post never posts twice (idempotency). */
	claimRequestKey(key: string, entryId: string, context?: TransactionContext): Promise<'claimed' | 'seen'>;
	/**
	 * Posted entries with items still on the list to count again (`countAgain`), the oldest goods first; `reach`: the
	 * locations the reader works for, null for every location.
	 */
	toCountAgain(reach?: readonly string[] | null): Promise<PurchaseEntry[]>;
	/**
	 * A posted count's part in that list, in the count's own transaction. `countedIn`: the items it counted, at its
	 * place (null: at every location), leave the list. `reopen`: the count is reversed, so what it had taken off waits
	 * again. Each entry it changes gets its next version, so nobody saves an older copy over it.
	 */
	settleCountAgain(
		change: { countedIn: string; variantIds: readonly string[]; locationId: string | null } | { reopen: string },
		context?: TransactionContext,
	): Promise<void>;
	/**
	 * A-51: the entries still waiting on a purchase order (a draft or a checked entry that names it), oldest first,
	 * as a refusal names them: an order cannot be cancelled or closed short under them.
	 */
	waitingOnOrder(
		purchaseOrderId: string,
		context?: TransactionContext,
	): Promise<Array<Pick<PurchaseEntry, 'id' | 'billNumber' | 'status'>>>;
}

export interface SupplierPaymentRepository {
	forEntry(entryId: string): Promise<SupplierPayment[]>;
	forSupplier(supplierId: string): Promise<SupplierPayment[]>;
	save(payment: SupplierPayment, context?: TransactionContext): Promise<void>;
	findById(id: string): Promise<SupplierPayment | null>;
}

export interface PurchaseReturnRepository {
	findById(id: string, context?: TransactionContext): Promise<PurchaseReturn | null>;
	list(filter: DocumentListFilter): Promise<ListPage<PurchaseReturn> & { counts: Record<string, number> }>;
	save(doc: PurchaseReturn, expectedVersion: number | null, context?: TransactionContext): Promise<number>;
	remove(id: string, context?: TransactionContext): Promise<void>;
	/** `context`: read in a step that writes the entry too, so two returns of one bill never count on the same rest. */
	forEntry(entryId: string, context?: TransactionContext): Promise<PurchaseReturn[]>;
	forSupplier(supplierId: string): Promise<PurchaseReturn[]>;
	/** What one supplier credit note settles across returns, by its key; null for a note not used yet. */
	creditNote(key: string, context?: TransactionContext): Promise<ReturnCreditNote | null>;
	/**
	 * Keeps a credit note's total and what it settles, in the settlement's own transaction. `expectedUsedPaise` is what it
	 * stood at when read (null: not used yet); one used by another return meanwhile raises
	 * `CreditNoteUsedMeanwhileError`.
	 */
	saveCreditNote(
		note: ReturnCreditNote,
		expectedUsedPaise: number | null,
		context?: TransactionContext,
	): Promise<void>;
	/** Records the send request key so a repeated Send never sends twice (idempotency). */
	claimSendKey(key: string, returnId: string, context?: TransactionContext): Promise<'claimed' | 'seen'>;
}

export interface StockHoldRecord {
	id: string;
	variantId: string;
	productId: string;
	quantity: number;
	reason: HoldReason;
	note: string;
	since: string;
	byId: string | null;
	status: 'open' | 'released' | 'written_off' | 'returned';
	closedAt: string | null;
	closedBy: string | null;
	/** The purchase entry the held pieces came from, when known (returns to supplier). */
	entryId: string | null;
	/**
	 * Where the held pieces are (brief "Locations, refunds and money from abroad" §2, 2026-12-07); none on holds made
	 * before, which count as the default stock location's.
	 */
	locationId?: string | null;
}

/** One location for a read that keeps to it; `orUnplaced` also takes what has no location (the default location). */
export interface StockPlaceFilter {
	locationId: string;
	orUnplaced: boolean;
}

export interface StockHoldRepository {
	findById(id: string, context?: TransactionContext): Promise<StockHoldRecord | null>;
	open(filter: {
		reason?: string;
		q?: string;
		variantIds?: readonly string[];
		page: number;
		pageSize: number;
		/** §2: the holds at one location. */
		at?: StockPlaceFilter;
	}): Promise<ListPage<StockHoldRecord> & { counts: Record<string, number> }>;
	/** Open holds on one item; at one location when named (§2). */
	openForVariant(variantId: string, at?: StockPlaceFilter): Promise<StockHoldRecord[]>;
	/** The open holds on these items added up by reason ("1 held: at an exhibition"); at one location when named. */
	openByReason(
		variantIds: readonly string[],
		at?: StockPlaceFilter,
	): Promise<{ variantId: string; reason: HoldReason; quantity: number }[]>;
	save(hold: StockHoldRecord, context?: TransactionContext): Promise<void>;
}

export interface AdjustmentRequestRepository {
	findById(id: string, context?: TransactionContext): Promise<AdjustmentRequest | null>;
	list(filter: {
		status: 'pending' | 'approved' | 'rejected';
		q?: string;
		page: number;
		pageSize: number;
		/** V-19: the reader's location ids, or null for every location; adjustments with none stay in. */
		reach?: readonly string[] | null;
	}): Promise<ListPage<AdjustmentRequest>>;
	pendingCount(): Promise<number>;
	/** A change already made with this request key (a repeated press of the same button). */
	findByRequestKey(key: string): Promise<AdjustmentRequest | null>;
	save(request: AdjustmentRequest, requestKey: string | null, context?: TransactionContext): Promise<void>;
	/**
	 * Audit 2 B-14: the first write of a decision, inside its transaction: true only while the request still stands as
	 * `expect` says (`pending`; or `unreversed`: applied and not reversed). Two presses at the same moment both write
	 * the same record, so one transaction runs again and then finds it taken.
	 */
	claim(id: string, expect: 'pending' | 'unreversed', context?: TransactionContext): Promise<boolean>;
	/** Decisions on a requester's own requests they have not opened yet (the bell, i05b). */
	unseenDecisions(requesterId: string): Promise<AdjustmentRequest[]>;
	markSeen(requesterId: string, ids: readonly string[]): Promise<void>;
}

export interface StockCountRepository {
	findById(id: string, context?: TransactionContext): Promise<StockCount | null>;
	list(filter: {
		filter: string;
		page: number;
		pageSize: number;
		/** V-19: the reader's location ids, or null for every location; counts of every location stay in. */
		reach?: readonly string[] | null;
	}): Promise<ListPage<StockCount> & { counts: Record<string, number> }>;
	save(count: StockCount, expectedVersion: number | null, context?: TransactionContext): Promise<number>;
	/** Variants whose last posted count had a difference ("items that differed last time"). */
	lastDifferences(): Promise<string[]>;
	/**
	 * What posted counts that stand (never a reversed one) counted of these items from a day on, at one location or at
	 * every location: one row per count and item. Read inside `context`, it is what a bill posting there is judged on.
	 */
	countedFrom(
		filter: { variantIds: readonly string[]; day: string; locationId: string | null },
		context?: TransactionContext,
	): Promise<CountedLine[]>;
	/** Keeps the bills that took the place of what a posted count found over on one item (`StockCountLine.cameWith`). */
	keepCameWith(
		countId: string,
		variantId: string,
		cameWith: NonNullable<StockCountLine['cameWith']>,
		context?: TransactionContext,
	): Promise<void>;
}

/** One item of a posted count, with what of the count itself a bill entered after it needs. */
export interface CountedLine {
	count: Pick<StockCount, 'id' | 'number' | 'startedAt' | 'locationId' | 'posting' | 'yearEnd'> & {
		postedAt: string;
	};
	line: StockCountLine;
}

/** What an opening-stock paper says of an item: its title, its options and the unit it is counted in. */
export interface OpeningStockItem {
	title: string;
	optionsLabel: string;
	soldBy: 'piece' | 'metre';
}

/** One posted opening-stock load (o01): every row with its cost, kept for audit. */
export interface OpeningStockRecord {
	id: string;
	number: string;
	requestKey: string;
	/** When and by whom it was keyed. */
	postedAt: string;
	postedBy: string | null;
	/**
	 * The load's own day, the day before the books start, which its stock movements and cost layers carry too. It follows
	 * the books' start in the same transaction (`moveTo`); its number stays as issued. A load keyed before loads had a
	 * day of their own has none until the release step `opening-stock-day` gives it one.
	 */
	on?: string | null;
	rows: Array<{
		variantId: string;
		productId: string;
		sku: string;
		quantity: number;
		unitCostINR: number;
		/** The day typed for the goods; null for a row left blank, whose goods came by the load's own day. */
		receivedOn: string | null;
		layerId: string;
		note: string;
		/**
		 * Copied value, kept as issued on purpose: written with the load in its own step, so a product renamed or sold by
		 * another unit later changes no posted paper. Absent on a load from before it was kept, which prints today's.
		 */
		item?: OpeningStockItem;
	}>;
	totalUnits: number;
	totalValueINR: number;
}

export interface OpeningStockRepository {
	findByRequestKey(key: string): Promise<OpeningStockRecord | null>;
	save(record: OpeningStockRecord, context?: TransactionContext): Promise<void>;
	list(): Promise<OpeningStockRecord[]>;
	/** How many rows of the loads that have a day say their goods came on or after `from` and before `before`. */
	receivedBetween(from: string, before: string, context?: TransactionContext): Promise<number>;
	/**
	 * Moves every load that has a day of its own to another one, with its stock movements, its cost layers and the
	 * received day of the rows left blank, in the transaction that moves the books' start. Answers how many moved.
	 */
	moveTo(on: string, context: TransactionContext): Promise<number>;
}

/** Raised when the register of issued numbers already holds the number (or the count) being issued. */
export class NumberAlreadyIssuedError extends Error {
	constructor(
		readonly key: NumberSeriesKey,
		readonly number: string,
	) {
		super(`${number} was already issued in ${key.series} for ${key.scope}`);
		this.name = 'NumberAlreadyIssuedError';
	}
}

/** What the issuing document says about itself, kept on the register's line. */
export interface NumberIssueFacts {
	/** The document's own date (India day), which decided the year. */
	day: string;
	/** The record the number is printed on, when the caller names it. */
	holder: NumberHolder | null;
	/** Who took it, and when. */
	by: string | null;
	at: string;
	/** The GSTR-1 whose table 13 lists a paper entered late (`IssuedNumber.reportedIn`). */
	reportedIn?: PaperReturnMonth;
}

/** How setting an opening number ended. */
export type OpeningNumberOutcome =
	| { outcome: 'set'; opening: OpeningNumber }
	/** Another opening number is saved (and was not the one being replaced). */
	| { outcome: 'already_set'; opening: OpeningNumber }
	/** The series has issued a number in that year, so its start can no longer be chosen. */
	| { outcome: 'already_issued' };

/**
 * Document numbers (numbering review, 23 Dec 2026): the one allocator. A count is taken and the number printed from
 * it is written to the register of issued numbers by one call, inside the caller's transaction, so a document that is
 * refused or fails keeps neither and the next document takes the same number. Nothing else hands out a count.
 */
/**
 * Where a counter stands: the count its next paper would take, the register's line with its highest count (null when
 * it has issued nothing) and its opening number (null when none was set).
 */
export interface NumberSeriesStand {
	key: NumberSeriesKey;
	nextCount: number;
	last: IssuedNumber | null;
	opening: OpeningNumber | null;
}

export interface NumberAllocatorPort {
	/**
	 * Takes the next count of a series, never at or below the highest count the register holds for it (a counter moved
	 * back cannot repeat a number, B-24), prints the number with `print` and writes its register line. Refuses to run
	 * outside a transaction. Throws `NumberAlreadyIssuedError` when the register already holds the printed number.
	 */
	issue(
		key: NumberSeriesKey,
		print: (count: number) => string,
		facts: NumberIssueFacts,
		context?: TransactionContext,
	): Promise<IssuedNumber>;
	/**
	 * Moves a counter past one count without printing it, outside any transaction, so the move stays when the save
	 * that met the clash is undone. Only for a series that may skip a number: the order number, when the number its
	 * next count prints is already an order's. Never for a GST series, whose numbers run without a gap.
	 */
	skip(key: NumberSeriesKey): Promise<void>;
	/**
	 * Meets whoever is issuing a number of these counters at this moment, without taking one: of the two steps, the one
	 * that saves later runs again and sees what the other saved. For a save that has just found no paper and goes on as if
	 * there were none. No count moves, and a counter that wasn't there isn't there afterwards. Refuses to run outside a
	 * transaction.
	 */
	meet(keys: readonly NumberSeriesKey[], context: TransactionContext): Promise<void>;
	/** The count the next document would get, without taking it (the post confirmation, p09). */
	peek(key: NumberSeriesKey): Promise<number>;
	/**
	 * Go-live: sets the last number another system issued for a series, scope and year, only while its counter does not
	 * exist (insert-only, so two people or a double click set it once). With `replaces`, corrects the saved opening
	 * number, higher or lower, only over the number its editor read and only until the series issues its first number
	 * in that year; after that it never changes.
	 */
	setOpeningNumber(opening: OpeningNumber, replaces: number | null): Promise<OpeningNumberOutcome>;
	/** Every opening number saved, newest first. */
	openingNumbers(): Promise<OpeningNumber[]>;
	/**
	 * The register's lines for a printed number among some series, oldest first: which paper a number was issued on
	 * and who counted it (a receipt's number: a GST receipt voucher or a money receipt, and under which registration).
	 */
	findIssued(series: readonly NumberSeries[], number: string): Promise<IssuedNumber[]>;
	/**
	 * The register's lines of some series under some scopes whose paper is dated from `from` to `to` (India days): by
	 * the line's own day, or, for a line found by the release step (no day), by the India day of the moment it keeps.
	 * GSTR-1 table 13 reads a registration's papers of a period with it: `months` are the period's, and a line that
	 * carries a month (`reportedIn`) is then read by that month instead of its day.
	 */
	issuedBetween(query: {
		series: readonly NumberSeries[];
		scopes: readonly string[];
		from: string;
		to: string;
		months?: readonly string[];
	}): Promise<IssuedNumber[]>;
	/**
	 * Writes the register line of a number that was not taken through `issue`: one issued before the register, kept
	 * by a paper that is written again (a journal voucher's later version keeps its voucher's number). Written only
	 * when the register holds neither the printed number nor its count; a line already there is never changed.
	 * Answers whether it wrote. No counter moves: `issue` already counts above the highest count the register holds.
	 */
	keepFound(line: IssuedNumber, context?: TransactionContext): Promise<boolean>;
	/** Where each of some counters stands, in the order asked (Settings › Document numbering). */
	stands(keys: readonly NumberSeriesKey[]): Promise<NumberSeriesStand[]>;
	/** The register's line with the highest count of a series and scope, in one year or (without `year`) in any. */
	highestIssued(key: Pick<NumberSeriesKey, 'series' | 'scope'> & { year?: string }): Promise<IssuedNumber | null>;
	/**
	 * The highest number printed after `prefix` with digits only (`ST10482` → 10482) in a series and scope, or null:
	 * what a running order number's start is checked against (B-24).
	 */
	highestRunningNumber(series: NumberSeries, scope: string, prefix: string): Promise<number | null>;
}

export interface InventorySettingsRepository {
	get(context?: TransactionContext): Promise<InventorySettings>;
	/**
	 * Writes what it is given; a field left out keeps what is stored. Only over the copy the editor read (null: never
	 * saved), else throws `StaleVersionError` naming the newer one.
	 */
	save(settings: InventorySettings, expectedUpdatedAt: string | null, context?: TransactionContext): Promise<void>;
	/**
	 * Sets only how far a full count may be worked back or forward to the year's end, whatever else of the settings is
	 * being saved at the same moment; null goes back to the law data's distance. The settings' own stamp stays: the page
	 * that saves them doesn't show this number, so a copy of it read before is not out of date.
	 */
	setCountRollDays(days: number | null, context?: TransactionContext): Promise<void>;
}

/**
 * Settings › Shop details (R3-1): one record for the shop. `get` gives each detail from the place it is typed in (core
 * `shopDetailsNow`), and null while none of them has any. `save` writes what it is given and nothing else, only over the
 * copy the editor read (`expectedUpdatedAt`, null for the first save), and throws `StaleVersionError` naming the newer
 * copy otherwise. `nameHome` says which registration is the home one, whatever GSTIN it has later.
 */
export interface ShopDetailsRepository {
	get(context?: TransactionContext): Promise<ShopDetails | null>;
	save(
		details: Partial<ShopDetails> & Pick<ShopDetails, 'updatedAt' | 'updatedBy'>,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void>;
	nameHome(registrationId: string, context?: TransactionContext): Promise<void>;
}

/**
 * Stock movements beyond the plain ledger: held pieces, cost layers drawn from a named layer
 * (a return goes back at its own entry's cost) and FIFO, and the read sides the screens need.
 */
export interface StockMovementPort {
	/**
	 * Atomically moves on-hand, held and reserved for a variant and appends one ledger row. A change
	 * that would take on-hand below held + reserved, or held or reserved below 0, matches nothing and
	 * throws. `reservedDelta` keeps pieces for orders (`DEC-STOCK-RESERVE`); omitted, it is 0.
	 */
	move(
		input: {
			variantId: string;
			productId: string;
			quantityDelta: number;
			heldDelta: number;
			reservedDelta?: number;
			source: string;
			reasonCode: string | null;
			note: string | null;
			referenceType: string | null;
			referenceId: string | null;
			referenceNumber: string | null;
			actorUserId: string | null;
			approverUserId: string | null;
			at: string;
			/**
			 * Audit V-11: the document's own day (`YYYY-MM-DD`), the day the books date this move by, such as a purchase's
			 * goods-received day. Stock value on a past day reads it. Left out: the India day of `at`.
			 */
			on?: string | null;
			/** Where the pieces move (accounts brief F4); the API fills the default stock location when omitted. */
			locationId?: string | null;
			/**
			 * The move lets go of an unpaid checkout's hold (OD1). Those pieces never left the shop, so it never
			 * starts a product's Back in stock badge (owner, 2026-12-05).
			 */
			checkoutHoldEnded?: boolean;
			/**
			 * The location's stock stays off the website (brief "Locations, refunds and money from abroad" §2, decision 4
			 * Option A, 2026-12-07): the free pieces the move changes change the variant's `offWebsite` too, so the
			 * website sells only stock at the locations that ship online orders. The API sets it from the location.
			 */
			offWebsite?: boolean;
			/**
			 * Part 7 (locations brief §8, approved 7 Dec 2026): the move must also fit the location's own share: on hand
			 * there stays at least held + reserved there, or it matches nothing and throws. A counter sale takes stock
			 * only at its store, and an order reserved at its ships-from location can't take a piece another order holds.
			 */
			guardLocation?: boolean;
			/**
			 * The pieces taken must be the website's to sell (core `websiteFreeToSell`): free at the locations that ship
			 * online orders, all together, or it matches nothing and throws. A shop order asks it for every piece, so a
			 * piece kept at a store that doesn't ship is never sold online, not even while the order has no place yet.
			 */
			guardWebsite?: boolean;
		},
		context?: TransactionContext,
	): Promise<{ ledgerId: string; onHandAfter: number; heldAfter: number }>;
	/**
	 * Each variant's stock split by location (N1); variants with no split yet return no rows. With `context` it is read
	 * inside that transaction, so what is decided from it and a guarded `move` after it judge the same moment: when
	 * another sale lands in between, the move conflicts and the whole step runs again, instead of being refused.
	 */
	locationStock(variantIds: readonly string[], context?: TransactionContext): Promise<LocationStock[]>;
	/**
	 * What one document still keeps for itself, per variant and location, from its own ledger rows (the sum of their
	 * `reservedDelta`; rows netting to nought are left out). A release or a sale then happens where the pieces were kept,
	 * not wherever the default stock location is by then (relayed by the droplet scaling chat, 19 Dec 2026).
	 */
	reservedFor(referenceType: string, referenceId: string, context?: TransactionContext): Promise<ReservedAt[]>;
	/**
	 * §2, decision 4: works out again every variant's free stock kept off the website from its split by location, given
	 * the locations whose stock stays off it (after a location's switches change, and once on release). Answers the
	 * products whose figure changed, for the shop to refresh.
	 */
	recountOffWebsite(locationIds: readonly string[]): Promise<{ variants: number; productIds: string[] }>;
	/**
	 * Places stock that has no location yet at one location, once (F4 migration): the variant's own totals
	 * become that location's row, and past ledger rows and cost layers without a location get it. Idempotent.
	 */
	placeUnlocatedStock(locationId: string): Promise<{ variants: number; ledgerRows: number; layers: number }>;
	/**
	 * Takes units out of one named layer; throws when the layer no longer holds them. `on`: the day the books date the
	 * draw by (audit V-11); left out, today in India.
	 */
	consumeLayer(layerId: string, quantity: number, context?: TransactionContext, on?: string | null): Promise<void>;
}

/** One document's pieces still kept at one place: null is stock kept before the business had any location. */
export interface ReservedAt {
	variantId: string;
	locationId: string | null;
	reserved: number;
}

/** What purchase lines, stock rows and counts need to know about a variant and its product. */
export interface StockItemFacts {
	variantId: string;
	productId: string;
	sku: string;
	barcode: string | null;
	title: Record<string, string>;
	optionsLabel: string;
	galleryAssetId: string | null;
	productType: 'simple' | 'variable' | 'bundle';
	productStatus: 'draft' | 'live' | 'disabled' | 'discontinued';
	soldBy: 'piece' | 'metre';
	madeToOrder: boolean;
	tracked: boolean;
	/** The code the piece is sold under now (`hsnSoldUnder`): its variant's, its product's or its main category's. */
	hsnCode: string | null;
	categoryIds: string[];
	categoryName: string | null;
	sellingPriceINR: number;
	mrpINR: number | null;
	onHand: number;
	held: number;
	/** Pieces kept for orders (`DEC-STOCK-RESERVE`). */
	reserved: number;
	lowStockLevel: number | null;
	variantCount: number;
}

export interface StockLayerRow {
	id: string;
	variantId: string;
	receivedAt: string;
	sourceType: string;
	sourceNumber: string | null;
	purchaseInvoiceId: string | null;
	sourceLineId: string | null;
	/** The line of `purchaseInvoiceId` the pieces were bought on (core `boughtOnLine`); null with no entry. */
	entryLineId: string | null;
	quantityReceived: number;
	quantityRemaining: number;
	unitCostINR: number;
	/** Audit R-04: the GST rate on the bill these pieces came in on; null when not kept. */
	inputTaxRatePct: number | null;
	/** Where the pieces sit (D15); null on layers placed before locations, which count as the default location's. */
	locationId?: string | null;
}

export interface StockLedgerRow {
	id: string;
	variantId: string;
	productId: string;
	quantityDelta: number;
	heldDelta: number;
	balanceAfter: number;
	heldAfter: number;
	source: string;
	reasonCode: string | null;
	note: string | null;
	referenceType: string | null;
	referenceId: string | null;
	referenceNumber: string | null;
	actorUserId: string | null;
	approverUserId: string | null;
	createdAt: string;
}

/**
 * The read side of stock: item facts, search, list rows, layers, ledger history and the sums
 * reports need. Writes stay with the aggregate repositories and `StockMovementPort`.
 */
export interface StockReadRepository {
	items(variantIds: readonly string[]): Promise<Map<string, StockItemFacts>>;
	/** Variants of a product, base variant first (the variant grid). */
	variantsOfProduct(productId: string): Promise<StockItemFacts[]>;
	/** SKU, barcode or title words; whole-word prefix match, live and draft products first. */
	search(q: string, limit: number): Promise<StockItemFacts[]>;
	bySku(skus: readonly string[]): Promise<Map<string, StockItemFacts>>;
	list(filter: {
		q?: string;
		filter: 'all' | 'low' | 'out' | 'held' | 'sold_to_ship' | 'older_180';
		categoryId?: string;
		page: number;
		pageSize: number;
		olderThan: string;
		/**
		 * The items with pieces sold on a tax invoice and waiting for their parcel, as the caller worked them out
		 * (core's `soldToShip`); the `sold_to_ship` filter keeps the list to them.
		 */
		sold?: readonly string[];
		/**
		 * §2 (brief "Locations, refunds and money from abroad", 2026-12-07): the items held at one location, with that
		 * location's on hand, held and kept for orders; "older than" reads the cost layers there.
		 */
		at?: StockPlaceFilter;
	}): Promise<{
		items: StockItemFacts[];
		total: number;
		counts: { low: number; out: number; held: number; older180: number };
		/** Those of `sold` among the items the list is showing (its place, search and category). */
		sold: { variantId: string; metre: boolean }[];
	}>;
	/** The tiles' totals: the company's, or one location's (§2). */
	totals(
		at?: StockPlaceFilter,
	): Promise<{ pieces: number; metresTenths: number; low: number; out: number; held: number }>;
	openLayers(variantIds: readonly string[]): Promise<StockLayerRow[]>;
	layersOf(variantId: string): Promise<StockLayerRow[]>;
	/** Every layer the entry's pieces are or were in: the ones it made, and those they were transferred to. */
	layersForEntry(entryId: string): Promise<StockLayerRow[]>;
	ledger(filter: {
		variantId?: string;
		source?: string;
		from?: string;
		to?: string;
		actorId?: string;
		referenceIds?: readonly string[];
		page: number;
		pageSize: number;
	}): Promise<{ items: StockLedgerRow[]; total: number }>;
	/** Net units sold (orders placed less cancelled) per variant since an instant; at one location when named (§2). */
	soldSince(
		variantIds: readonly string[] | null,
		since: string,
		locationId?: string | null,
	): Promise<Map<string, number>>;
	/**
	 * Net on-hand movement per variant since an instant, leaving out one reference (a count); at one location when named.
	 * `until` (audit 2 A-64): per variant, only movements up to that instant (when the count's line was counted); a
	 * variant not in it counts to now. A move recorded after that instant of a day before it (a bill of last week's goods
	 * entered while the count waits for its review) had happened when the line was counted, so it counts too.
	 */
	movedSince(
		variantIds: readonly string[],
		since: string,
		excludeReferenceId: string | null,
		locationId?: string | null,
		until?: ReadonlyMap<string, string>,
	): Promise<Map<string, number>>;
	/** Variants with any ledger row at all (opening stock refuses them). */
	withMovements(variantIds: readonly string[]): Promise<Set<string>>;
	lastSoldOn(variantIds: readonly string[]): Promise<Map<string, string>>;
	/** Variants that have open layers older than an instant (ageing, "older than 180 days"). */
	variantsWithLayersBefore(
		before: string,
		page: number,
		pageSize: number,
	): Promise<{ variantIds: string[]; total: number }>;
	/**
	 * Value at cost and units per variant as they stood at the end of a day (valuation report).
	 * `uncostedUnits` are units no cost layer covers (stock typed in before the ledger existed).
	 */
	valuationAsOf(
		endOfDay: string,
	): Promise<Array<{ variantId: string; units: number; valueINR: number; uncostedUnits: number }>>;
	/** Product SKUs in a category (the next SKU for a draft product, p05). */
	productSkusInCategory(categoryId: string): Promise<string[]>;
	/** Variants in categories (stock counts by category), or every tracked variant. */
	variantIdsInScope(scope: { kind: 'all' | 'categories'; categoryIds: readonly string[] }): Promise<string[]>;
}
