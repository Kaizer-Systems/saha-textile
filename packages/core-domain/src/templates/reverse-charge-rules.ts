import type { GstTaxpayerKind, TaxRuleEntry } from '@saha-textile/contracts';

/**
 * RS-RCM read for one buyer (audit A-03): whether an entry of the reverse-charge list makes a registered buyer of a kind
 * pay the GST. A composition buyer is left out of the entries whose notification leaves it out; an entry that says
 * nothing of its buyers (one written before the list did) is for every registered buyer. A buyer with no GST
 * registration pays none under reverse charge.
 */
export function reverseChargeFallsOn(
	entry: Pick<TaxRuleEntry, 'reverseCharge'>,
	buyer: GstTaxpayerKind | null,
): boolean {
	return buyer !== null && !entry.reverseCharge?.exceptBuyers.includes(buyer);
}
