import type { TaxRuleEntry } from '@saha-textile/contracts';

import { monthEnd, monthPlus } from '../days/days';
import { addDays } from '../purchasing/fiscal-year';

/** What a due-date rule says about the day, whatever it is for. */
export type DueRuleDay = Pick<NonNullable<TaxRuleEntry['due']>, 'day' | 'monthsAfter' | 'fromPeriodEnd' | 'daysAfter'>;

/**
 * The day a due-date rule falls on for a period, by the period's last month (`YYYY-MM`): so many days from the period's
 * last day (`daysAfter`: "within thirty days from the end of the month"); else, `monthsAfter` months on, the rule's
 * `day`, or the period's own last day (`fromPeriodEnd`: "within one month from the end of the month"), never past that
 * month's end. Every reader of a due-date rule reads it here, so each way of counting means the same everywhere.
 */
export function dueDayOf(due: DueRuleDay, lastMonth: string): string {
	const periodEnd = monthEnd(lastMonth);
	if (due.daysAfter) return addDays(periodEnd, due.daysAfter);
	const end = monthEnd(monthPlus(lastMonth, due.monthsAfter));
	const day = due.fromPeriodEnd ? periodEnd.slice(8) : String(due.day).padStart(2, '0');
	return `${end.slice(0, 8)}${day < end.slice(8) ? day : end.slice(8)}`;
}
