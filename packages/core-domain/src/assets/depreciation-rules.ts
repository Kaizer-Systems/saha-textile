/**
 * Fixed assets (accounts brief R1–R4). Pure: the presets per category, the book depreciation for a month (straight line
 * or written down value, from the month the asset is put to use, never below its residual value), and tax depreciation
 * for an income-tax year. The law's figures (Schedule II lives and residual, the Income-tax block rates, the shorter-use
 * half rate) are dated rule data, read by the asset's own day (owner lock, 12 Dec 2026: no law value in code). Money is
 * paise.
 */

import { daysBetween, financialYearOfDay } from '../purchasing/fiscal-year';

export interface AssetCategoryPreset {
	key: string;
	/** Schedule II useful life in years. */
	lifeYears: number;
	/** Income Tax Act block rate, % a year on written down value. */
	taxRatePct: number;
}

/** One dated entry of the asset rules: in force from `from` to `to` (null: still), with where the figures come from. */
export interface AssetRuleSet {
	from: string;
	to: string | null;
	source: string;
	categories: readonly AssetCategoryPreset[];
	/** The residual value suggested, % of cost. */
	residualPercent: number;
	/** Tax depreciation: an asset first used in the year for fewer days than this takes the rate times `shortUseRatePart`. */
	shortUseDays: number;
	shortUseRatePart: number;
}

/** The asset rules as dated data; a change in law is a new entry, never a code change. */
export const ASSET_RULE_SETS: readonly AssetRuleSet[] = [
	{
		from: '2014-04-01',
		to: null,
		source:
			'Companies Act 2013 Schedule II (useful lives; residual up to 5% of cost); Income-tax Rules 1962 Appendix I ' +
			'(block rates; computer software as computers); Income-tax Act 1961 s.32(1) second proviso (half the rate ' +
			'when used under 180 days in the year of purchase). To be confirmed by the CA.',
		categories: [
			{ key: 'furniture', lifeYears: 10, taxRatePct: 10 },
			{ key: 'computers', lifeYears: 3, taxRatePct: 40 },
			{ key: 'office_equipment', lifeYears: 5, taxRatePct: 15 },
			{ key: 'electrical', lifeYears: 10, taxRatePct: 10 },
			{ key: 'plant', lifeYears: 15, taxRatePct: 15 },
			// Schedule II: motor cars 8 years; buildings other than factory buildings (a shop, an office) 60 years.
			{ key: 'vehicles', lifeYears: 8, taxRatePct: 15 },
			{ key: 'buildings', lifeYears: 60, taxRatePct: 10 },
			{ key: 'software', lifeYears: 6, taxRatePct: 40 },
		],
		residualPercent: 5,
		shortUseDays: 180,
		shortUseRatePart: 0.5,
	},
];

/** The asset rules in force on a day (the asset's own: put to use, or a year's start); the earliest before them all. */
export function assetRulesOn(day: string, sets: readonly AssetRuleSet[] = ASSET_RULE_SETS): AssetRuleSet {
	const sorted = [...sets].sort((a, b) => a.from.localeCompare(b.from));
	return sorted.find((set) => set.from <= day && (set.to === null || day <= set.to)) ?? (sorted[0] as AssetRuleSet);
}

export interface AssetForDepreciation {
	costPaise: number;
	residualPaise: number;
	putToUseOn: string;
	method: 'slm' | 'wdv';
	lifeMonths: number;
	/** Depreciation already taken in the books (paise). */
	accumulatedPaise: number;
	disposedOn: string | null;
	/**
	 * Written-down value: the book value the books' year of the month started from (`yearOpeningFor`). Left out: the
	 * book value now, as at the year's first month charged.
	 */
	yearOpeningPaise?: number | null;
}

/** The book value a books' year started from, by the year's first day. */
export interface YearOpening {
	from: string;
	paise: number;
}

/** A month's charge on one asset. */
export interface MonthCharge {
	month: string;
	paise: number;
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthAt = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

/** The months from one to another, both included; none when the last is before the first. */
export function monthsFrom(first: string, last: string): string[] {
	const months: string[] = [];
	for (let index = monthIndex(first); index <= monthIndex(last); index += 1) months.push(monthAt(index));
	return months;
}

/** The month `count` months after a month (before it, when below zero). */
export const monthPlus = (month: string, count: number): string => monthAt(monthIndex(month) + count);

/**
 * The written down value rate a year that brings cost to residual over the life (Schedule II). The rate exists only for
 * a residual value above nothing: an asset with none has no such rate, so it is refused
 * (`asset_wdv_needs_residual`), never worked out on a figure nobody chose.
 */
export function wdvRate(costPaise: number, residualPaise: number, lifeYears: number): number {
	if (costPaise <= 0 || lifeYears <= 0) return 0;
	if (residualPaise <= 0) throw new Error('asset_wdv_needs_residual');
	return 1 - (residualPaise / costPaise) ** (1 / lifeYears);
}

/**
 * The book depreciation for `month` (YYYY-MM): nothing before the month put to use, after the month disposed, or once
 * the book value reaches residual. Straight line takes (cost − residual) ÷ months. Written-down value takes a twelfth
 * of the Schedule II yearly rate on the book value the books' year started from (cost, in the year of purchase), so a
 * full year takes the whole yearly rate. The life's last month takes all that is left above residual, so the asset ends
 * its life at its residual value; a month after the life (a life shortened by an edit, or an asset whose life ended
 * before the books start) takes what is left at once, since no life remains to spread it over.
 */
export function monthlyDepreciation(asset: AssetForDepreciation, month: string): number {
	const started = monthIndex(asset.putToUseOn.slice(0, 7));
	const now = monthIndex(month);
	if (now < started) return 0;
	if (asset.disposedOn && now > monthIndex(asset.disposedOn.slice(0, 7))) return 0;
	const left = asset.costPaise - asset.residualPaise - asset.accumulatedPaise;
	if (left <= 0 || asset.lifeMonths <= 0) return 0;
	if (now >= started + asset.lifeMonths - 1) return left;
	const opening = asset.yearOpeningPaise ?? asset.costPaise - asset.accumulatedPaise;
	const amount =
		asset.method === 'slm'
			? (asset.costPaise - asset.residualPaise) / asset.lifeMonths
			: (opening * wdvRate(asset.costPaise, asset.residualPaise, asset.lifeMonths / 12)) / 12;
	return Math.min(Math.round(amount), left);
}

/**
 * The book value a written-down-value month works from: the year's opening as kept on the asset when it is of the
 * month's books' year, else the book value now (the year's first month charged). The books' year starts in the
 * company's own month (Settings › Company), which the caller passes.
 */
export function yearOpeningFor(
	asset: { costPaise: number; accumulatedPaise: number; yearOpening?: YearOpening | null },
	month: string,
	yearStartMonth: number,
): YearOpening {
	const { from } = financialYearOfDay(`${month}-01`, yearStartMonth);
	return asset.yearOpening?.from === from
		? asset.yearOpening
		: { from, paise: asset.costPaise - asset.accumulatedPaise };
}

/** An asset with what the register keeps of its depreciation. */
export type AssetState = Omit<AssetForDepreciation, 'yearOpeningPaise'> & { yearOpening?: YearOpening | null };

/**
 * What an asset's method charges for each month from `fromMonth` to `throughMonth`, both included, starting from what
 * was taken before: each month's charge, everything taken at the end, and the opening value of the last month's year.
 */
export function chargeMonths(
	asset: AssetState,
	fromMonth: string,
	throughMonth: string,
	yearStartMonth: number,
): { charges: MonthCharge[]; accumulatedPaise: number; yearOpening: YearOpening | null } {
	const charges: MonthCharge[] = [];
	let accumulatedPaise = asset.accumulatedPaise;
	let yearOpening = asset.yearOpening ?? null;
	for (const month of monthsFrom(fromMonth, throughMonth)) {
		yearOpening = yearOpeningFor(
			{ costPaise: asset.costPaise, accumulatedPaise, yearOpening },
			month,
			yearStartMonth,
		);
		const paise = monthlyDepreciation({ ...asset, accumulatedPaise, yearOpeningPaise: yearOpening.paise }, month);
		charges.push({ month, paise });
		accumulatedPaise += paise;
	}
	return { charges, accumulatedPaise, yearOpening };
}

/**
 * Tax depreciation for an income-tax year on the block's written down value at its start: the block rate, or the
 * shorter-use part of it (half, under 180 days, in the rules in force at the year's start) when the asset was first
 * used in that year for fewer days, counting the day put to use and the year's last day. The year is the law's own,
 * read by the caller from the law years rule set (`incomeTaxYearOf`); none is assumed here.
 */
export function taxDepreciation(
	openingWdvPaise: number,
	taxRatePct: number,
	putToUseOn: string,
	year: { from: string; to: string },
	sets: readonly AssetRuleSet[] = ASSET_RULE_SETS,
): number {
	const rules = assetRulesOn(year.from, sets);
	const firstYear = putToUseOn >= year.from && putToUseOn <= year.to;
	const daysUsed = daysBetween(putToUseOn, year.to) + 1;
	const rate = firstYear && daysUsed < rules.shortUseDays ? taxRatePct * rules.shortUseRatePart : taxRatePct;
	return Math.round((openingWdvPaise * rate) / 100);
}
