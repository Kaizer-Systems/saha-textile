import type { PaymentMethodNode } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Brief 26 revision 9: the rows of Settings › Payment methods (methods and their instruments, any depth). */
export interface PaymentMethodRepository {
	list(context?: TransactionContext): Promise<PaymentMethodNode[]>;
	get(id: string, context?: TransactionContext): Promise<PaymentMethodNode | null>;
	insert(rows: readonly PaymentMethodNode[], context?: TransactionContext): Promise<void>;
	/** Saves over the version the screen read; a change made meanwhile throws `payment_method_changed`. */
	save(row: PaymentMethodNode, expectedVersion: number, context?: TransactionContext): Promise<PaymentMethodNode>;
	/**
	 * Writes to this row that something of it is changing, and changes nothing else of it. Every change of a method, or
	 * of a row inside it, holds the method first, so of two at the same moment the second runs again on what the first
	 * saved: one default for each store, and nothing put inside a row that is being removed.
	 */
	hold(id: string, context?: TransactionContext): Promise<void>;
	/** A row with no payments and nothing inside, removed for good. */
	remove(id: string, context?: TransactionContext): Promise<void>;
	/** Marks rows as used by a payment: their kind is fixed from then on. */
	markUsed(ids: readonly string[], context?: TransactionContext): Promise<void>;
	/**
	 * The last day these rows took money that still stands; null when none did. Read from what was recorded with them: a
	 * payment on an order or at a counter, a receipt on a business's account, money paid back after a lost dispute.
	 */
	lastTaken(ids: readonly string[], context?: TransactionContext): Promise<string | null>;
}
