import type { TaxRuleEntry } from '@saha-textile/contracts';
import { GST_LAW_SET, GST_YEAR_SET, HSN_RATE_SET } from '@saha-textile/core-domain';

import type { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';

/**
 * Owner lock 12 Dec 2026: GST's law values (RS-GST) with the GST financial year (RS-YEARS' `gst_financial_year_start`),
 * read together for core `gst-law.ts` — the company's installed versions, every entry; each reader picks by date.
 */
export async function gstLaw(templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>): Promise<TaxRuleEntry[]> {
	const [law, years] = await Promise.all([
		templates.ruleSetEntries(GST_LAW_SET),
		templates.ruleSetEntries(GST_YEAR_SET),
	]);
	return [...law, ...years];
}

/**
 * Owner lock 12 Dec 2026: RS-HSN-RATES as the company has it installed — the GST rate of every HSN (or SAC) and price
 * band, each entry by its own dates. Invoices, branch transfers, stock losses, purchase bills and bundle checks pass it
 * to core (`hsnRateOn`) with the date the law tests.
 */
export function hsnRates(templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>): Promise<TaxRuleEntry[]> {
	return templates.ruleSetEntries(HSN_RATE_SET);
}
