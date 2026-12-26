import type { ShippingSettings } from '@saha-textile/contracts';
import type { ShippingRuleRepository } from '@saha-textile/core-domain';

import { DEFAULT_SHIPPING_SETTINGS } from './shipping-admin.service';

/** Settings › Shipping, or the shop's defaults until those settings are saved. */
export async function shippingSettingsOf(
	rules: Pick<ShippingRuleRepository, 'getSettings'> | null | undefined,
): Promise<ShippingSettings> {
	return (await rules?.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS;
}

/**
 * The company's own country (Settings › Shipping), the shop's default until those settings are saved. Whether an address
 * is abroad is judged against it, by core `countryAbroad` and `placeOfSupplyCode`; no country is written in code.
 */
export async function homeCountryOf(
	rules: Pick<ShippingRuleRepository, 'getSettings'> | null | undefined,
): Promise<string> {
	return (await shippingSettingsOf(rules)).homeCountry;
}
