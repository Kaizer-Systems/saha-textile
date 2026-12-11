/**
 * Fixed assets (accounts brief R1–R4). Pure: the presets per category, the book depreciation for a month (straight line
 * or written down value, from the month the asset is put to use, never below its residual value), and tax depreciation
 * for a financial year. The law's figures (Schedule II lives and residual, the Income-tax block rates, the shorter-use
 * half rate) are dated rule data, read by the asset's own day (owner lock, 12 Dec 2026: no law value in code). Money is
 * paise.
 */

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
	 * Written-down value (audit 2 A-23): the book value the financial year of the month started from, as the first month
	 * charged in that year found it (cost less everything taken before). Left out: the book value now, as at that first
	 * month.
	 */
	yearOpeningPaise?: number | null;
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/**
 * The written down value rate a period that brings cost to residual over the life in such periods (Schedule II note
 * 2): a year's rate over its years, a month's over its months.
 */
export function wdvRate(costPaise: number, residualPaise: number, periods: number): number {
	if (costPaise <= 0 || periods <= 0) return 0;
	const floor = Math.max(residualPaise, 1);
	return 1 - (floor / costPaise) ** (1 / periods);
}

/**
 * The book depreciation for `month` (YYYY-MM): nothing before the month put to use, after the month disposed, or once
 * the book value reaches residual. Straight line takes (cost − residual) ÷ months. Written-down value takes a twelfth
 * of the Schedule II yearly rate (the one that brings cost to residual over the life's years) on the book value the
 * financial year started from, from cost in the year of purchase for the months used (audit 2 A-23, the card's
 * recommended reading: the yearly working CAs and the tax-audit schedule show; a twelfth of the yearly rate on each
 * month's falling value took about a quarter too little). The life's last month takes all that is left above residual,
 * so the asset ends its life at its residual value; a month after the life (a life shortened by an edit, or an asset
 * whose life ended before the books start) takes what is left at once, since no life remains to spread it over.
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

/** The financial year (`2026-27`) a month (YYYY-MM) falls in. */
export const yearOfMonth = (month: string): string => {
	const y = Number(month.slice(0, 4)) - (Number(month.slice(5, 7)) < 4 ? 1 : 0);
	return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
};

/**
 * The book value a written-down-value month works from (A-23): the year's opening as kept on the asset when it is of
 * the month's financial year, else the book value now (the year's first month charged).
 */
export function yearOpeningFor(
	asset: { costPaise: number; accumulatedPaise: number; yearOpening?: { year: string; paise: number } | null },
	month: string,
): number {
	const year = yearOfMonth(month);
	return asset.yearOpening?.year === year ? asset.yearOpening.paise : asset.costPaise - asset.accumulatedPaise;
}

/**
 * What the asset's method charges from `fromMonth` to `throughMonth` (YYYY-MM, both included) starting from what was
 * taken before (`accumulatedPaise`): the register's own check that the months these books charged follow the method
 * (A-23's per-asset list for a one-off correction after the CA's word). Nothing when `throughMonth` is before
 * `fromMonth`.
 */
export function depreciationThrough(
	asset: Omit<AssetForDepreciation, 'yearOpeningPaise'>,
	fromMonth: string,
	throughMonth: string,
): number {
	let accumulatedPaise = asset.accumulatedPaise;
	let yearOpening: { year: string; paise: number } | null = null;
	for (let index = monthIndex(fromMonth); index <= monthIndex(throughMonth); index += 1) {
		const month = `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
		const paise = yearOpeningFor({ costPaise: asset.costPaise, accumulatedPaise, yearOpening }, month);
		yearOpening = { year: yearOfMonth(month), paise };
		accumulatedPaise += monthlyDepreciation({ ...asset, accumulatedPaise, yearOpeningPaise: paise }, month);
	}
	return accumulatedPaise - asset.accumulatedPaise;
}

/**
 * Tax depreciation for a financial year (`2026-27`) on the block's written down value at its start: the block rate,
 * or the shorter-use part of it (half, under 180 days, in the rules in force at the year's start) when the asset was
 * first used in that year for fewer days, counting the day put to use and 31 March.
 */
export function taxDepreciation(
	openingWdvPaise: number,
	taxRatePct: number,
	putToUseOn: string,
	year: string,
	sets: readonly AssetRuleSet[] = ASSET_RULE_SETS,
): number {
	const start = Number(year.slice(0, 4));
	const rules = assetRulesOn(`${start}-04-01`, sets);
	const firstYear = putToUseOn >= `${start}-04-01` && putToUseOn <= `${start + 1}-03-31`;
	const daysUsed = (Date.UTC(start + 1, 2, 31) - Date.parse(`${putToUseOn}T00:00:00Z`)) / 86_400_000 + 1;
	const rate = firstYear && daysUsed < rules.shortUseDays ? taxRatePct * rules.shortUseRatePart : taxRatePct;
	return Math.round((openingWdvPaise * rate) / 100);
}
