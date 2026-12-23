import type {
	AccountGroup,
	ChartOfAccounts,
	DocumentLock,
	GstReturnFiling,
	JournalVoucher,
	Ledger,
	PeriodLock,
	VoucherDraft,
	VoucherKind,
	BooksImport,
	ExpenseBill,
	ExpenseBillStatus,
} from '@saha-textile/contracts';

import type { StatementLine } from '../ledger/ledger-rules';
import type { TransactionContext } from './transaction-manager.port';
import type { PlaceSet } from '../locations/location-rules';

/**
 * The general ledger's storage (accounts brief Q, T, D10). Vouchers and their lines are written in the caller's
 * transaction with the document that posts them; nothing here edits or deletes a posted line.
 */
export interface GeneralLedgerRepository {
	chart(): Promise<ChartOfAccounts>;
	/** First run only: writes the starting chart when there is none (a second call changes nothing). */
	seedChart(chart: ChartOfAccounts): Promise<boolean>;
	saveGroup(group: AccountGroup): Promise<void>;
	/** Refused with `StaleRevisionError` when `expectedUpdatedAt` no longer matches. */
	saveLedger(ledger: Ledger, expectedUpdatedAt: string | null): Promise<void>;
	findVoucherByKey(idempotencyKey: string, context?: TransactionContext): Promise<JournalVoucher | null>;
	/** Writes the voucher and one line row per line; a repeated idempotency key throws `duplicate_voucher_key`. */
	insertVoucher(voucher: JournalVoucher, context?: TransactionContext): Promise<void>;
	markReversed(voucherId: string, reversedById: string, context?: TransactionContext): Promise<void>;
	/**
	 * E1: the version a later one replaces, with the voucher that reverses it: both become `replaced` (they and their
	 * line rows leave the lists and statements, never the balances), and the earlier version names its successor and
	 * its reversal. Refused with `StaleRevisionError` when that version was replaced or reversed meanwhile.
	 */
	replaceVersion(previousId: string, nextId: string, reversalId: string, context?: TransactionContext): Promise<void>;
	/** Every version of a voucher by its first version's id, version 1 first. */
	versionsOf(firstVersionId: string): Promise<JournalVoucher[]>;
	getVoucher(id: string): Promise<JournalVoucher | null>;
	listVouchers(query: {
		from: string;
		to: string;
		kinds: readonly VoucherKind[];
		search: string;
		page: number;
		pageSize: number;
	}): Promise<{ items: JournalVoucher[]; total: number }>;
	/**
	 * Debit minus credit of a ledger before a day, at a set of locations. The set is two-way, never one list with a
	 * special meaning: "every location" is said in so many words and an empty list reads nothing (audit IB-1: an
	 * empty list read as "no filter" showed every location's ledger to a person with none).
	 */
	balanceBefore(ledgerId: string, day: string, locations: PlaceSet): Promise<number>;
	statementLines(ledgerId: string, from: string, to: string, locations: PlaceSet): Promise<StatementLine[]>;
	/** Debit minus credit of every ledger up to and including a day (Q1 balances), at a set of locations. */
	/** Year-closing entries (T3) never count here, so every report reads a closed year as it was. */
	balancesAt(day: string, locations: PlaceSet): Promise<Record<string, number>>;
	/** Vouchers set to undo themselves on or before a day and not yet reversed (Q3 reversal date). */
	dueReversals(day: string): Promise<JournalVoucher[]>;
	/** Whether any posted line uses the ledger (a used ledger is switched off, never removed). */
	ledgerInUse(ledgerId: string): Promise<boolean>;
	/** Q3 drafts: not posted, no number. */
	listDrafts(): Promise<VoucherDraft[]>;
	getDraft(id: string): Promise<VoucherDraft | null>;
	/**
	 * Refused with `StaleRevisionError` when `expectedUpdatedAt` no longer matches (null = a new draft), and with
	 * `duplicate_draft_key` when a new draft's `key` is already taken.
	 */
	saveDraft(draft: VoucherDraft, expectedUpdatedAt: string | null, context?: TransactionContext): Promise<void>;
	deleteDraft(id: string, context?: TransactionContext): Promise<void>;
}

export interface PeriodLockRepository {
	list(): Promise<PeriodLock[]>;
	save(locks: readonly PeriodLock[]): Promise<void>;
}

/** Who takes a document: a lock as claimed, before anyone asks its holder to let it go. */
export type DocumentLockClaim = Omit<DocumentLock, 'releaseAskedBy' | 'releaseAskedAt'>;

export interface DocumentLockRepository {
	get(documentType: string, documentId: string): Promise<DocumentLock | null>;
	/**
	 * Takes the lock when it is free, stale (last active before `staleBefore`) or already held by this person;
	 * otherwise returns the holder's lock unchanged. Atomic.
	 */
	acquire(lock: DocumentLockClaim, staleBefore: string): Promise<DocumentLock>;
	/** Moves the lock to another person regardless of the holder (a take-over, logged by the caller). */
	takeOver(lock: DocumentLockClaim): Promise<DocumentLock>;
	touch(documentType: string, documentId: string, holderId: string, at: string): Promise<boolean>;
	release(documentType: string, documentId: string, holderId: string): Promise<void>;
	/** B7: records that someone asked the holder to let it go; false when nobody holds it. */
	askRelease(documentType: string, documentId: string, askedBy: string, at: string): Promise<boolean>;
	/** Brief 26 N2: the documents a person holds, for the worklist row of a release asked of them. */
	heldBy(holderId: string): Promise<DocumentLock[]>;
}

/** Returns marked filed (G8): one per GSTIN, return and month. */
export interface GstReturnRepository {
	list(): Promise<GstReturnFiling[]>;
	/** Refused with `duplicate_gst_filing` when that return is already marked filed. */
	insert(filing: GstReturnFiling): Promise<void>;
}

/** Where money lands (approved 24 Nov, AP-D1): one setting; a save refused with `money_landing_changed` when stale. */
export interface MoneyLandingRepository {
	get(): Promise<import('@saha-textile/contracts').MoneyLanding>;
	save(landing: import('@saha-textile/contracts').MoneyLanding, expectedUpdatedAt: string | null): Promise<void>;
}

/** T3: a financial year's close, one record per year (`2026-27`). */
export interface YearCloseRecord {
	year: string;
	accrualsConfirmedBy: string | null;
	accrualsConfirmedAt: string | null;
	suspenseNote: string | null;
	closingVoucherId: string | null;
	profitPaise: number | null;
	/** YC1: where the profit goes (null: the kind's default), the voucher that moved it, and the choice it posted. */
	profitChoice?: import('@saha-textile/contracts').ProfitChoice | null;
	profitVoucherId?: string | null;
	postedChoice?: string | null;
	/** V-15: statement balances on the year's last day as the accountant confirmed them, by bank account. */
	bankBalances?: Record<string, { paise: number; by: string | null; at: string }>;
	/** A-27: the owner's notes that a warehouse was not physically counted, by location id ("*": every warehouse). */
	stockNotCounted?: Record<string, import('@saha-textile/contracts').YearCloseMark>;
	/** A-27: full counts further from the year's end than the distance, accepted for the year with a reason, by count. */
	stockCountsAccepted?: Record<string, import('@saha-textile/contracts').YearCloseMark>;
	/** A-27: how each warehouse's stock was settled, kept when the year closes (the statements' notes read it). */
	stockBasis?: import('@saha-textile/contracts').YearEndStock['locations'];
	/** C-19: months the owner paid the staff outside the app, by month. */
	payrollOutside?: Record<string, import('@saha-textile/contracts').YearCloseMark>;
	closedBy: string | null;
	closedAt: string | null;
	updatedAt: string;
}

/** I1: books brought in from another program, each undoable until a new entry is posted. */
export interface BooksImportRepository {
	list(): Promise<(BooksImport & { vouchersAtImport: number })[]>;
	get(id: string): Promise<(BooksImport & { vouchersAtImport: number }) | null>;
	save(entry: BooksImport & { vouchersAtImport: number }): Promise<void>;
}

export interface YearCloseRepository {
	get(year: string): Promise<YearCloseRecord | null>;
	save(record: YearCloseRecord): Promise<void>;
}

/** Brief 25 EB1: bills for services and expenses; saving checks the version read (a draft edited twice). */
export interface ExpenseBillRepository {
	/** Newest bill first; `from` and `to` bound the bill date (both inclusive). */
	list(query: {
		supplierId?: string;
		status?: ExpenseBillStatus;
		from?: string;
		to?: string;
	}): Promise<ExpenseBill[]>;
	get(id: string): Promise<ExpenseBill | null>;
	/** Refused with `expense_bill_changed` when the stored version isn't `expectedVersion` (null: a new bill). */
	save(bill: ExpenseBill, expectedVersion: number | null, context?: TransactionContext): Promise<ExpenseBill>;
}
