import type { TaxRuleEntry, TaxRuleSetContent } from '@saha-textile/contracts';

import { entryTestedOn } from './rule-lookup';

/**
 * RS-ITC-BLOCKED: the expense heads whose input tax the GST law usually allows no credit on (CGST Act s.17(5)), by the
 * head's key in the shared chart (`code`), dated and sourced. A mark, not a verdict: the clause has its exceptions, so a
 * bill on a marked head may still be claimed by someone who says why. A head a person added carries no mark until the
 * set names its key. Every entry waits for the CA like the rest.
 */
export const BLOCKED_CREDIT_SET = 'RS-ITC-BLOCKED';
const KEY = 'itc_usually_blocked';

/** The day GST began: the clause has stood since. */
const GST_START = '2017-07-01';
const FOOD = 'CGST Act 2017 s.17(5)(b)(i); to be confirmed by the CA.';

const head = (code: string, name: string, source: string): TaxRuleEntry => ({
	key: KEY,
	code,
	name,
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	from: GST_START,
	to: null,
	source,
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due: null,
	testedOn: 'invoice_date',
});

/** RS-ITC-BLOCKED v1: food and drink, for staff and for customers. */
export const BLOCKED_CREDIT: TaxRuleSetContent = {
	kind: 'taxRules',
	list: 'lawValues',
	entries: [
		head('refreshments', 'Food and drink for staff', FOOD),
		head('customer_hospitality', 'Food and drink for customers', FOOD),
	],
};

/** Why a petty bill's tax may not be claimed as asked, as a coded refusal; null when it may, or stays in the expense. */
export function pettyClaimProblem(
	bill: { showsOurGstin: boolean; credit: 'claim' | 'blocked'; creditReason: string },
	blocked: { name: string } | null,
): 'petty_claim_needs_our_gstin_on_bill' | 'petty_claim_needs_reason' | null {
	if (bill.credit === 'blocked') return null;
	if (!bill.showsOurGstin) return 'petty_claim_needs_our_gstin_on_bill';
	return blocked && !bill.creditReason.trim() ? 'petty_claim_needs_reason' : null;
}

/** Why a head's credit is usually blocked on a bill's date: what the clause covers, and the clause; null when it isn't. */
export function usuallyBlocked(
	entries: readonly TaxRuleEntry[],
	headKey: string | null,
	billDate: string,
): { name: string; clause: string } | null {
	if (!headKey) return null;
	const entry = entryTestedOn(entries, KEY, { date: 'invoice_date', day: billDate }, undefined, headKey);
	return entry ? { name: entry.name, clause: (entry.source.split(';')[0] as string).trim() } : null;
}
