import type { AssetFirstMonthChoice, FixedAsset, JournalVoucher } from '@saha-textile/contracts';
import {
	chargesSoFar,
	depreciationKey,
	firstMonthBasisOn,
	monthPlus,
	type AssetState,
	type GeneralLedgerRepository,
	type MonthCharge,
} from '@saha-textile/core-domain';

/** How the register reads an asset and a month's depreciation run, for posting them and for taking them back. */

export const paise = (inr: number): number => Math.round(inr * 100);

/** An asset as the depreciation rules read it, its first month by the company's policy for the day it was put to use. */
export const stateOf = (
	asset: FixedAsset,
	firstMonth: readonly AssetFirstMonthChoice[] | undefined,
): AssetState & { yearOpening: FixedAsset['yearOpening'] | null } => ({
	costPaise: paise(asset.costINR),
	residualPaise: paise(asset.residualINR),
	putToUseOn: asset.putToUseOn,
	method: asset.method,
	lifeMonths: asset.lifeMonths,
	accumulatedPaise: asset.accumulatedPaise,
	disposedOn: asset.disposedOn,
	yearOpening: asset.yearOpening ?? null,
	firstMonthBasis: firstMonthBasisOn(firstMonth, asset.putToUseOn),
});

/** The first month these books depreciate an asset: its first month of use, never before the books start (V-14). */
export const firstMonthInBooks = (putToUseOn: string, booksStartOn: string | null): string => {
	const used = putToUseOn.slice(0, 7);
	const start = booksStartOn?.slice(0, 7) ?? used;
	return start > used ? start : used;
};

/** The next month to depreciate an asset for: after the last one charged, never before the books start. */
export const nextMonth = (
	asset: Pick<FixedAsset, 'putToUseOn' | 'depreciatedThrough'>,
	booksStartOn: string | null,
): string => {
	const first = firstMonthInBooks(asset.putToUseOn, booksStartOn);
	const after = asset.depreciatedThrough ? monthPlus(asset.depreciatedThrough, 1) : first;
	return after > first ? after : first;
};

/** Whether these books (from the day they start) have charged an asset anything. */
export const chargedInBooks = (asset: FixedAsset, booksStartOn: string | null): boolean =>
	asset.accumulatedPaise > paise(asset.depreciationBeforeBooksINR ?? 0) &&
	(asset.depreciatedThrough ?? '') >= (booksStartOn?.slice(0, 7) ?? '');

/**
 * Put to use before the books start, with nothing said of what the earlier books charged and nothing charged by these:
 * its whole value would be depreciated again, so it waits for the answer (0 when they charged nothing).
 */
export const lacksEarlier = (
	asset: Pick<FixedAsset, 'putToUseOn' | 'depreciationBeforeBooksINR' | 'depreciatedThrough'>,
	booksStartOn: string | null,
): boolean =>
	booksStartOn !== null &&
	asset.putToUseOn < booksStartOn &&
	asset.depreciationBeforeBooksINR === undefined &&
	(asset.depreciatedThrough ?? '') < booksStartOn.slice(0, 7);

/**
 * A month's depreciation runs: the one standing in the books, the last one posted (standing or turned round) with its
 * key, and the key the month's next posting takes. A run taken back keeps its key, so the month is posted again under
 * the next one.
 */
export async function monthRun(
	books: Pick<GeneralLedgerRepository, 'findVoucherByKey'>,
	month: string,
): Promise<{
	standing: JournalVoucher | null;
	last: { voucher: JournalVoucher; key: string } | null;
	nextKey: string;
}> {
	let last: { voucher: JournalVoucher; key: string } | null = null;
	for (let run = 1; ; run += 1) {
		const key = depreciationKey(month, run);
		const voucher = await books.findVoucherByKey(key);
		if (!voucher) return { standing: null, last, nextKey: key };
		last = { voucher, key };
		if (!voucher.reversedById) return { standing: voucher, last, nextKey: depreciationKey(month, run + 1) };
	}
}

/** An asset's depreciation as the months' runs left it: a disposal then charges the asset up to its own day. */
const runsOf = (asset: FixedAsset) => asset.disposal?.before ?? asset;

const runMonth = (charge: MonthCharge): string => charge.chargedIn ?? charge.month;

/** The last month whose run charged an asset; null when none did. */
export function lastRunOf(asset: FixedAsset): string | null {
	const { charges, accumulatedPaise, depreciatedThrough } = runsOf(asset);
	const last = charges.at(-1);
	if (last) return runMonth(last);
	return accumulatedPaise > paise(asset.depreciationBeforeBooksINR ?? 0) ? depreciatedThrough : null;
}

/**
 * Whether the register counts a month's run on an asset, whatever became of the run's voucher: by the figures it keeps,
 * or for a month charged before it kept each one, by the months from the asset's first use to the last without a figure.
 */
export function carriesRun(asset: FixedAsset, month: string): boolean {
	const { charges, accumulatedPaise, depreciatedThrough } = runsOf(asset);
	if (charges.some((charge) => runMonth(charge) === month)) return true;
	const kept = charges.reduce((sum, charge) => sum + charge.paise, 0);
	const unkept = accumulatedPaise - paise(asset.depreciationBeforeBooksINR ?? 0) - kept;
	const last = charges[0] ? monthPlus(charges[0].month, -1) : (depreciatedThrough ?? '');
	return unkept > 0 && month >= asset.putToUseOn.slice(0, 7) && month <= last;
}

/**
 * What the runs charged an asset month by month, with the months charged before the register kept each figure worked
 * out again by its method; null when that doesn't come to what was taken.
 */
export function runChargesOf(
	asset: FixedAsset,
	month: string,
	company: { booksStartOn: string | null; yearStart: number; firstMonth?: readonly AssetFirstMonthChoice[] },
): MonthCharge[] | null {
	const runs = runsOf(asset);
	if (runs.charges.some((charge) => runMonth(charge) === month)) return [...runs.charges];
	const state = { ...stateOf(asset, company.firstMonth), ...runs };
	const earlier = paise(asset.depreciationBeforeBooksINR ?? 0);
	// Charged from the books' start, or from its first month of use when that day was set only afterwards.
	return (
		chargesSoFar(state, earlier, firstMonthInBooks(asset.putToUseOn, company.booksStartOn), company.yearStart) ??
		chargesSoFar(state, earlier, asset.putToUseOn.slice(0, 7), company.yearStart)
	);
}
