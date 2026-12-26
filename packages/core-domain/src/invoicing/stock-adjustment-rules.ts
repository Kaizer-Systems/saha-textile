import type { AdjustmentOutcome, InventoryReasonCode, TaxRuleEntry } from '@saha-textile/contracts';

import { istDay } from '../purchasing/fiscal-year';
import { toPaise } from '../purchasing/money';
import { hsnRateOn } from '../templates/law-values';

/**
 * Numbered stock adjustments (accounts brief D5, E1 and E3; decision D9). A removal written off takes its value out of
 * stock into stock loss and, for pieces lost, damaged, used as samples or found missing on a recount, takes back their
 * input tax by a journal voucher (s.17(5)(h)); one kept and held as damaged is still ours and posts nothing. Which
 * reasons reverse the tax is to be confirmed by the CA (B7.6, B8.3).
 */

/** Rupees to whole paise, half away from zero (owner's money rule, 19 Dec 2026): a cost × pieces can land on a half paisa. */
const paise = (inr: number): number => toPaise(inr);

/** A posting line by role, as the credit-note rules write them. */
type PostingRow = { role: string; debitPaise?: number; creditPaise?: number };

/** Removal reasons whose written-off pieces take back their input tax. A supplier's shortage goes back to them instead. */
export const ITC_REVERSAL_REASONS: readonly InventoryReasonCode[] = [
	'damage',
	'lost_missing',
	'internal_use_sample',
	'manual_recount_correction',
	'other',
];

/** Whether an adjustment reverses input tax: a removal written off, for one of those reasons. */
export function reversesInputTax(
	action: 'remove' | 'add',
	outcome: AdjustmentOutcome | null | undefined,
	reasonCode: InventoryReasonCode | null,
): boolean {
	return (
		action === 'remove' && outcome !== 'keptDamaged' && !!reasonCode && ITC_REVERSAL_REASONS.includes(reasonCode)
	);
}

/** Pieces drawn from a cost layer, as a loss takes back their input tax (audit R-04). */
export interface LostPart {
	quantity: number;
	unitCostINR: number;
	receivedAt?: string | null;
	inputTaxRatePct?: number | null;
}

/**
 * Audit R-04: the GST rate pieces came in at — the rate on their bill, kept on the cost layer; for a layer that didn't
 * keep it (opening stock, older layers), the rate RS-HSN-RATES (`rates`) gives the HSN at their cost on the day they
 * came in, or on `day` (the document taking the tax back) for a layer that never kept that day. Null when the HSN has
 * none.
 */
export function rateCameInAt(
	hsn: string | null,
	part: LostPart,
	rates: readonly TaxRuleEntry[],
	day: string,
): number | null {
	if (part.inputTaxRatePct !== undefined && part.inputTaxRatePct !== null) return part.inputTaxRatePct;
	return hsnRateOn(rates, hsn, part.unitCostINR, part.receivedAt ? istDay(part.receivedAt) : day);
}

/**
 * Audit R-04 (s.17(5)(h)): the input tax to take back on pieces lost, each layer's pieces at the rate they came in at,
 * in rupees; a part whose rate can't be found counts nothing (the caller names it where that matters). `rates` and
 * `day` as for `rateCameInAt`.
 */
export function lostInputTaxINR(
	hsn: string | null,
	parts: readonly LostPart[],
	rates: readonly TaxRuleEntry[],
	day: string,
): number {
	const taxPaise = parts.reduce((sum, part) => {
		const rate = rateCameInAt(hsn, part, rates, day) ?? 0;
		return sum + Math.round((paise(part.quantity * part.unitCostINR) * rate) / 100);
	}, 0);
	return taxPaise / 100;
}

/**
 * Pieces already sold turn out to have cost another amount than they went out at (a stock count had put them in at the
 * latest known cost, and their bill came later): the difference goes to the cost of goods sold, off stock. Below
 * nought, when they cost less, the other way round. Nothing for no difference.
 */
export function soldCostPosting(moreINR: number): PostingRow[] {
	const total = paise(Math.abs(moreINR));
	if (!total) return [];
	return moreINR > 0
		? [
				{ role: 'cost_of_goods_sold', debitPaise: total },
				{ role: 'stock_in_hand', creditPaise: total },
			]
		: [
				{ role: 'stock_in_hand', debitPaise: total },
				{ role: 'cost_of_goods_sold', creditPaise: total },
			];
}

/** The input tax on pieces at their cost (E1's "₹31.00" on ₹620 at 5%), in rupees. */
export function adjustmentInputTaxINR(valueAtCostINR: number, ratePercent: number): number {
	return Math.round((paise(valueAtCostINR) * ratePercent) / 100) / 100;
}

/**
 * The stock value an adjustment moves (posting rules): a removal written off is stock loss against stock in hand; an
 * addition puts the value back into stock against stock loss. Nothing for no value.
 */
export function stockAdjustmentPosting(action: 'remove' | 'add', valueAtCostINR: number): PostingRow[] {
	const total = paise(valueAtCostINR);
	if (total <= 0) return [];
	return action === 'remove'
		? [
				{ role: 'stock_loss', debitPaise: total },
				{ role: 'stock_in_hand', creditPaise: total },
			]
		: [
				{ role: 'stock_in_hand', debitPaise: total },
				{ role: 'stock_loss', creditPaise: total },
			];
}
