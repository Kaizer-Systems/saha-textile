import type {
	AccountGroup,
	ChartOfAccounts,
	DocumentLock,
	GstReturnFiling,
	JournalVoucher,
	Ledger,
	OldDaySignOff,
	PeriodLock,
	VoucherDraft,
	VoucherKind,
	BooksImport,
	ExpenseBill,
	ExpenseBillStatus,
} from '@saha-textile/contracts';

import type { PostedDays } from '../company/books-start';
import type { StatementLine } from '../ledger/ledger-rules';
import type { TransactionContext } from './transaction-manager.port';
import type { PlaceSet } from '../locations/location-rules';

/**
 * The general ledger's storage (accounts brief Q, T, D10). Vouchers and their lines are written in the caller's
 * transaction with the document that posts them; nothing here edits or deletes a posted line.
 */
export interface GeneralLedgerRepository {
	chart(): Promise<ChartOfAccounts>;
	/** The chart as the step of `context` sees it: what the step itself added to it included. */
	chartIn(context: TransactionContext): Promise<ChartOfAccounts>;
	/** First run only: writes the starting chart when there is none (a second call changes nothing). */
	seedChart(chart: ChartOfAccounts): Promise<boolean>;
	saveGroup(group: AccountGroup, context?: TransactionContext): Promise<void>;
	/** A new ledger, saved with the step of `context`. Refused with `StaleRevisionError` when its id or key is taken. */
	addLedger(ledger: Ledger, context: TransactionContext): Promise<void>;
	/**
	 * A change to a ledger, saved with the step of `context`. Refused with `StaleRevisionError` when `expectedUpdatedAt`
	 * no longer matches.
	 */
	changeLedger(ledger: Ledger, expectedUpdatedAt: string, context: TransactionContext): Promise<void>;
	/** The ledgers of these groups as the step of `context` sees them: its own, and nobody else's saved since it began. */
	ledgersIn(groupIds: readonly string[], context: TransactionContext): Promise<Ledger[]>;
	/** These ledgers, as the step of `context` sees them. */
	ledgersOf(ids: readonly string[], context: TransactionContext): Promise<Ledger[]>;
	/** New ledgers in one go, saved with the step of `context`; nobody else sees them before that step is saved. */
	addLedgers(ledgers: readonly Ledger[], context: TransactionContext): Promise<void>;
	findVoucherByKey(idempotencyKey: string, context?: TransactionContext): Promise<JournalVoucher | null>;
	/** Writes the voucher and one line row per line; a repeated idempotency key throws `duplicate_voucher_key`. */
	insertVoucher(voucher: JournalVoucher, context?: TransactionContext): Promise<void>;
	markReversed(voucherId: string, reversedById: string, context?: TransactionContext): Promise<void>;
	/**
	 * Takes these entries for the bank line being matched to them in this transaction: a write on the records an edit, a
	 * reversal and any other line's match share, so of two at one moment the second starts again and reads what the
	 * first one did. Nothing of the entry itself changes. False when a later version took one's place, or one isn't
	 * there: the match is refused then.
	 */
	claimForBankLine(voucherIds: readonly string[], context: TransactionContext): Promise<boolean>;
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
		/**
		 * V-14: only entries still standing (not reversed, and no reversal), and not the opening balances on this day,
		 * the books' eve: what a list of the entries older than the books holds.
		 */
		standingBefore?: string;
	}): Promise<{ items: JournalVoucher[]; total: number }>;
	/**
	 * The first and the last day posted vouchers stand on, by kind and source, for the day the books start (core
	 * `booksFactsOf`). A voucher undone on its own day leaves nothing in the books, so neither it nor its reversal
	 * counts; one undone on another day counts on the earlier of the two. Replaced versions never count.
	 */
	postedDays(): Promise<PostedDays[]>;
	/**
	 * Debit minus credit of a ledger before a day, at a set of locations. The set is two-way, never one list with a
	 * special meaning: "every location" is said in so many words and an empty list reads nothing (audit IB-1: an
	 * empty list read as "no filter" showed every location's ledger to a person with none).
	 */
	balanceBefore(ledgerId: string, day: string, locations: PlaceSet, context?: TransactionContext): Promise<number>;
	statementLines(ledgerId: string, from: string, to: string, locations: PlaceSet): Promise<StatementLine[]>;
	/** Debit minus credit of every ledger up to and including a day (Q1 balances), at a set of locations. */
	/** Year-closing entries (T3) never count here, so every report reads a closed year as it was. */
	balancesAt(day: string, locations: PlaceSet): Promise<Record<string, number>>;
	/** Vouchers set to undo themselves on or before a day and not yet reversed (Q3 reversal date). */
	dueReversals(day: string): Promise<JournalVoucher[]>;
	/** Whether any posted line uses the ledger (a used ledger is switched off, never removed). */
	ledgerInUse(ledgerId: string, context?: TransactionContext): Promise<boolean>;
	/** Q3 drafts: not posted, no number. */
	listDrafts(): Promise<VoucherDraft[]>;
	getDraft(id: string): Promise<VoucherDraft | null>;
	/**
	 * Refused with `StaleRevisionError` when `expectedUpdatedAt` no longer matches (null = a new draft), and with
	 * `duplicate_draft_key` when a new draft's `key` is already taken.
	 */
	saveDraft(draft: VoucherDraft, expectedUpdatedAt: string | null, context?: TransactionContext): Promise<void>;
	deleteDraft(id: string, context?: TransactionContext): Promise<void>;
	/**
	 * B-21: posting uses a draft up exactly once. Marks the draft as posted with the voucher it became, only while it
	 * is not yet posted, in the posting's transaction; answers the draft as it now stands (the caller compares the
	 * voucher: another one means someone else posted it first), or null when there is no such draft.
	 */
	claimDraft(
		id: string,
		posted: { voucherId: string; number: string; at: string },
		context: TransactionContext,
	): Promise<VoucherDraft | null>;
	/** The vouchers a source posted (its own and their reversals), oldest first. */
	vouchersOfSource(type: string, id: string, context?: TransactionContext): Promise<JournalVoucher[]>;
	/**
	 * The vouchers these kinds of source posted between two days and that still stand: not reversed, and no reversal.
	 * With `moved`, only those dated off their document's own day (`ownDate`), whose month was shut.
	 */
	standingFrom(
		types: readonly string[],
		from: string,
		to: string,
		only?: { moved: boolean },
	): Promise<JournalVoucher[]>;
	/** Every day a posted voucher is dated, as saved, once each. */
	voucherDays(): Promise<string[]>;
	/** The vouchers dated on these days that still stand: not reversed, no reversal, and at their latest version. */
	standingOn(days: readonly string[]): Promise<JournalVoucher[]>;
}

/** Entries on a day the date rules refuse that can't be undone, signed off with a reason ("Days to put right"). */
export interface OldDayRepository {
	signOffs(): Promise<OldDaySignOff[]>;
	/** Keeps a sign-off; false, with nothing written, when the entry is signed off already. */
	sign(signOff: OldDaySignOff, context?: TransactionContext): Promise<boolean>;
}

export interface PeriodLockRepository {
	/** Every row, as the step of `context` sees them. */
	list(context?: TransactionContext): Promise<PeriodLock[]>;
	/**
	 * Saves the rows. A-14: with `expectedAt` (each row's `at` as it was read, null for a month and part with no row,
	 * keyed `<month>:<part>`), every row is replaced only while it still stands as read; `StaleRevisionError` when
	 * someone changed one meanwhile. All of them or none, in the step of `context`: the months' turns
	 * (`booksMonthTurn`) are taken in it, so no entry lands in them unseen.
	 */
	save(
		locks: readonly PeriodLock[],
		expectedAt: ReadonlyMap<string, string | null> | undefined,
		context: TransactionContext,
	): Promise<void>;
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
	takeOver(lock: DocumentLockClaim, context?: TransactionContext): Promise<DocumentLock>;
	touch(documentType: string, documentId: string, holderId: string, at: string): Promise<boolean>;
	release(documentType: string, documentId: string, holderId: string): Promise<void>;
	/** B7: records that someone asked the holder to let it go; false when nobody holds it. */
	askRelease(
		documentType: string,
		documentId: string,
		askedBy: string,
		at: string,
		context?: TransactionContext,
	): Promise<boolean>;
	/** Brief 26 N2: the documents a person holds, for the worklist row of a release asked of them. */
	heldBy(holderId: string): Promise<DocumentLock[]>;
}

/** Returns marked filed (G8): one per GSTIN, return and month. */
export interface GstReturnRepository {
	/** Every filing, as the step of `context` sees them. */
	list(context?: TransactionContext): Promise<GstReturnFiling[]>;
	/** Refused with `duplicate_gst_filing` when that return is already marked filed. */
	insert(filing: GstReturnFiling, context?: TransactionContext): Promise<void>;
	/** Takes a filing marked by mistake off, as it was read (`at`); false when it no longer stands as read. */
	remove(
		filing: Pick<GstReturnFiling, 'gstRegistrationId' | 'returnType' | 'month' | 'at'>,
		context?: TransactionContext,
	): Promise<boolean>;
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
	/**
	 * C-10 (owner, 23 Dec 2026): every close, request to reopen, answer, reopening and the finalised mark, oldest
	 * first. Nothing is overwritten: `closedAt` says how the year stands now, this list says how it got there.
	 */
	history?: import('@saha-textile/contracts').YearCloseEvent[];
	/** C-10: the request to reopen waiting for a second person; null or absent when none waits. */
	reopenRequest?: import('@saha-textile/contracts').YearReopenRequest | null;
	/**
	 * C-10: when the year was last reopened while its closing entries stood. They are out of date from then, whatever
	 * the figures say, until "Post closing entries" runs again (which clears this).
	 */
	closingStaleSince?: string | null;
	/**
	 * C-10: the year before was reopened after this year read its opening figures (partners' capital, closing
	 * entries posted): this year's closing entries are posted again once that year is closed, which clears this.
	 */
	openingChanged?: { year: string; at: string } | null;
	/** C-10: the finalised mark; once set nothing in the year changes. */
	finalised?: import('@saha-textile/contracts').YearFinalised | null;
	updatedAt: string;
	/**
	 * NB-30: how many times the record was saved. A save is taken only while the stored revision is the one read
	 * (`YearCloseRepository.save`), so two people working one year never overwrite each other.
	 */
	revision?: number;
	/**
	 * NB-30: how many times "Post closing entries" was claimed for the year. Each run's vouchers carry keys made from
	 * the year and this number, so one run posts the year's profit once however often it is sent.
	 */
	closingRun?: number;
}

/** I1: books brought in from another program, each undoable until a new entry is posted. */
export interface BooksImportRepository {
	list(): Promise<(BooksImport & { vouchersAtImport: number })[]>;
	get(id: string): Promise<(BooksImport & { vouchersAtImport: number }) | null>;
	/**
	 * Saves an import (a new one, or one being marked undone), in the caller's transaction when given. The same
	 * opening balances stand once (`balancesKey`): a second standing import of them is refused with
	 * `import_already_brought_in`, whatever the caller read before.
	 */
	save(entry: BooksImport & { vouchersAtImport: number }, context?: TransactionContext): Promise<void>;
}

export interface YearCloseRepository {
	get(year: string, context?: TransactionContext): Promise<YearCloseRecord | null>;
	/** Every year that has a record (C-10: which years are closed or finalised), as the step of `context` sees them. */
	list(context?: TransactionContext): Promise<YearCloseRecord[]>;
	/**
	 * Saves the record as its next revision, only while the stored revision is still the record's own (a new record's
	 * is 0); `StaleRevisionError` otherwise. Answers the record as saved. Joins the caller's transaction when given.
	 */
	save(record: YearCloseRecord, context?: TransactionContext): Promise<YearCloseRecord>;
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
	get(id: string, context?: TransactionContext): Promise<ExpenseBill | null>;
	/** Every day a posted bill is dated, as saved, once each. */
	postedDays(): Promise<string[]>;
	/** The posted bills dated on these days. */
	postedOn(days: readonly string[]): Promise<ExpenseBill[]>;
	/** Refused with `expense_bill_changed` when the stored version isn't `expectedVersion` (null: a new bill). */
	save(bill: ExpenseBill, expectedVersion: number | null, context?: TransactionContext): Promise<ExpenseBill>;
}
