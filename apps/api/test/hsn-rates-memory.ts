import { HSN_RATE_SET, HSN_RATES } from '@saha-textile/core-domain';

/**
 * RS-HSN-RATES as shipped, as the API's templates service gives it (owner lock 12 Dec 2026: every GST rate by HSN and
 * price band is rule data). Other rule sets read through it come back empty.
 */
export const hsnRateTemplates = {
	ruleSetEntries: async (code: string) => (code === HSN_RATE_SET ? HSN_RATES.entries : []),
};
