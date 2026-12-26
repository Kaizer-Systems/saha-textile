import type { PayByLaw, PayByLawCover, SupplierMsme, TaxRuleEntry } from '@saha-textile/contracts';

import { daysAfter } from '../templates/law-values';
import { entryTestedOn } from '../templates/rule-lookup';

import { daysBetween } from './fiscal-year';

/** How many days before the last one a bill is flagged: a choice of the screens, not of the law. */
export const PAY_BY_LAW_WARN_DAYS = 7;

/**
 * Whether the law's time limit covers a supplier's bill whose goods or service were taken on `day`, and if not, why
 * (RS-MSME's `small_supplier_size` and `small_supplier_activity_out`). `msme` absent: nobody has asked the supplier.
 */
export function payByLawCover(
	entries: readonly TaxRuleEntry[],
	msme: SupplierMsme | null | undefined,
	day: string,
): PayByLawCover {
	if (msme === undefined) return 'not_asked';
	if (msme === null) return 'not_registered';
	const holds = (key: string, code: string) =>
		!!entryTestedOn(entries, key, { date: 'document_date', day }, undefined, code);
	if (!holds('small_supplier_size', msme.size)) return 'size';
	return holds('small_supplier_activity_out', msme.activity) ? 'activity' : 'covered';
}

/**
 * The last day the law gives to pay a supplier's bill, counted from the day its goods or service were taken: the days
 * agreed in writing, never more than the law's most; with none agreed in writing, the law's own. Null when the limit
 * does not cover the supplier, or the rules hold no days for that day. The supplier's payment terms are not read here:
 * terms nobody signed do not lengthen the law's time.
 */
export function payByLaw(
	entries: readonly TaxRuleEntry[],
	msme: SupplierMsme | null | undefined,
	acceptedOn: string,
	today: string,
): PayByLaw | null {
	if (!msme || payByLawCover(entries, msme, acceptedOn) !== 'covered') return null;
	const rule = (key: string) => entryTestedOn(entries, key, { date: 'document_date', day: acceptedOn });
	const noneAgreed = rule('small_supplier_days_none_agreed');
	const most = rule('small_supplier_days_most');
	if (!noneAgreed?.days || !most?.days) return null;
	const agreed = msme.agreedDays;
	const days = agreed === null ? noneAgreed.days : Math.min(agreed, most.days);
	const on = daysAfter({ days }, acceptedOn) as string;
	const left = daysBetween(today, on);
	return {
		on,
		acceptedOn,
		days,
		basis: agreed === null ? 'none_agreed' : agreed > most.days ? 'most_allowed' : 'agreed',
		state: left < 0 ? 'late' : left <= PAY_BY_LAW_WARN_DAYS ? 'near' : 'open',
		daysLate: Math.max(0, -left),
	};
}
