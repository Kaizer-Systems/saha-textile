import type { WalletEntry, WalletListQuery, WalletMove } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * The customer wallet's store (owner, 29 Nov 2026). The balance moves only by applying an entry, and in the same step as
 * the entry is written, so the two can never disagree.
 */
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
	 * Holds rupees of the balance (positive) or lets them go (negative) while a payment dispute is open (30 Nov 2026):
	 * held money can't be spent. Refused with `wallet_hold_short` when the hold would be more than the balance not held,
	 * or less than nothing. Returns what is held after.
	 */
	hold(customerId: string, amountINR: number, context?: TransactionContext): Promise<number>;
	/** What is held, in rupees. */
	held(customerId: string, context?: TransactionContext): Promise<number>;
	findByKey(key: string, context?: TransactionContext): Promise<WalletEntry | null>;
	/** Newest first. */
	list(customerId: string, query: WalletListQuery): Promise<{ items: WalletEntry[]; total: number }>;
	listForOrder(orderId: string): Promise<WalletEntry[]>;
}
