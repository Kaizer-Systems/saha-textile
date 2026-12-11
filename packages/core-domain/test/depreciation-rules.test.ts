import { describe, expect, it } from 'vitest';

import {
	ASSET_RULE_SETS,
	type AssetForDepreciation,
	type AssetRuleSet,
	assetRulesOn,
	depreciationThrough,
	monthlyDepreciation,
	taxDepreciation,
	wdvRate,
	yearOfMonth,
	yearOpeningFor,
} from '../src/assets/depreciation-rules';

/**
 * Fixed assets (accounts brief R1–R4), checked against the law: Schedule II useful lives with a residual of up to 5%,
 * its written-down-value rate, depreciation from the month put to use through the month of disposal, and the Income
 * Tax Act's block rates at half for an asset used under 180 days in its first year (s.32(1), second proviso).
 */

/** The presets in force now (dated rule data, owner lock 12 Dec 2026). */
const ASSET_CATEGORIES = assetRulesOn('2026-12-12').categories;
const RESIDUAL_PERCENT = assetRulesOn('2026-12-12').residualPercent;

describe('the presets', () => {
	it('offers eight categories', () => {
		expect(ASSET_CATEGORIES.map((c) => c.key)).toEqual([
			'furniture',
			'computers',
			'office_equipment',
			'electrical',
			'plant',
			'vehicles',
			'buildings',
			'software',
		]);
	});

	it('gives Schedule II lives and the tax block rates where the law is plain', () => {
		const preset = (key: string) => ASSET_CATEGORIES.find((c) => c.key === key);
		expect(preset('furniture')).toEqual({ key: 'furniture', lifeYears: 10, taxRatePct: 10 });
		expect(preset('computers')).toEqual({ key: 'computers', lifeYears: 3, taxRatePct: 40 });
		expect(preset('office_equipment')).toEqual({ key: 'office_equipment', lifeYears: 5, taxRatePct: 15 });
		expect(preset('electrical')).toEqual({ key: 'electrical', lifeYears: 10, taxRatePct: 10 });
		expect(preset('plant')).toEqual({ key: 'plant', lifeYears: 15, taxRatePct: 15 });
		for (const category of ASSET_CATEGORIES) {
			expect(category.lifeYears).toBeGreaterThan(0);
			expect(category.taxRatePct).toBeGreaterThan(0);
		}
	});

	it('keeps a residual of 5% of cost', () => {
		expect(RESIDUAL_PERCENT).toBe(5);
	});
});

describe('the written-down-value rate', () => {
	it('brings cost to residual over the life (Schedule II)', () => {
		const rate = wdvRate(100_000, 5_000, 5);
		expect(rate).toBeCloseTo(0.4507, 4);
		// Applied five times, cost comes down to the residual.
		expect(100_000 * (1 - rate) ** 5).toBeCloseTo(5_000, 6);
	});

	it('treats a residual of nothing as one paisa, so the rate stays below 100%', () => {
		const rate = wdvRate(100_000, 0, 5);
		expect(rate).toBe(1 - (1 / 100_000) ** (1 / 5));
		expect(rate).toBeLessThan(1);
	});

	it('is nothing without a cost or a life', () => {
		expect(wdvRate(0, 0, 5)).toBe(0);
		expect(wdvRate(-1, 0, 5)).toBe(0);
		expect(wdvRate(100_000, 5_000, 0)).toBe(0);
		expect(wdvRate(100_000, 5_000, -1)).toBe(0);
	});
});

describe('a month’s book depreciation', () => {
	// The approved R3 picture: ₹3,50,000 with a ₹17,500 residual over ten years, put to use on 15 August 2026.
	const asset = (over: Partial<AssetForDepreciation> = {}): AssetForDepreciation => ({
		costPaise: 35_000_000,
		residualPaise: 1_750_000,
		putToUseOn: '2026-08-15',
		method: 'slm',
		lifeMonths: 120,
		accumulatedPaise: 0,
		disposedOn: null,
		...over,
	});

	it('takes (cost − residual) ÷ months by straight line: ₹2,770.83 a month', () => {
		expect(monthlyDepreciation(asset(), '2026-08')).toBe(277_083);
		expect(monthlyDepreciation(asset({ accumulatedPaise: 2_770_830 }), '2027-06')).toBe(277_083);
	});

	it('takes nothing before the month put to use', () => {
		expect(monthlyDepreciation(asset(), '2026-07')).toBe(0);
		expect(monthlyDepreciation(asset(), '2025-12')).toBe(0);
	});

	it('takes the month of disposal, then nothing', () => {
		const sold = asset({ disposedOn: '2027-03-10' });
		expect(monthlyDepreciation(sold, '2027-03')).toBe(277_083);
		expect(monthlyDepreciation(sold, '2027-04')).toBe(0);
	});

	it('takes all that is left above the residual in the life’s last month, then nothing', () => {
		// 119 months taken: 277,083 × 119 = 32,972,877 paise; the 120th month takes the 277,123 paise left (A-23).
		const nearlyDone = asset({ accumulatedPaise: 277_083 * 119 });
		expect(monthlyDepreciation(nearlyDone, '2036-06')).toBe(277_083);
		expect(monthlyDepreciation(nearlyDone, '2036-07')).toBe(277_123);
		const lastBit = asset({ accumulatedPaise: 33_250_000 - 1_000 });
		expect(monthlyDepreciation(lastBit, '2036-08')).toBe(1_000);
		expect(monthlyDepreciation(asset({ accumulatedPaise: 33_250_000 }), '2036-09')).toBe(0);
		expect(monthlyDepreciation(asset({ accumulatedPaise: 33_250_001 }), '2036-09')).toBe(0);
	});

	it('takes nothing for an asset with no life', () => {
		expect(monthlyDepreciation(asset({ lifeMonths: 0 }), '2026-09')).toBe(0);
	});

	it('takes a twelfth of the yearly rate on the value the year started from, by written-down value (A-23)', () => {
		const yearly = wdvRate(35_000_000, 1_750_000, 10);
		const wdv = asset({ method: 'wdv' });
		// The year of purchase works from cost.
		expect(monthlyDepreciation(wdv, '2026-08')).toBe(Math.round((35_000_000 * yearly) / 12));
		// Every month of a year takes the same twelfth of its opening value, however much is taken by then.
		const later = asset({ method: 'wdv', accumulatedPaise: 12_000_000, yearOpeningPaise: 25_000_000 });
		expect(monthlyDepreciation(later, '2028-01')).toBe(Math.round((25_000_000 * yearly) / 12));
		// Left out, the opening is the book value now (the year's first month charged).
		expect(monthlyDepreciation(asset({ method: 'wdv', accumulatedPaise: 10_000_000 }), '2028-04')).toBe(
			Math.round((25_000_000 * yearly) / 12),
		);
	});

	it('keeps a year’s opening for its own year only (A-23)', () => {
		const kept = {
			costPaise: 8_000_000,
			accumulatedPaise: 3_000_000,
			yearOpening: { year: '2026-27', paise: 6_000_000 },
		};
		expect(yearOpeningFor(kept, '2027-03')).toBe(6_000_000);
		expect(yearOpeningFor(kept, '2027-04')).toBe(5_000_000);
		expect(yearOpeningFor({ costPaise: 8_000_000, accumulatedPaise: 0 }, '2026-04')).toBe(8_000_000);
		expect([yearOfMonth('2027-03'), yearOfMonth('2027-04'), yearOfMonth('2099-12')]).toEqual([
			'2026-27',
			'2027-28',
			'2099-00',
		]);
	});

	it('brings a computer to its residual value at the end of its life, the yearly rate in a whole year (A-23: FA-0002)', () => {
		// ₹80,000, ₹4,000 residual, 36 months from June 2023: a twelfth of 63.16% on each month's value left
		// ₹12,056.69 after 35 months; this way a whole year takes the yearly rate and the 36th month lands on the residual.
		const fa = {
			costPaise: 8_000_000,
			residualPaise: 400_000,
			putToUseOn: '2023-06-01',
			method: 'wdv' as const,
			lifeMonths: 36,
			accumulatedPaise: 0,
			disposedOn: null,
		};
		expect(depreciationThrough(fa, '2023-06', '2026-09')).toBe(7_600_000);
		expect(depreciationThrough(fa, '2023-06', '2026-05')).toBe(7_600_000);
		const firstYear = depreciationThrough(fa, '2023-06', '2024-03');
		const rate = wdvRate(8_000_000, 400_000, 3);
		// Ten months of the year of purchase from cost.
		expect(firstYear).toBe(10 * Math.round((8_000_000 * rate) / 12));
		// FY 2024-25, a whole year: the yearly rate on the value at its start (to the rounding of each twelfth).
		const secondYear = depreciationThrough({ ...fa, accumulatedPaise: firstYear }, '2024-04', '2025-03');
		expect(secondYear / (8_000_000 - firstYear)).toBeCloseTo(rate, 5);
		// Nothing when the months run backwards.
		expect(depreciationThrough(fa, '2024-04', '2024-03')).toBe(0);
	});
});

describe('tax depreciation for a year', () => {
	it('takes the block rate on the opening written-down value', () => {
		expect(taxDepreciation(10_000_000, 15, '2024-06-01', '2026-27')).toBe(1_500_000);
		expect(taxDepreciation(333, 15, '2024-06-01', '2026-27')).toBe(50);
	});

	it('takes half the rate for an asset first used on or after 4 October of the year: under 180 days', () => {
		expect(taxDepreciation(10_000_000, 40, '2026-10-04', '2026-27')).toBe(2_000_000);
		expect(taxDepreciation(10_000_000, 40, '2027-03-31', '2026-27')).toBe(2_000_000);
		expect(taxDepreciation(10_000_000, 40, '2027-01-15', '2026-27')).toBe(2_000_000);
	});

	it('takes the full rate for an asset first used before 4 October: 180 days or more', () => {
		expect(taxDepreciation(10_000_000, 40, '2026-10-03', '2026-27')).toBe(4_000_000);
		expect(taxDepreciation(10_000_000, 40, '2026-04-01', '2026-27')).toBe(4_000_000);
	});

	it('takes the full rate in later years, whatever day the asset was first used', () => {
		expect(taxDepreciation(10_000_000, 40, '2025-11-20', '2026-27')).toBe(4_000_000);
		expect(taxDepreciation(10_000_000, 40, '2026-03-31', '2026-27')).toBe(4_000_000);
	});

	it('counts the 180 days to 31 March, so a year with 29 February moves the line a day', () => {
		// FY 2027-28 ends after 29 February 2028: from 4 October it is exactly 180 days, the full rate.
		expect(taxDepreciation(10_000_000, 40, '2027-10-04', '2027-28')).toBe(4_000_000);
		expect(taxDepreciation(10_000_000, 40, '2027-10-05', '2027-28')).toBe(2_000_000);
		expect(taxDepreciation(10_000_000, 40, '2028-03-31', '2027-28')).toBe(2_000_000);
	});
});

describe('the asset rules as dated data (owner lock, 12 Dec 2026)', () => {
	const shorter: AssetRuleSet = {
		...(ASSET_RULE_SETS[0] as AssetRuleSet),
		from: '2027-04-01',
		to: null,
		source: 'A later rule, for the test',
		categories: [{ key: 'computers', lifeYears: 4, taxRatePct: 30 }],
		residualPercent: 3,
		shortUseDays: 90,
		shortUseRatePart: 0.25,
	};
	const sets: AssetRuleSet[] = [{ ...(ASSET_RULE_SETS[0] as AssetRuleSet), to: '2027-03-31' }, shorter];

	it('keeps every entry dated, with its source', () => {
		for (const set of ASSET_RULE_SETS) {
			expect(set.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(set.source.length).toBeGreaterThan(20);
		}
	});

	it('reads the entry in force on the asset’s day, either side of a change, and the earliest before them all', () => {
		expect(assetRulesOn('2027-03-31', sets).residualPercent).toBe(5);
		expect(assetRulesOn('2027-04-01', sets)).toBe(shorter);
		expect(assetRulesOn('2010-06-01', sets).from).toBe('2014-04-01');
	});

	it('takes tax depreciation by the rules in force at the year’s start', () => {
		// Used 100 days in FY 2026-27: half under the old rule; the full rate in FY 2027-28 under a 90-day rule.
		expect(taxDepreciation(10_000_000, 40, '2026-12-22', '2026-27', sets)).toBe(2_000_000);
		expect(taxDepreciation(10_000_000, 40, '2027-12-22', '2027-28', sets)).toBe(4_000_000);
		// 60 days: a quarter of the rate under the new rule.
		expect(taxDepreciation(10_000_000, 40, '2028-01-31', '2027-28', sets)).toBe(1_000_000);
	});
});

describe('the corrected presets', () => {
	it('gives a car 8 years and a shop or office building 60 (Schedule II), and software the computers’ 40% (Income Tax)', () => {
		const preset = (key: string) => ASSET_CATEGORIES.find((c) => c.key === key);
		expect(preset('vehicles')).toEqual({ key: 'vehicles', lifeYears: 8, taxRatePct: 15 });
		expect(preset('buildings')).toEqual({ key: 'buildings', lifeYears: 60, taxRatePct: 10 });
		expect(preset('software')).toEqual({ key: 'software', lifeYears: 6, taxRatePct: 40 });
	});
});
