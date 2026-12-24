import type { ShippingRuleRepository } from '@saha-textile/core-domain';

import { DEFAULT_SHIPPING_SETTINGS } from './shipping-admin.service';

/**
 * The company's own country (Settings › Shipping), the shop's default until those settings are saved. Whether an address
 * is abroad is judged against it, by core `countryAbroad` and `placeOfSupplyCode`; no country is written in code.
 */
export async function homeCountryOf(
	rules: Pick<ShippingRuleRepository, 'getSettings'> | null | undefined,
): Promise<string> {
	return ((await rules?.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS).homeCountry;
}
