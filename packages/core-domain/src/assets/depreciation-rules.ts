/**
 * Fixed assets (accounts brief R1–R4). Pure: the presets per category, the book depreciation for a month (straight line
 * or written down value, from the month the asset is put to use, never below its residual value), and tax depreciation
 * for an income-tax year. The law's figures (Schedule II lives and residual, the Income-tax block rates, the shorter-use
 * half rate) are dated rule data, read by the asset's own day (owner lock, 12 Dec 2026: no law value in code). Money is
 * paise.
 */

import type { AssetFirstMonthBasis, AssetFirstMonthChoice, AssetMonthCharge } from '@saha-textile/contracts';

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
	/** What its first month of use is charged (`firstMonthBasisOn`); left out: the whole month. */
	firstMonthBasis?: AssetFirstMonthBasis;
}

/** The book value a books' year started from, by the year's first day. */
export interface YearOpening {
	from: string;
	paise: number;
}

/** A month's charge on one asset, with the later month whose run posted it, if any. */
export type MonthCharge = AssetMonthCharge;

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthAt = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

/** The months from one to another, both included; none when the last is before the first. */
export function monthsFrom(first: string, last: string): string[] {
	const months: string[] = [];
	for (let index = monthIndex(first); index <= monthIndex(last); index += 1) months.push(monthAt(index));
	return months;
}

/** How many days a month has. */
export const daysInMonth = (month: string): number =>
	new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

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
 * The company's policy for an asset's first month of use, by the day it was put to use: the latest choice in force on
 * that day, and the whole month before any choice.
 */
export function firstMonthBasisOn(
	choices: readonly Pick<AssetFirstMonthChoice, 'from' | 'basis'>[] | undefined,
	putToUseOn: string,
): AssetFirstMonthBasis {
	const inForce = (choices ?? [])
		.filter((choice) => choice.from <= putToUseOn)
		.sort((a, b) => b.from.localeCompare(a.from));
	return inForce[0]?.basis ?? 'full_month';
}

/**
 * The policy with a new choice, oldest first; a choice of the same day is replaced. Refused for a day already past:
 * assets put to use then were charged by the policy of their day.
 */
export function withFirstMonthChoice(
	choices: readonly AssetFirstMonthChoice[] | undefined,
	choice: AssetFirstMonthChoice,
	today: string,
): AssetFirstMonthChoice[] {
	if (choice.from < today) throw new Error('asset_first_month_past');
	return [...(choices ?? []).filter((kept) => kept.from !== choice.from), choice].sort((a, b) =>
		a.from.localeCompare(b.from),
	);
}

/** The day of a month an asset's charge for it starts from: the day put to use, in a first month charged by days. */
export function chargedFromDay(
	asset: Pick<AssetForDepreciation, 'putToUseOn' | 'firstMonthBasis'>,
	month: string,
): number {
	return asset.firstMonthBasis === 'by_days' && asset.putToUseOn.slice(0, 7) === month
		? Number(asset.putToUseOn.slice(8, 10))
		: 1;
}

/**
 * The book depreciation for `month` (YYYY-MM): nothing before the month put to use, after the month disposed, or once
 * the book value reaches residual. Straight line takes (cost − residual) ÷ months. Written-down value takes a twelfth
 * of the Schedule II yearly rate on the book value the books' year started from (cost, in the year of purchase), so a
 * full year takes the whole yearly rate. The life's last month takes all that is left above residual, so the asset ends
 * its life at its residual value; a month after the life (a life shortened by an edit, or an asset whose life ended
 * before the books start) takes what is left at once, since no life remains to spread it over.
 *
 * With the first month charged by days (the company's policy), that month takes its days from the day put to use, that
 * day included, and the life ends in the month after, which takes the days the first one left out.
 */
export function monthlyDepreciation(asset: AssetForDepreciation, month: string): number {
	const started = monthIndex(asset.putToUseOn.slice(0, 7));
	const now = monthIndex(month);
	if (now < started) return 0;
	if (asset.disposedOn && now > monthIndex(asset.disposedOn.slice(0, 7))) return 0;
	const left = asset.costPaise - asset.residualPaise - asset.accumulatedPaise;
	if (left <= 0 || asset.lifeMonths <= 0) return 0;
	const firstDay = chargedFromDay(asset, asset.putToUseOn.slice(0, 7));
	if (now >= started + asset.lifeMonths - (firstDay > 1 ? 0 : 1)) return left;
	const opening = asset.yearOpeningPaise ?? asset.costPaise - asset.accumulatedPaise;
	const amount =
		asset.method === 'slm'
			? (asset.costPaise - asset.residualPaise) / asset.lifeMonths
			: (opening * wdvRate(asset.costPaise, asset.residualPaise, asset.lifeMonths / 12)) / 12;
	const days = daysInMonth(month);
	const part = now === started ? (days - firstDay + 1) / days : 1;
	return Math.min(Math.round(amount * part), left);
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
 * Whether a month's run charges an asset: every month, or for one depreciated once a year only the last month of the
 * books' year, which then charges each month since the last.
 */
export function chargedByRun(run: 'monthly' | 'yearly', month: string, yearStartMonth: number): boolean {
	return run === 'monthly' || (Number(month.slice(5, 7)) % 12) + 1 === yearStartMonth;
}

/** The key of a month's run (`once-per.ts`): a run posted again after an undo takes one of its own. */
export const depreciationKey = (month: string, run: number): string =>
	run === 1 ? `depreciation:${month}` : `depreciation:${month}:${run}`;

/**
 * What these books charged an asset month by month, oldest first: the figures the register keeps, and for the months
 * before the first of them (charged before it kept each one) what the asset's method comes to from `fromMonth`. Null
 * when the two don't add up to what was taken beyond `earlierPaise`, so nothing is ever guessed.
 */
export function chargesSoFar(
	asset: AssetState & { charges: readonly MonthCharge[]; depreciatedThrough: string | null },
	earlierPaise: number,
	fromMonth: string,
	yearStartMonth: number,
): MonthCharge[] | null {
	const total = (charges: readonly MonthCharge[]) => charges.reduce((sum, charge) => sum + charge.paise, 0);
	const rest = asset.accumulatedPaise - earlierPaise - total(asset.charges);
	if (rest === 0) return [...asset.charges];
	const first = asset.charges[0];
	const last = first ? monthPlus(first.month, -1) : asset.depreciatedThrough;
	if (rest < 0 || !last) return null;
	const { charges } = chargeMonths(
		{ ...asset, disposedOn: null, accumulatedPaise: earlierPaise, yearOpening: null },
		fromMonth,
		last,
		yearStartMonth,
	);
	return total(charges) === rest ? [...charges, ...asset.charges] : null;
}

/**
 * An asset as it stood before a month's run charged it, by the figures the register keeps for each month; null when
 * that run charged it nothing. Only the latest run can be taken back, so what it charged is the end of the list. The
 * year a written-down-value month works from is worked out again when the run had moved it on to a later year.
 */
export function beforeRun(
	asset: {
		costPaise: number;
		accumulatedPaise: number;
		method: 'slm' | 'wdv';
		charges: readonly MonthCharge[];
		yearOpening?: YearOpening | null;
	},
	run: string,
	yearStartMonth: number,
): {
	chargedPaise: number;
	charges: MonthCharge[];
	accumulatedPaise: number;
	depreciatedThrough: string | null;
	yearOpening: YearOpening | null;
} | null {
	const inRun = (charge: MonthCharge) => (charge.chargedIn ?? charge.month) === run;
	const first = asset.charges.find(inRun);
	if (!first) return null;
	const charges = asset.charges.filter((charge) => !inRun(charge));
	const chargedPaise = asset.charges.filter(inRun).reduce((sum, charge) => sum + charge.paise, 0);
	const accumulatedPaise = asset.accumulatedPaise - chargedPaise;
	const { from } = financialYearOfDay(`${first.month}-01`, yearStartMonth);
	const inYear = charges.filter((charge) => `${charge.month}-01` >= from).reduce((sum, c) => sum + c.paise, 0);
	return {
		chargedPaise,
		charges,
		accumulatedPaise,
		depreciatedThrough: charges.length || accumulatedPaise > 0 ? monthPlus(first.month, -1) : null,
		yearOpening:
			asset.method === 'slm'
				? null
				: asset.yearOpening?.from === from
					? asset.yearOpening
					: { from, paise: asset.costPaise - (accumulatedPaise - inYear) },
	};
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
