import type { Cart } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * The id of a bag an account opens: always the same one, so that of two first lines at the same moment, or a first line
 * and a guest's bag that joins, the second finds the bag the first has opened. One opened before keeps the id it has.
 */
export const accountCartId = (userId: string): string => `cart_${userId}`;

export interface CartRepository {
	findById(id: string): Promise<Cart | null>;
	findByUserId(userId: string): Promise<Cart | null>;
	/** Lookup by the stored guest-token HASH — never the raw cookie value. */
	findByGuestToken(guestTokenHash: string): Promise<Cart | null>;
	save(cart: Cart, context?: TransactionContext): Promise<Cart>;
	/**
	 * Moves a guest bag into an account, once. In one transaction (the caller's, else one of its own) the guest bag is
	 * taken by a guarded delete, only while it still has no owner and still carries this token hash, and the account's
	 * bag is written with its lines: `merge(account lines, guest lines)` when the account has a bag, the guest's lines
	 * as they are, in the bag an account opens (`accountCartId`), when it has none. Whoever does not get the guest bag (a second tab, a second sign-in, another server
	 * at the same moment, or a retry after the first finished) writes nothing and is answered the account's bag as it
	 * stands, so the guest's lines are added exactly once. Null when the account has no bag and none was taken.
	 */
	adoptGuestCart(
		input: {
			guestCartId: string;
			guestTokenHash: string;
			userId: string;
			merge: (account: Cart['lines'], guest: Cart['lines']) => Cart['lines'];
		},
		context?: TransactionContext,
	): Promise<Cart | null>;
	deleteById(id: string, context?: TransactionContext): Promise<void>;
}
