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

/** Every GST year from the first to 2025-26: what has to be confirmed before "no e-invoices" is known. */
export const EVERY_GST_YEAR = Array.from({ length: 9 }, (_, at) => `${2017 + at}-${18 + at}`);

/** A company whose PAN turnover of these years (2025-26) is this many rupees (₹8 crore: above the ₹5 crore limit). */
export const companyWithTurnover = (turnoverINR = 80_000_000, years = ['2025-26']) => ({
	getProfile: async () => ({
		yearTurnovers: years.map((financialYear) => ({ financialYear, businessINR: turnoverINR, professionINR: 0 })),
	}),
});
