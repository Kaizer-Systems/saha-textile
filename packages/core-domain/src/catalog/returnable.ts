/**
 * Whether a buyer may return a product: its own answer when it has one, else its main category's, else yes (a
 * product with no category yet). The product stores nothing for "follow the category" (null), so a change to the
 * category's answer shows at once on every product that follows it.
 */
export function productReturnable(own: boolean | null, mainCategory: { returnable: boolean } | null): boolean {
	return own ?? mainCategory?.returnable ?? true;
}
