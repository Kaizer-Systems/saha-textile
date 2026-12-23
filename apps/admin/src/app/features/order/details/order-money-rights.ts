import type { Order } from '@saha-textile/contracts';

/** What the person looking may do with money held on an order. */
export interface HeldMoneyRights {
	/** Give it back the way the buyer paid, or by bank transfer. */
	giveBack: boolean;
	/** Add it to the buyer's wallet: they need an account to hold it. */
	wallet: boolean;
	/** Use it on another order of the same buyer: an account, and the right to make orders. */
	another: boolean;
	/** The order's buyer has a customer or business account. */
	account: boolean;
}

/**
 * The one rule for the choices offered for held money, on the invoice pop-up and on the Held card (OA-07, OA-08):
 * giving money back needs See orders and Give money back, exactly what the server's give-back route asks since 23 Dec
 * 2026 (`POST /admin/orders/:id/money-left/refund`; it asked Edit orders before, so a cashier the server allows was
 * not offered it); the wallet
 * and another order also need the buyer to have an account (a guest's money can only be refunded); another order also
 * needs Order › Create. Someone without these still sees the money and "Hold it", never a button the server refuses.
 */
export function heldMoneyRights(permissions: readonly string[], order: Pick<Order, 'buyer'> | null): HeldMoneyRights {
	const giveBack = permissions.includes('order.index') && permissions.includes('refund.action');
	const buyer = order?.buyer;
	const account = !!(buyer?.kind === 'business' ? buyer.businessId : buyer?.customerId);
	return {
		giveBack,
		account,
		wallet: giveBack && account,
		another: giveBack && account && permissions.includes('order.create'),
	};
}
