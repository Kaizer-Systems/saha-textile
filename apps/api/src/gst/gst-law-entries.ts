import type { TaxRuleEntry } from '@saha-textile/contracts';
import { GST_LAW_SET, GST_RETURNS_SET, GST_YEAR_SET, HSN_RATE_SET } from '@saha-textile/core-domain';

import type { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';

/**
 * Owner lock 12 Dec 2026: GST's law values (RS-GST) with the GST financial year (RS-YEARS' `gst_financial_year_start`),
 * read together for core `gst-law.ts` — the company's installed versions, every entry; each reader picks by date.
 */
export async function gstLaw(templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>): Promise<TaxRuleEntry[]> {
	// One read after the other: callers read the law inside transactions too (a return's credit note, MC-04), and a
	// session takes one operation at a time.
	const law = await templates.ruleSetEntries(GST_LAW_SET);
	const years = await templates.ruleSetEntries(GST_YEAR_SET);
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

/**
 * What the GST returns read of the form and the portal (RS-GST-RETURNS): the row of GSTR-3B table 4(B) each reversal goes
 * to, what the portal allows for a supplier's note, and which day puts reverse-charge tax in a return. Every entry; each
 * reader picks by the return's own period.
 */
export function gstReturnRules(templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>): Promise<TaxRuleEntry[]> {
	return templates.ruleSetEntries(GST_RETURNS_SET);
}
