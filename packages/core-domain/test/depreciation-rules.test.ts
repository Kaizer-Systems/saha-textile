import { describe, expect, it } from 'vitest';

import {
	ASSET_RULE_SETS,
	type AssetForDepreciation,
	type AssetRuleSet,
	assetRulesOn,
	beforeRun,
	chargedByRun,
	chargeMonths,
	chargesSoFar,
	depreciationKey,
	firstMonthBasisOn,
	monthlyDepreciation,
	taxDepreciation,
	wdvRate,
	withFirstMonthChoice,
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

	it('has no rate for an asset with no residual value, and says so', () => {
		expect(() => wdvRate(100_000, 0, 5)).toThrow('asset_wdv_needs_residual');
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

	it('takes only what is left above the residual in the last month, then nothing', () => {
		// 119 months taken: 277,083 × 119 = 32,972,877 paise; the life's last month takes the 277,123 paise left.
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

	it('takes a twelfth of the year’s rate on cost less what is taken, by written-down value', () => {
		const wdv = asset({ method: 'wdv' });
		const rate = wdvRate(35_000_000, 1_750_000, 10);
		expect(monthlyDepreciation(wdv, '2026-08')).toBe(Math.round((35_000_000 * rate) / 12));
		const later = asset({ method: 'wdv', accumulatedPaise: 10_000_000 });
		expect(monthlyDepreciation(later, '2028-01')).toBe(Math.round((25_000_000 * rate) / 12));
		// Less as the book value falls.
		expect(monthlyDepreciation(later, '2028-01')).toBeLessThan(monthlyDepreciation(wdv, '2026-08'));
	});
});

/** The income-tax years the tests use, as the law years rule set gives them (April to March). */
const FY27 = { from: '2026-04-01', to: '2027-03-31' };
const FY28 = { from: '2027-04-01', to: '2028-03-31' };

describe('tax depreciation for a year', () => {
	it('takes the block rate on the opening written-down value', () => {
		expect(taxDepreciation(10_000_000, 15, '2024-06-01', FY27)).toBe(1_500_000);
		expect(taxDepreciation(333, 15, '2024-06-01', FY27)).toBe(50);
	});

	it('takes half the rate for an asset first used on or after 4 October of the year: under 180 days', () => {
		expect(taxDepreciation(10_000_000, 40, '2026-10-04', FY27)).toBe(2_000_000);
		expect(taxDepreciation(10_000_000, 40, '2027-03-31', FY27)).toBe(2_000_000);
		expect(taxDepreciation(10_000_000, 40, '2027-01-15', FY27)).toBe(2_000_000);
	});

	it('takes the full rate for an asset first used before 4 October: 180 days or more', () => {
		expect(taxDepreciation(10_000_000, 40, '2026-10-03', FY27)).toBe(4_000_000);
		expect(taxDepreciation(10_000_000, 40, '2026-04-01', FY27)).toBe(4_000_000);
	});

	it('takes the full rate in later years, whatever day the asset was first used', () => {
		expect(taxDepreciation(10_000_000, 40, '2025-11-20', FY27)).toBe(4_000_000);
		expect(taxDepreciation(10_000_000, 40, '2026-03-31', FY27)).toBe(4_000_000);
	});

	it('counts the 180 days to 31 March, so a year with 29 February moves the line a day', () => {
		// FY 2027-28 ends after 29 February 2028: from 4 October it is exactly 180 days, the full rate.
		expect(taxDepreciation(10_000_000, 40, '2027-10-04', FY28)).toBe(4_000_000);
		expect(taxDepreciation(10_000_000, 40, '2027-10-05', FY28)).toBe(2_000_000);
		expect(taxDepreciation(10_000_000, 40, '2028-03-31', FY28)).toBe(2_000_000);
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
		expect(taxDepreciation(10_000_000, 40, '2026-12-22', FY27, sets)).toBe(2_000_000);
		expect(taxDepreciation(10_000_000, 40, '2027-12-22', FY28, sets)).toBe(4_000_000);
		// 60 days: a quarter of the rate under the new rule.
		expect(taxDepreciation(10_000_000, 40, '2028-01-31', FY28, sets)).toBe(1_000_000);
	});
});

describe('the first month of use, by the company’s policy', () => {
	const choice = (from: string, basis: 'full_month' | 'by_days') => ({
		from,
		basis,
		by: null,
		at: `${from}T06:00:00.000Z`,
	});
	/** ₹1,14,000 over ten years: ₹950 a month. Put to use on 21 November: 10 of its 30 days. */
	const asset = (method: 'slm' | 'wdv', lifeMonths = 120) => ({
		costPaise: 12_000_000,
		residualPaise: 600_000,
		putToUseOn: '2026-11-21',
		method,
		lifeMonths,
		accumulatedPaise: 0,
		disposedOn: null,
	});

	it('is the whole month until a choice, and the choice in force on the day the asset was put to use', () => {
		const choices = [choice('2027-04-01', 'full_month'), choice('2026-11-15', 'by_days')];
		expect(firstMonthBasisOn(undefined, '2026-11-21')).toBe('full_month');
		expect(
			['2026-11-14', '2026-11-15', '2027-03-31', '2027-04-01'].map((day) => firstMonthBasisOn(choices, day)),
		).toEqual(['full_month', 'by_days', 'by_days', 'full_month']);
	});

	it('takes a choice for today on, replaces one of the same day, and refuses a day already past', () => {
		const one = withFirstMonthChoice(undefined, choice('2026-12-01', 'by_days'), '2026-11-21');
		const two = withFirstMonthChoice(one, choice('2026-11-21', 'by_days'), '2026-11-21');
		expect(two.map((kept) => kept.from)).toEqual(['2026-11-21', '2026-12-01']);
		expect(withFirstMonthChoice(two, choice('2026-12-01', 'full_month'), '2026-11-21')[1]?.basis).toBe(
			'full_month',
		);
		expect(() => withFirstMonthChoice(two, choice('2026-11-20', 'by_days'), '2026-11-21')).toThrow(
			'asset_first_month_past',
		);
	});

	it('charges the first month its days, the day put to use included, and the life’s last days in the month after it', () => {
		for (const method of ['slm', 'wdv'] as const) {
			const whole = chargeMonths(asset(method), '2026-11', '2036-10', 4);
			const byDays = chargeMonths({ ...asset(method), firstMonthBasis: 'by_days' }, '2026-11', '2036-11', 4);
			expect(byDays.charges[0]?.paise).toBe(Math.round((whole.charges[0]?.paise ?? 0) / 3));
			// Both end at the residual value to the paisa: the whole months in October 2036, by days in November.
			expect(whole.accumulatedPaise).toBe(11_400_000);
			expect(byDays.accumulatedPaise).toBe(11_400_000);
			expect(byDays.charges.at(-1)?.paise).toBeGreaterThan(0);
		}
		const slm = chargeMonths({ ...asset('slm'), firstMonthBasis: 'by_days' }, '2026-11', '2036-11', 4).charges;
		expect([slm[0]?.paise, slm[1]?.paise, slm.at(-1)?.paise]).toEqual([31_667, 95_000, 63_333]);
	});

	it('charges the whole month when it is put to use on the 1st, whatever the policy', () => {
		const onFirst = { ...asset('slm'), putToUseOn: '2026-11-01', firstMonthBasis: 'by_days' as const };
		expect(chargeMonths(onFirst, '2026-11', '2036-10', 4)).toMatchObject({ accumulatedPaise: 11_400_000 });
	});
});

describe('a run and its undo', () => {
	const START = 4;
	const register = (method: 'slm' | 'wdv') => ({
		costPaise: 10_000_000,
		residualPaise: 500_000,
		putToUseOn: '2026-01-10',
		method,
		lifeMonths: 36,
		disposedOn: null,
		accumulatedPaise: 0,
		yearOpening: null as { from: string; paise: number } | null,
		charges: [] as { month: string; paise: number; chargedIn?: string }[],
		depreciatedThrough: null as string | null,
	});
	/** The register after a run for `month`, as the service saves it. */
	const after = (asset: ReturnType<typeof register>, from: string, month: string) => {
		const due = chargeMonths(asset, from, month, START);
		const charges = due.charges.map((charge) =>
			charge.month === month ? charge : { ...charge, chargedIn: month },
		);
		return {
			...asset,
			accumulatedPaise: due.accumulatedPaise,
			charges: [...asset.charges, ...charges],
			yearOpening: asset.method === 'wdv' ? due.yearOpening : null,
			depreciatedThrough: month,
		};
	};

	it('charges a monthly asset every month, and a yearly one in the last month of the company’s own year', () => {
		const months = ['2026-03', '2026-12', '2027-03'];
		expect(months.map((month) => chargedByRun('monthly', month, 4))).toEqual([true, true, true]);
		expect(months.map((month) => chargedByRun('yearly', month, 4))).toEqual([true, false, true]);
		expect(months.map((month) => chargedByRun('yearly', month, 1))).toEqual([false, true, false]);
	});

	it('gives each posting of a month a key of its own', () => {
		expect([1, 2, 3].map((run) => depreciationKey('2026-06', run))).toEqual([
			'depreciation:2026-06',
			'depreciation:2026-06:2',
			'depreciation:2026-06:3',
		]);
	});

	it('puts an asset back to the paisa as it stood before the run, over a year’s end and for a run of many months', () => {
		for (const method of ['slm', 'wdv'] as const) {
			const states = [register(method)];
			for (const [from, month] of [
				['2026-01', '2026-01'],
				['2026-02', '2026-03'],
				['2026-04', '2026-04'],
				['2026-05', '2026-09'],
			] as const)
				states.push(after(states.at(-1) as ReturnType<typeof register>, from, month));
			for (let index = states.length - 1; index > 0; index -= 1) {
				const now = states[index] as ReturnType<typeof register>;
				const before = states[index - 1] as ReturnType<typeof register>;
				const undone = beforeRun(now, now.depreciatedThrough ?? '', START);
				expect(undone).toMatchObject({
					chargedPaise: now.accumulatedPaise - before.accumulatedPaise,
					accumulatedPaise: before.accumulatedPaise,
					charges: before.charges,
					depreciatedThrough: before.depreciatedThrough,
				});
				// The next run charges the same as it did: the year's opening value is known again.
				const next = { ...now, ...undone };
				const first = now.charges[before.charges.length]?.month ?? '';
				expect(chargeMonths(next, first, now.depreciatedThrough ?? '', START).accumulatedPaise).toBe(
					now.accumulatedPaise,
				);
			}
		}
		expect(beforeRun(register('slm'), '2026-05', START)).toBeNull();
	});

	it('works out months charged before each figure was kept, and never guesses when they don’t add up', () => {
		const whole = after(register('slm'), '2026-01', '2026-06');
		const bare = { ...whole, charges: [] };
		expect(chargesSoFar(bare, 0, '2026-01', START)?.map((charge) => charge.paise)).toEqual(
			whole.charges.map((charge) => charge.paise),
		);
		const half = { ...whole, charges: whole.charges.slice(3) };
		expect(chargesSoFar(half, 0, '2026-01', START)).toHaveLength(6);
		expect(chargesSoFar(whole, 0, '2026-01', START)).toEqual(whole.charges);
		expect(chargesSoFar({ ...bare, accumulatedPaise: bare.accumulatedPaise + 1 }, 0, '2026-01', START)).toBeNull();
		expect(chargesSoFar({ ...bare, depreciatedThrough: null }, 0, '2026-01', START)).toBeNull();
		expect(chargesSoFar({ ...whole, accumulatedPaise: 1 }, 0, '2026-01', START)).toBeNull();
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
