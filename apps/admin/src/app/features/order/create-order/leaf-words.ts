import { dateText, monthNameText } from '@core/date-rules/date-text';

import type { Say } from '@core/date-rules/date-words';
import type { CounterPaperPlan } from '@saha-textile/contracts';

/** A leaf of a paper book as its sale is paid: its number, its day, and where it goes. */
export interface LeafSold {
	day: string;
	plan: CounterPaperPlan;
}

/**
 * "1 Dec 2026, because November's GST return is filed. The entry still says sold on 28 Nov 2026." Null when the books
 * take the leaf on its own day, or on no day at all.
 */
export function leafBooksText({ day, plan: { booksOn, why } }: LeafSold, say: Say): string | null {
	if (!booksOn || !why) return null;
	return say('cp_fx_books', {
		on: dateText(booksOn),
		because: say(`cp_because_${why}`, { month: monthNameText(day) }),
		day: dateText(day),
	});
}

/**
 * "December's GSTR-1, as a missed invoice of 28 Nov 2026. November's was filed on 11 Dec 2026." Null while its own
 * month's return takes the leaf.
 */
export function leafReturnText({ day, plan: { laterReturn } }: LeafSold, say: Say): string | null {
	if (!laterReturn) return null;
	const { month, filedOn } = laterReturn;
	if (!month) return say('cp_fx_return_over');
	return say(filedOn ? 'cp_fx_return' : 'cp_fx_return_approved', {
		month: monthNameText(month),
		day: dateText(day),
		own: monthNameText(day),
		filed: filedOn ? dateText(filedOn) : '',
	});
}
