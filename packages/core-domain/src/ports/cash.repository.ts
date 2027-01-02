import type {
	CashBox,
	CashSettings,
	CashSheet,
	CashSheetLine,
	ExpenseClaim,
	ExpenseClaimStatus,
	PettyExpense,
} from '@saha-textile/contracts';

import type { CashDays, CashReceived } from '../cash/cash-limits';
import type { CashPaid } from '../cash/cash-paid-limit';
import type { TransactionContext } from './transaction-manager.port';

/** O11 and the claims list: one page and the count behind every chip, over the same period and search. */
export interface CashPage<T, C extends string> {
	items: T[];
	total: number;
	counts: Record<C, number>;
}

/** A search already turned into ids by the caller (boxes and locations by name, people by name): any may match. */
export interface CashMatch {
	boxIds: readonly string[] | null;
	people: readonly string[] | null;
}

/**
 * Cash (accounts brief O1–O14): the settings, boxes, each box's sheets and their lines, petty expenses and staff
 * claims. Sheets and claims are saved by version; a sheet's lines are written once, in the voucher's transaction.
 */
export interface CashRepository {
	/**
	 * Takes these turns inside the transaction (`ledger:<id>`, `payee:<day>:<name>`, `buyer:<day>:<key>`): a write to
	 * one small row each, so of two transactions wanting the same turn the second starts again on what the first saved,
	 * in this copy or another. A rule that reads a total and then adds to it takes its turn first. `day`: the turn is
	 * only for that day, and its row removes itself some days later; null keeps it.
	 */
	takeTurns(turns: readonly string[], day: string | null, context: TransactionContext): Promise<void>;
	/**
	 * How many times a turn that is kept was taken, 0 for one never taken. Work too long for a transaction reads it
	 * before it starts and again with its own turn taken: one more says nobody else was in between.
	 */
	turnsTaken(turn: string, context?: TransactionContext): Promise<number>;
	/**
	 * A ledger's balance before a day, and its cash in less cash out on each later day, this transaction's included:
	 * `booked` by the day the books took each entry, `own` by the day its document has, which is earlier for a document
	 * whose month was shut (`JournalVoucher.ownDate`).
	 */
	ledgerDays(
		ledgerId: string,
		from: string,
		context?: TransactionContext,
	): Promise<{ booked: CashDays; own: CashDays }>;
	/**
	 * Cash taken from buyers on a day at every place: at a counter, by our own staff on delivery, on a business's
	 * account, or paid back after a lost card dispute. A payment or a receipt taken back as entered wrongly was never received, so it is not among them.
	 */
	cashReceivedOn(day: string, context?: TransactionContext): Promise<CashReceived[]>;
	/** Cash taken for these orders on any day: each order's share of a business's cash receipt, and cash paid back too. */
	cashReceivedFor(orderIds: readonly string[], context?: TransactionContext): Promise<CashReceived[]>;

	/**
	 * Every payment in cash to a supplier or a petty payee between two days, both counted, each once: a payment of a
	 * supplier's bill, a payment voucher of its own (an expense bill, a self-invoice, an advance) and a petty expense.
	 * One reversed or cancelled is not among them.
	 */
	cashPaid(from: string, to: string, context?: TransactionContext): Promise<CashPaid[]>;

	settings(context?: TransactionContext): Promise<CashSettings | null>;
	saveSettings(settings: CashSettings, context?: TransactionContext): Promise<void>;

	boxes(context?: TransactionContext): Promise<CashBox[]>;
	box(id: string, context?: TransactionContext): Promise<CashBox | null>;
	/** Inserts or replaces; refused with `duplicate_cash_box_ledger` when another box already uses the ledger. */
	saveBox(box: CashBox, context?: TransactionContext): Promise<void>;

	sheet(id: string, context?: TransactionContext): Promise<CashSheet | null>;
	/** The box's sheet still open, if any (a box has at most one). */
	openSheet(boxId: string, context?: TransactionContext): Promise<CashSheet | null>;
	/** The box's sheet of a day, if any. */
	sheetOn(boxId: string, date: string, context?: TransactionContext): Promise<CashSheet | null>;
	/** The box's newest sheet of that day or before: the one a day's cash was counted on, if any did (`countedOn`). */
	lastSheetOn(boxId: string, day: string, context?: TransactionContext): Promise<CashSheet | null>;
	/** The box's sheets closed with a difference nobody has settled, oldest first. */
	unsettled(boxId: string, context?: TransactionContext): Promise<CashSheet[]>;
	/** Refused with `cash_sheet_exists` for a second sheet of the box that day, or a second open one. */
	insertSheet(sheet: CashSheet, context?: TransactionContext): Promise<void>;
	/** Refused with `cash_sheet_changed` when someone saved it since `expectedVersion`; the version goes up by one. */
	saveSheet(sheet: CashSheet, expectedVersion: number, context?: TransactionContext): Promise<CashSheet>;
	listSheets(query: {
		from: string;
		to: string;
		chip: 'all' | 'difference' | 'open';
		locationIds: readonly string[] | null;
		match: CashMatch | null;
		page: number;
		pageSize: number;
	}): Promise<CashPage<CashSheet, 'all' | 'difference' | 'open'>>;
	/** Sheets holding an excess in suspense whose days are up and that isn't released yet (`suspenseEnded`). */
	suspenseDue(today: string): Promise<CashSheet[]>;
	/** Sheets of a month still open or waiting for a manager (T2's checks before a lock). */
	unfinishedIn(month: string): Promise<CashSheet[]>;

	/** Refused with `duplicate_cash_line` for the same voucher on the same box twice. */
	insertLine(line: CashSheetLine, context?: TransactionContext): Promise<void>;
	linesOf(sheetId: string, context?: TransactionContext): Promise<CashSheetLine[]>;
	/** Lines written while no sheet of the box was open join this one. */
	adoptLines(boxId: string, sheetId: string, context?: TransactionContext): Promise<number>;
	/** Money in and out on each sheet. */
	sheetTotals(sheetIds: readonly string[]): Promise<Record<string, { inPaise: number; outPaise: number }>>;

	/** Refused with `duplicate_petty_expense` for a number used twice. */
	insertPetty(expense: PettyExpense, context?: TransactionContext): Promise<void>;
	petty(id: string): Promise<PettyExpense | null>;
	/** Cash paid to one payee (matched loosely by name) on a day, across every box. */
	pettyPaidOn(date: string, paidTo: string, context?: TransactionContext): Promise<number>;
	/** The number of a petty expense that paid this payee this same amount on the day (the latest), or null. */
	pettySameOn(
		date: string,
		paidTo: string,
		amountPaise: number,
		context?: TransactionContext,
	): Promise<string | null>;
	/** A box's petty expenses not yet put back by a refill. */
	pettySinceRefill(boxId: string, context?: TransactionContext): Promise<PettyExpense[]>;
	markRefilled(ids: readonly string[], refillId: string, context?: TransactionContext): Promise<void>;
	listPetty(query: {
		from: string;
		to: string;
		boxIds: readonly string[] | null;
		search: string;
		page: number;
		pageSize: number;
	}): Promise<{ items: PettyExpense[]; total: number; totalPaise: number }>;

	/** Refused with `duplicate_expense_claim` for a number used twice. */
	insertClaim(claim: ExpenseClaim, context?: TransactionContext): Promise<void>;
	claim(id: string, context?: TransactionContext): Promise<ExpenseClaim | null>;
	/** Refused with `expense_claim_changed` when someone saved it since `expectedVersion`. */
	saveClaim(claim: ExpenseClaim, expectedVersion: number, context?: TransactionContext): Promise<ExpenseClaim>;
	listClaims(query: {
		from: string;
		to: string;
		chip: 'all' | ExpenseClaimStatus;
		search: string;
		locationIds: readonly string[] | null;
		page: number;
		pageSize: number;
	}): Promise<CashPage<ExpenseClaim, 'all' | ExpenseClaimStatus>>;
	/** Approved claims to be paid back with a salary that no payroll run has taken yet, the oldest spend first. */
	claimsForPayroll(): Promise<ExpenseClaim[]>;
}
