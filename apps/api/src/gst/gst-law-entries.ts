import type { TaxRuleEntry } from '@saha-textile/contracts';
import { GST_LAW_SET, GST_YEAR_SET } from '@saha-textile/core-domain';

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
