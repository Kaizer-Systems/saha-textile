import type { WalletEntry, WalletMove } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * The customer wallet's store (owner, 29 Nov 2026). The balance moves only by applying an entry, and in the same step as
 * the entry is written, so the two can never disagree.
 */
/** One page of a wallet's entries, optionally inside a period: from `since` (included) to `before` (left out). */
export interface WalletPageQuery {
	page: number;
	pageSize: number;
	since?: string;
	before?: string;
}

export interface WalletRepository {
	/**
	 * Writes the entry and moves the balance by its amount, returning the entry with the balance after it. Refused with
	 * `wallet_balance_short` when a spend is more than the balance not held, and with `duplicate_wallet_entry` when an entry with
	 * the same key exists (a retry). Run it inside the transaction of the document that causes it.
	 */
	apply(move: WalletMove, context?: TransactionContext): Promise<WalletEntry>;
	/** The balance in rupees; 0 for a customer with no wallet yet. */
	balance(customerId: string, context?: TransactionContext): Promise<number>;
	/**
	 * Takes the wallet's turn: writes its row though no money moves, so that a step which adds or spends money at the same
	 * moment runs again and sees what this one saved. A customer with no wallet yet gets an empty row, which no list shows.
	 */
	takeTurn(customerId: string, context: TransactionContext): Promise<void>;
	/** Every entry of a wallet in the order its balance moved, the oldest first. */
	entriesInTurn(customerId: string, context?: TransactionContext): Promise<WalletEntry[]>;
	/**
	 * Holds rupees of the balance (positive) or lets them go (negative) while a payment dispute is open (30 Nov 2026):
	 * held money can't be spent. Refused with `wallet_hold_short` when the hold would be more than the balance not held,
	 * or less than nothing. Returns what is held after.
	 */
	hold(customerId: string, amountINR: number, context?: TransactionContext): Promise<number>;
	/** What is held, in rupees. */
	held(customerId: string, context?: TransactionContext): Promise<number>;
	findByKey(key: string, context?: TransactionContext): Promise<WalletEntry | null>;
	/** Newest first; with `since` / `before` (instants), only the entries in that period (wallet brief W21). */
	list(customerId: string, query: WalletPageQuery): Promise<{ items: WalletEntry[]; total: number }>;
	/** The balance after the last entry before `at` (an instant): a statement's opening balance; 0 when there is none. */
	balanceBefore(customerId: string, at: string): Promise<number>;
	listForOrder(orderId: string, context?: TransactionContext): Promise<WalletEntry[]>;
	/** Every wallet holding a balance, in rupees ("Customer money we hold", picture 20). */
	positiveBalances?(): Promise<Array<{ customerId: string; balanceINR: number }>>;
}
