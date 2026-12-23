import { hsnRateOn } from '@saha-textile/core-domain';

import type { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';

/** SAC 997158: what a payment gateway or a card machine's provider charges is a financial service. A code, not a rate. */
export const PAYMENT_FEE_SAC = '997158';

/**
 * Owner lock (12 Dec 2026, no law values in code): the GST rate on a payment fee with no rate agreed for it, the one
 * RS-HSN-RATES gives the fee's service (SAC 997158) on the payment's day; null when no entry is in force.
 */
export async function paymentFeeGstRate(
	templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null,
	day: string,
): Promise<number | null> {
	if (!templates) return null;
	return hsnRateOn(await templates.ruleSetEntries('RS-HSN-RATES'), PAYMENT_FEE_SAC, 0, day);
}
