import type { TaxRuleEntry } from '@saha-textile/contracts';

import { addMonths, monthEnd, monthPlus } from '../days/days';
import { entryInForce } from '../templates/rule-lookup';
import { dueFromRules, financialYear } from './gst-calendar';

/** The rule sets it reads: how long records are kept, when a GST year starts, when its annual return falls due. */
export const RECORDS_KEPT_SETS = ['RS-GST', 'RS-YEARS', 'RS-DUE'] as const;

/**
 * The first day whose papers are still kept (CGST s.36): the first day of the oldest financial year whose annual
 * return's due day, and the months records are kept after it, have not passed. A year's papers stay whole until then, so
 * the day moves once a year. Every value is dated rule data; null when no year is within it.
 */
export function recordsKeptFrom(today: string, entries: readonly TaxRuleEntry[]): string | null {
	let oldest: string | null = null;
	for (let month = today.slice(0, 7); ; month = monthPlus(month, -1)) {
		const year = financialYear(month, entries);
		// An extension for one State only is not the whole country's day, so none is named.
		const due = year && dueFromRules(entries, 'GSTR-9', year.lastMonth, 'monthly', '');
		const kept = year && entryInForce(entries, 'records_keep_months', monthEnd(year.lastMonth))?.count?.value;
		if (!due || !kept || addMonths(due, kept) < today) return oldest;
		oldest = `${year.firstMonth}-01`;
		month = year.firstMonth;
	}
}
