import { describe, expect, it } from 'vitest';

import { chargeMonths, type AssetState } from '../src/assets/depreciation-rules';
import {
	type AssetPostingLine,
	type AssetToDispose,
	correctionLines,
	depreciationToDay,
	disposalFigures,
	disposalLines,
	monthsBehind,
	taxOnPrice,
} from '../src/assets/disposal-rules';

/**
 * Money truth table (audit A-18, A-19, A-23): an asset sold at a loss, at a profit and scrapped for nothing, its cost,
 * its depreciation up to the day, the GST on the sale, and written-down value worked to its residual. Paise.
 */

const APRIL = 4;

/** A computer: ₹1,00,000 with a ₹5,000 residual over 36 months, used from 10 July 2025: ₹2,638.89 a month. */
const MONTH = 263_889;
const COST = 10_000_000;
const computer = (over: Partial<AssetToDispose> = {}): AssetToDispose => ({
	costPaise: COST,
	residualPaise: 500_000,
	putToUseOn: '2025-07-10',
	method: 'slm',
	lifeMonths: 36,
	// July 2025 to September 2026: 15 months.
	accumulatedPaise: 15 * MONTH,
	depreciatedThrough: '2026-09',
	disposedOn: null,
	charges: Array.from({ length: 15 }, (_, i) => ({
		month: `${i < 6 ? 2025 : 2026}-${String(((i + 6) % 12) + 1).padStart(2, '0')}`,
		paise: MONTH,
	})),
	earlierPaise: 0,
	firstMonth: '2025-07',
	...over,
});

const LEDGERS = { assetLedgerId: 'led_asset', accumulatedLedgerId: 'led_acc', receivedInLedgerId: 'led_bank' };
const nameOf = (line: AssetPostingLine) => ('role' in line.ledger ? line.ledger.role : line.ledger.id);
/** Each ledger's movement, debit above zero. */
const byLedger = (lines: readonly AssetPostingLine[]) => {
	const sums: Record<string, number> = {};
	for (const line of lines) sums[nameOf(line)] = (sums[nameOf(line)] ?? 0) + line.debitPaise - line.creditPaise;
	return sums;
};

/** 20 of October's 31 days: 263,889 × 20 ÷ 31 = 170,250.97. */
const OCTOBER_TO_20TH = 170_251;
const TAKEN = 15 * MONTH + OCTOBER_TO_20TH;
const BOOK_VALUE = COST - TAKEN;

describe('a disposal on 20 October 2026, depreciated up to that day', () => {
	const none = { cgst: 0, sgst: 0, igst: 0, extra: 0, roundOff: 0 };
	const table = [
		{
			name: 'sold at a loss for ₹40,000 with 18% GST in the same State',
			proceedsINR: 40_000,
			sale: { gstRatePct: 18, interState: false },
			extraGst: null,
			want: { ...none, cgst: 360_000, sgst: 360_000, received: 4_720_000, result: 4_000_000 - BOOK_VALUE },
		},
		{
			name: 'sold at a profit for ₹70,000 with 18% GST to another State',
			proceedsINR: 70_000,
			sale: { gstRatePct: 18, interState: true },
			extraGst: null,
			want: { ...none, igst: 1_260_000, received: 8_260_000, result: 7_000_000 - BOOK_VALUE },
		},
		{
			name: 'scrapped for nothing: all it stood at is the loss',
			proceedsINR: 0,
			sale: null,
			extraGst: null,
			want: { ...none, received: 0, result: 0 - BOOK_VALUE },
		},
		{
			name: 'sold without GST',
			proceedsINR: 12_345.67,
			sale: null,
			extraGst: null,
			want: { ...none, received: 1_234_567, result: 1_234_567 - BOOK_VALUE },
		},
		{
			name: 'a price whose GST has paise: the buyer pays whole rupees, the paise in Round off',
			proceedsINR: 3_333.33,
			sale: { gstRatePct: 18, interState: false },
			extraGst: null,
			// 9% of 3,33,333 paise is 29,999.97: 30,000 each; ₹3,933.33 goes to ₹3,933.
			want: {
				...none,
				cgst: 30_000,
				sgst: 30_000,
				roundOff: -33,
				received: 393_300,
				result: 333_333 - BOOK_VALUE,
			},
		},
		{
			name: 'more GST payable than the tax on the price: it adds to the loss, never to what the buyer pays',
			proceedsINR: 40_000,
			sale: { gstRatePct: 18, interState: false },
			extraGst: { cgstINR: 3_000, sgstINR: 3_000, igstINR: 0 },
			want: {
				...none,
				cgst: 360_000,
				sgst: 360_000,
				extra: 600_000,
				received: 4_720_000,
				result: 4_000_000 - BOOK_VALUE - 600_000,
			},
		},
		{
			name: 'sold for exactly what it stands at: no profit and no loss',
			proceedsINR: BOOK_VALUE / 100,
			sale: null,
			extraGst: null,
			want: { ...none, received: BOOK_VALUE, result: 0 },
		},
	];

	it.each(table)('$name', ({ proceedsINR, sale, extraGst, want }) => {
		const depreciation = depreciationToDay(computer(), '2026-10-20', APRIL);
		expect(depreciation).toMatchObject({ adjustPaise: OCTOBER_TO_20TH, accumulatedPaise: TAKEN });
		expect(depreciation.charges.at(-1)).toEqual({ month: '2026-10', paise: OCTOBER_TO_20TH });
		const figures = disposalFigures({ costPaise: COST, depreciation, proceedsINR, sale, extraGst });
		expect(figures).toEqual({
			depreciationPaise: OCTOBER_TO_20TH,
			accumulatedPaise: TAKEN,
			bookValuePaise: BOOK_VALUE,
			pricePaise: Math.round(proceedsINR * 100),
			cgstPaise: want.cgst,
			sgstPaise: want.sgst,
			igstPaise: want.igst,
			roundOffPaise: want.roundOff,
			receivedPaise: want.received,
			extraGstPaise: want.extra,
			resultPaise: want.result,
		});
		const lines = disposalLines(COST, figures, extraGst, {
			...LEDGERS,
			receivedInLedgerId: want.received ? 'led_bank' : null,
		});
		const sums = byLedger(lines);
		// The voucher balances, the asset's cost and its depreciation both leave the books whole.
		expect(Object.values(sums).reduce((sum, paise) => sum + paise, 0)).toBe(0);
		expect(sums['led_asset']).toBe(0 - COST);
		expect(sums['led_acc']).toBe(15 * MONTH);
		expect(sums['led_bank'] ?? 0).toBe(want.received);
		expect(sums['output_cgst'] ?? 0).toBe(0 - want.cgst - want.extra / 2);
		expect(sums['output_igst'] ?? 0).toBe(0 - want.igst);
		expect(sums['rounding_off'] ?? 0).toBe(0 - want.roundOff);
		expect(sums['asset_sale_result'] ?? 0).toBe(0 - want.result);
		// Over its life the asset cost the business its cost, less the price, plus the GST it had to bear.
		expect(TAKEN - want.result).toBe(COST - figures.pricePaise + want.extra);
		expect(lines.every((line) => (line.debitPaise === 0) !== (line.creditPaise === 0))).toBe(true);
	});
});

describe('a sale entered late, or on an asset that joined late', () => {
	const through = (months: { month: string; paise: number }[]) =>
		computer({
			accumulatedPaise: (15 + months.length) * MONTH,
			depreciatedThrough: '2026-12',
			charges: [...computer().charges, ...months],
		});
	const TO_DECEMBER = ['2026-10', '2026-11', '2026-12'].map((month) => ({ month, paise: MONTH }));

	it('takes back what months already posted charged after the day', () => {
		const late = depreciationToDay(through(TO_DECEMBER), '2026-10-20', APRIL);
		expect(late.adjustPaise).toBe(0 - (3 * MONTH - OCTOBER_TO_20TH));
		expect(late.accumulatedPaise).toBe(TAKEN);
		expect(late.charges.map((charge) => charge.month).at(-1)).toBe('2026-10');
		// The voucher credits Depreciation with it.
		const figures = disposalFigures({
			costPaise: COST,
			depreciation: late,
			proceedsINR: 0,
			sale: null,
			extraGst: null,
		});
		const sums = byLedger(disposalLines(COST, figures, null, { ...LEDGERS, receivedInLedgerId: null }));
		expect(sums['depreciation']).toBe(0 - (3 * MONTH - OCTOBER_TO_20TH));
		expect(sums['led_acc']).toBe(18 * MONTH);
		expect(Object.values(sums).reduce((sum, paise) => sum + paise, 0)).toBe(0);
	});

	it('takes a month charged before each figure was kept at the method’s charge, and never more than was charged', () => {
		const old = { ...through(TO_DECEMBER), charges: [] };
		expect(depreciationToDay(old, '2026-10-20', APRIL).accumulatedPaise).toBe(TAKEN);
		const wdv = { ...old, method: 'wdv' as const };
		const taken = depreciationToDay(wdv, '2026-10-20', APRIL);
		expect(taken.accumulatedPaise + (0 - taken.adjustPaise)).toBe(wdv.accumulatedPaise);
		// All but ₹10 came from the earlier books: only the ₹10 can come back.
		const mostlyEarlier = { ...old, earlierPaise: old.accumulatedPaise - 1_000 };
		expect(depreciationToDay(mostlyEarlier, '2026-10-20', APRIL).adjustPaise).toBe(-1_000);
		// All of it did: these books have nothing to give back.
		const allEarlier = { ...old, earlierPaise: old.accumulatedPaise };
		expect(Object.is(depreciationToDay(allEarlier, '2026-10-20', APRIL).adjustPaise, 0)).toBe(true);
	});

	it('charges the months the asset was left out of with the days of the last one', () => {
		const joined = computer({ depreciatedThrough: null, accumulatedPaise: 0, charges: [], firstMonth: '2026-08' });
		expect(monthsBehind(joined, '2026-10-20')).toEqual(['2026-08', '2026-09']);
		const due = depreciationToDay(joined, '2026-10-20', APRIL);
		expect(due.adjustPaise).toBe(2 * MONTH + OCTOBER_TO_20TH);
		expect(due.charges).toEqual([
			{ month: '2026-08', paise: MONTH },
			{ month: '2026-09', paise: MONTH },
			{ month: '2026-10', paise: OCTOBER_TO_20TH },
		]);
	});

	it('charges nothing more on an asset already at its residual value', () => {
		const done = computer({ accumulatedPaise: COST - 500_000, depreciatedThrough: '2026-04' });
		expect(monthsBehind(done, '2026-10-20')).toEqual([]);
		expect(depreciationToDay(done, '2026-10-20', APRIL)).toMatchObject({
			adjustPaise: 0,
			accumulatedPaise: COST - 500_000,
		});
	});
});

describe('the GST on a price', () => {
	it.each([
		[4_000_000, 18, false, 360_000, 0],
		[4_000_000, 18, true, 0, 720_000],
		[99, 5, false, 2, 0],
		[4_000_000, 0, false, 0, 0],
	])('%i paise at %i%%, to another State %s', (price, rate, interState, half, igst) => {
		expect(taxOnPrice(price, rate, interState)).toEqual({ cgstPaise: half, sgstPaise: half, igstPaise: igst });
	});
});

describe('an asset entered by mistake', () => {
	it('moves its whole cost to the right ledger and takes its depreciation back', () => {
		const lines = correctionLines({
			costPaise: COST,
			chargedPaise: 15 * MONTH,
			assetLedgerId: 'led_asset',
			accumulatedLedgerId: 'led_acc',
			toLedgerId: 'led_repairs',
		});
		expect(byLedger(lines)).toEqual({
			led_repairs: COST,
			led_asset: 0 - COST,
			led_acc: 15 * MONTH,
			depreciation: 0 - 15 * MONTH,
		});
		expect(
			correctionLines({ ...LEDGERS, costPaise: COST, chargedPaise: 0, toLedgerId: 'led_repairs' }),
		).toHaveLength(2);
	});
});

describe('written-down value by the year’s opening value (Schedule II)', () => {
	/** ₹80,000 with a ₹4,000 residual over three years: 63.16% a year. */
	const printer: AssetState = {
		costPaise: 8_000_000,
		residualPaise: 400_000,
		putToUseOn: '2025-04-01',
		method: 'wdv',
		lifeMonths: 36,
		accumulatedPaise: 0,
		disposedOn: null,
	};
	const rate = 1 - (400_000 / 8_000_000) ** (1 / 3);

	it('charges the whole yearly rate over each year and ends the life at the residual value', () => {
		const year1 = chargeMonths(printer, '2025-04', '2026-03', APRIL);
		expect(rate).toBeCloseTo(0.6316, 4);
		expect(new Set(year1.charges.map((charge) => charge.paise))).toEqual(
			new Set([Math.round((8_000_000 * rate) / 12)]),
		);
		// ₹50,527.80, where a twelfth of the rate on each month's own value came to ₹38,187.26.
		expect(year1.accumulatedPaise).toBe(5_052_780);
		const life = chargeMonths(printer, '2025-04', '2028-03', APRIL);
		expect(life.accumulatedPaise).toBe(7_600_000);
		// The last month carries no more than the rounding of the months before.
		const [before, last] = life.charges.slice(-2).map((charge) => charge.paise);
		expect(Math.abs((last ?? 0) - (before ?? 0))).toBeLessThan(40);
	});

	it('follows the company’s own books year', () => {
		const january = chargeMonths(printer, '2025-04', '2026-01', 1);
		const first = january.charges[0] as { paise: number };
		const newYear = january.charges.at(-1) as { paise: number };
		expect(january.yearOpening).toEqual({ from: '2026-01-01', paise: 8_000_000 - 9 * first.paise });
		expect(newYear.paise).toBe(Math.round(((8_000_000 - 9 * first.paise) * rate) / 12));
	});

	it('comes to the same whether the months are charged one by one or together', () => {
		let state: AssetState = printer;
		for (let i = 0; i < 20; i += 1) {
			const month = `${2025 + Math.floor((i + 3) / 12)}-${String(((i + 3) % 12) + 1).padStart(2, '0')}`;
			const one = chargeMonths(state, month, month, APRIL);
			state = { ...state, accumulatedPaise: one.accumulatedPaise, yearOpening: one.yearOpening };
		}
		expect(state.accumulatedPaise).toBe(chargeMonths(printer, '2025-04', '2026-11', APRIL).accumulatedPaise);
	});
});
