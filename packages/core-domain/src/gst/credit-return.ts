import { monthPlus } from '../days/days';
import { claimableIn, claimPeriodOf, type ReturnScheme } from './gst-law';

/** The return a bill's credit is claimed in, and the one it would have been in when that is filed already. */
export interface CreditReturn {
	/** Named by its month, a quarter by its last. */
	creditIn: string;
	filedMonth: string | null;
}

/**
 * The first GSTR-3B still to be filed from the month a bill's credit opens (`creditFromDay`). A filed return is never
 * changed, so the credit of a bill entered after it waits for the next one. Null when that return comes after the last
 * day the credit may be claimed (s.16(4), `billClaimEndsOn`).
 */
export function creditReturnOf(input: {
	creditFrom: string;
	/** Every month the GSTIN's filed GSTR-3Bs cover. */
	filed: ReadonlySet<string>;
	schemeAt: (month: string) => ReturnScheme;
	/** The last day the credit may be claimed; null when no limit is known. */
	endsOn: string | null;
}): CreditReturn | null {
	const { filed, schemeAt, endsOn } = input;
	const periodOf = (month: string) => claimPeriodOf(month, schemeAt(month));
	const own = periodOf(input.creditFrom.slice(0, 7));
	let period = own;
	while (filed.has(period)) period = periodOf(monthPlus(period, 1));
	if (!claimableIn(period, schemeAt(period), endsOn)) return null;
	return { creditIn: period, filedMonth: period === own ? null : own };
}
