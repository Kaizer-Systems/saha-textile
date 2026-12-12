import { GST_LAW, LAW_YEARS, LIMITS_V3 } from '@saha-textile/core-domain';

/**
 * Owner lock (12 Dec 2026) for the e-documents tests: the rule data e-invoicing is read from (RS-LIMITS' dated
 * e-invoice limits, RS-GST's reporting days, RS-YEARS' GST year) as shipped, and a company's confirmed PAN turnover.
 */
export const EINVOICE_LAW = {
	ruleSetEntries: async (code: string) =>
		code === 'RS-LIMITS'
			? LIMITS_V3.entries
			: code === 'RS-GST'
				? GST_LAW.entries
				: code === 'RS-YEARS'
					? LAW_YEARS.entries
					: [],
};

/** A company whose 2025-26 PAN turnover is this many rupees (₹8 crore by default: above the ₹5 crore e-invoice limit). */
export const companyWithTurnover = (turnoverINR = 80_000_000) => ({
	getProfile: async () => ({
		yearTurnovers: [{ financialYear: '2025-26', businessINR: turnoverINR, professionINR: 0 }],
	}),
});
