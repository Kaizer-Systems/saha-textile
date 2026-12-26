import type { AssetDisposalFigures, AssetExtraGst } from '@saha-textile/contracts';

import { monthPlus } from '../days/days';
import { wholeRupeePaise } from '../orders/whole-rupees';
import { roundPaise, toPaise } from '../purchasing/money';
import { ASSET_SALE_RESULT } from './asset-ledgers';
import {
	chargedFromDay,
	chargeMonths,
	daysInMonth,
	monthsFrom,
	wdvRate,
	type AssetState,
	type MonthCharge,
} from './depreciation-rules';

/**
 * A fixed asset sold, scrapped or given away. Pure: its depreciation up to the day it goes (Schedule II: pro rata up to
 * the date it is sold, discarded, demolished or destroyed), what it stands at on that day, the GST on its price, and
 * the one voucher that takes it out of the books and shows the profit or the loss. Money is paise.
 */

/** An asset as a disposal reads it: what the register keeps of its depreciation. */
export type AssetToDispose = AssetState & {
	/** The last month depreciated, null for none. */
	depreciatedThrough: string | null;
	/** Each month's charge, from the first month the register kept it. */
	charges: readonly MonthCharge[];
	/** What the earlier books had charged when these books began. */
	earlierPaise: number;
	/** The first month these books depreciate it. */
	firstMonth: string;
};

export interface DisposalDepreciation {
	/** What the disposal charges, or takes back when below zero. */
	adjustPaise: number;
	/** Everything taken on the asset up to the day it goes. */
	accumulatedPaise: number;
	/** The asset's charges once disposed: none after the month it goes. */
	charges: MonthCharge[];
}

/**
 * The part of a month's charge up to a day of it, that day included. `fromDay`: the day of the month the charge starts
 * from (`chargedFromDay`), above 1 for a first month charged by days.
 */
export function chargeToDay(monthPaise: number, day: string, fromDay = 1): number {
	const days = daysInMonth(day.slice(0, 7)) - fromDay + 1;
	return Math.round((monthPaise * (Number(day.slice(8, 10)) - fromDay + 1)) / days);
}

/**
 * The months before the day's own that these books have not depreciated the asset for, though something is left to take.
 * Each must have its month's run posted before the asset can go: the disposal then charges the asset for the ones it
 * was left out of (an asset that joined the register after those months were posted).
 */
export function monthsBehind(asset: AssetToDispose, day: string): string[] {
	if (asset.costPaise - asset.residualPaise - asset.accumulatedPaise <= 0) return [];
	const after = asset.depreciatedThrough ? monthPlus(asset.depreciatedThrough, 1) : asset.firstMonth;
	// Never before the first month these books depreciate it.
	return monthsFrom(after > asset.firstMonth ? after : asset.firstMonth, monthPlus(day.slice(0, 7), -1));
}

/** A month's charge by the asset's method on its book value now, for a month charged before each figure was kept. */
function usualCharge(asset: AssetToDispose): number {
	const amount =
		asset.method === 'slm'
			? (asset.costPaise - asset.residualPaise) / asset.lifeMonths
			: ((asset.costPaise - asset.accumulatedPaise) *
					wdvRate(asset.costPaise, asset.residualPaise, asset.lifeMonths / 12)) /
				12;
	return Math.round(amount);
}

/**
 * The depreciation up to the day an asset goes: the day's month is charged for its days up to that day, after any month
 * the asset was left out of. When the day's month, or months after it, were already charged in full (a sale entered
 * late), what they took after the day is taken back, by the figures the register kept for each month.
 *
 * A month charged before the register kept each month's figure is taken at the method's charge on the book value now.
 * That can only move an amount between depreciation and the profit or loss on the sale: together they are always cost
 * less price.
 */
export function depreciationToDay(asset: AssetToDispose, day: string, yearStartMonth: number): DisposalDepreciation {
	const month = day.slice(0, 7);
	const fromDay = chargedFromDay(asset, month);
	const kept = asset.charges.filter((charge) => charge.month < month);
	if (!asset.depreciatedThrough || asset.depreciatedThrough < month) {
		const missed = monthsBehind(asset, day);
		const due = chargeMonths({ ...asset, disposedOn: null }, missed[0] ?? month, month, yearStartMonth);
		// The last of the months is the day's own.
		const own = (due.charges.at(-1) as MonthCharge).paise;
		const paise = chargeToDay(own, day, fromDay);
		const accumulatedPaise = due.accumulatedPaise - own + paise;
		return {
			adjustPaise: accumulatedPaise - asset.accumulatedPaise,
			accumulatedPaise,
			charges: [...kept, ...due.charges.slice(0, -1), { month, paise }],
		};
	}
	const chargeOf = (m: string): number =>
		asset.charges.find((charge) => charge.month === m)?.paise ?? usualCharge(asset);
	const own = chargeOf(month);
	const upToDay = chargeToDay(own, day, fromDay);
	const after = monthsFrom(monthPlus(month, 1), asset.depreciatedThrough).reduce((sum, m) => sum + chargeOf(m), 0);
	// Never more than these books charged on it.
	const back = Math.min(own - upToDay + after, Math.max(0, asset.accumulatedPaise - asset.earlierPaise));
	return {
		adjustPaise: back ? -back : 0,
		accumulatedPaise: asset.accumulatedPaise - back,
		charges: [...kept, { month, paise: upToDay }],
	};
}

/** The GST on a price, the tax not included: CGST and SGST at half the rate each, or IGST to another State. */
export function taxOnPrice(pricePaise: number, ratePercent: number, interState: boolean) {
	const half = interState ? 0 : roundPaise((pricePaise * ratePercent) / 200);
	return {
		cgstPaise: half,
		sgstPaise: half,
		igstPaise: interState ? roundPaise((pricePaise * ratePercent) / 100) : 0,
	};
}

/**
 * What a disposal comes to. The buyer pays the price with its GST in whole rupees when a tax invoice is made (our own
 * papers ask whole rupees, the paise in Round off); a sale without one is the money as it was. GST payable beyond the
 * tax on the price can't be charged to the buyer, so it is part of the loss.
 */
export function disposalFigures(input: {
	costPaise: number;
	depreciation: Pick<DisposalDepreciation, 'adjustPaise' | 'accumulatedPaise'>;
	proceedsINR: number;
	sale: { gstRatePct: number; interState: boolean } | null;
	extraGst: AssetExtraGst | null;
}): AssetDisposalFigures {
	const pricePaise = toPaise(input.proceedsINR);
	const tax = input.sale
		? taxOnPrice(pricePaise, input.sale.gstRatePct, input.sale.interState)
		: { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
	const exact = pricePaise + tax.cgstPaise + tax.sgstPaise + tax.igstPaise;
	const receivedPaise = input.sale ? wholeRupeePaise(exact) : exact;
	const extra = input.extraGst;
	const extraGstPaise = extra ? toPaise(extra.cgstINR) + toPaise(extra.sgstINR) + toPaise(extra.igstINR) : 0;
	const bookValuePaise = input.costPaise - input.depreciation.accumulatedPaise;
	return {
		depreciationPaise: input.depreciation.adjustPaise,
		accumulatedPaise: input.depreciation.accumulatedPaise,
		bookValuePaise,
		pricePaise,
		...tax,
		roundOffPaise: receivedPaise - exact,
		receivedPaise,
		extraGstPaise,
		resultPaise: pricePaise - bookValuePaise - extraGstPaise,
	};
}

/** A line of an asset's voucher: a role the books map to a ledger, or a ledger by its id. */
export interface AssetPostingLine {
	ledger: { role: string } | { id: string };
	debitPaise: number;
	creditPaise: number;
	narration: string;
}

/** A line by its signed amount (debit above zero); none for nothing. */
const line = (ledger: AssetPostingLine['ledger'], paise: number, narration: string): AssetPostingLine[] =>
	paise === 0
		? []
		: [{ ledger, debitPaise: paise > 0 ? paise : 0, creditPaise: paise < 0 ? 0 - paise : 0, narration }];

/**
 * The disposal's voucher: the depreciation up to the day, then the asset's accumulated depreciation and its cost taken
 * out, the money in, the GST on the sale and any more payable, the round off, and the profit or loss.
 */
export function disposalLines(
	costPaise: number,
	figures: AssetDisposalFigures,
	extraGst: AssetExtraGst | null,
	ledgers: { assetLedgerId: string; accumulatedLedgerId: string; receivedInLedgerId: string | null },
): AssetPostingLine[] {
	const accumulated = { id: ledgers.accumulatedLedgerId };
	const extra = (inr: number | undefined) => toPaise(inr ?? 0);
	return [
		...line({ role: 'depreciation' }, figures.depreciationPaise, 'Depreciation up to the day it went'),
		...line(accumulated, 0 - figures.depreciationPaise, 'Depreciation up to the day it went'),
		...line(accumulated, figures.accumulatedPaise, 'Its depreciation taken out'),
		...line({ id: ledgers.assetLedgerId }, 0 - costPaise, 'Its cost taken out'),
		...(ledgers.receivedInLedgerId
			? line({ id: ledgers.receivedInLedgerId }, figures.receivedPaise, 'Received for it')
			: []),
		...line({ role: 'output_cgst' }, 0 - figures.cgstPaise, 'CGST on the sale'),
		...line({ role: 'output_sgst' }, 0 - figures.sgstPaise, 'SGST on the sale'),
		...line({ role: 'output_igst' }, 0 - figures.igstPaise, 'IGST on the sale'),
		...line({ role: 'output_cgst' }, 0 - extra(extraGst?.cgstINR), 'More CGST payable on the sale'),
		...line({ role: 'output_sgst' }, 0 - extra(extraGst?.sgstINR), 'More SGST payable on the sale'),
		...line({ role: 'output_igst' }, 0 - extra(extraGst?.igstINR), 'More IGST payable on the sale'),
		...line({ role: 'rounding_off' }, 0 - figures.roundOffPaise, 'Round off'),
		...line(
			{ role: ASSET_SALE_RESULT.role },
			0 - figures.resultPaise,
			figures.resultPaise < 0 ? 'Loss on the asset' : 'Profit on the asset',
		),
	];
}

/**
 * A sold asset taken back with a credit note: every line of its disposal turned round, on the day of the note, with the
 * money going back out of the ledger it came into. What was payable beyond the invoice's tax stays paid (a credit note
 * takes back only the tax its invoice charged), so it stays a loss.
 */
export function saleNoteLines(
	costPaise: number,
	figures: AssetDisposalFigures,
	ledgers: Parameters<typeof disposalLines>[3],
): AssetPostingLine[] {
	const sold = { ...figures, extraGstPaise: 0, resultPaise: figures.resultPaise + figures.extraGstPaise };
	return disposalLines(costPaise, sold, null, ledgers).map((line) => ({
		...line,
		debitPaise: line.creditPaise,
		creditPaise: line.debitPaise,
	}));
}

/**
 * The correction of an asset entered by mistake: its cost moves from the asset's ledger to the one it belonged to, and
 * the depreciation these books charged on it is taken back.
 */
export function correctionLines(input: {
	costPaise: number;
	chargedPaise: number;
	assetLedgerId: string;
	accumulatedLedgerId: string;
	toLedgerId: string;
}): AssetPostingLine[] {
	return [
		...line({ id: input.toLedgerId }, input.costPaise, 'Moved here: it was entered as an asset by mistake'),
		...line({ id: input.assetLedgerId }, 0 - input.costPaise, 'Entered as an asset by mistake'),
		...line({ id: input.accumulatedLedgerId }, input.chargedPaise, 'Its depreciation taken back'),
		...line({ role: 'depreciation' }, 0 - input.chargedPaise, 'Its depreciation taken back'),
	];
}

/** The keys of an asset's own vouchers (`once-per.ts`): one per disposal, one per credit note, one for its correction. */
export const disposalKey = (assetId: string, run: number): string => `fixedAssetDisposal:${assetId}:${run}`;
export const saleNoteKey = (assetId: string, run: number): string => `fixedAssetCreditNote:${assetId}:${run}`;
export const correctionKey = (assetId: string): string => `fixedAssetCorrection:${assetId}`;
