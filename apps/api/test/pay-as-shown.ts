import type { CheckoutHandoff, CheckoutPlace } from '@saha-textile/contracts';

import type { ShopCheckoutService } from '../src/shop-checkout/shop-checkout.service';

/** Pay as the shop's page sends it: priced first, and what that quote showed goes with the press. */
export async function payAsShown(
	checkout: ShopCheckoutService,
	input: Omit<CheckoutPlace, 'seen'>,
	principal: Parameters<ShopCheckoutService['place']>[1],
	locale: string,
	now?: Date,
): Promise<CheckoutHandoff> {
	const shown = await checkout.quote(input, principal, now);
	const expected = input.expected ?? { total: shown.totals.total, walletTakes: shown.wallet?.takes ?? 0 };
	return checkout.place({ ...input, seen: shown.seen, expected }, principal, locale, now);
}
