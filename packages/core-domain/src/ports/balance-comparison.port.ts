/**
 * What the nightly comparison looks at, in the order it reports them. Each is a figure that is kept because adding up its
 * entries at every read would take too long, and that every step moving an entry writes with it.
 */
export const BALANCE_FIGURES = [
	/** An item's stock with its places, each place with its movements, and the stock with the pieces that have a cost. */
	'stock',
	/** A customer's wallet with its entries. */
	'wallet',
	/** What is left on a gift card with its lots and its entries. */
	'gift_card',
	/** How often a coupon was used, with the orders that used it. */
	'coupon',
	/** What was paid on an order with its payments. */
	'order',
	/** What is paid of a bill with the payments and set-offs on it. */
	'purchase_bill',
	'expense_bill',
	'self_invoice',
	'opening_bill',
	/** An order's refunds with its payments. */
	'refund',
	/** What staff still owe of their advances with the books' Staff advances. */
	'staff_advance',
	/** A launch that is live with neither a list of its products nor a report: nothing says whether it finished. */
	'launch',
	/** A product offering a value that its attribute no longer has. */
	'option_value',
] as const;
export type BalanceFigure = (typeof BALANCE_FIGURES)[number];

/** One figure that is not what its entries add up to: what a person finds it by, and the two sides in words. */
export interface BalanceDifference {
	readonly name: string;
	readonly says: string;
}

export interface BalancePage {
	/** How many were looked at. */
	readonly checked: number;
	readonly differences: readonly BalanceDifference[];
	/** Where the next page begins; null after the last. */
	readonly next: string | null;
}

/** Reads kept figures beside their entries, a page at a time, both sides from one moment. It changes nothing. */
export interface BalanceComparisonPort {
	page(figure: BalanceFigure, after: string | null, limit: number): Promise<BalancePage>;
}
