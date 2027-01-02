import type { PurchaseReturn } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { standsOnBill } from '../src/purchasing/kept-out-rules';
import { billedUnitValue, computeReturnTotals, returnByItsBill } from '../src/purchasing/purchase-return-rules';
import { anyBill, type Bill, type BillAct, entered, playBill } from './papers-of-a-bill';
import { RATES } from './papers-of-a-sale';
import { seeded, ways } from './sales-to-play';

/**
 * A supplier's bill goes back in any parts and any order, and the returns, the GST credit, the goods and the supplier's
 * account end at nothing, to the paisa. `playBill` says what must hold; this plays a share of what the full sweep plays.
 */
function failures(cases: Iterable<readonly [Bill, readonly BillAct[]]>) {
	const wrong: string[] = [];
	for (const [bill, acts] of cases) {
		const found = playBill(bill, acts).wrong;
		if (found.length && wrong.length < 5) wrong.push(`${JSON.stringify([bill, acts])} → ${found.join('; ')}`);
	}
	return wrong;
}
const PERCENTS = [0, ...RATES.map((rate) => rate.ratePercent)];
const oneByOne = (way: readonly number[]): BillAct[] =>
	way.flatMap((pieces, as) => [
		{ do: 'draft', picks: [{ line: 0, pieces }], as },
		{ do: 'send', doc: as },
	]);

/** Tens of thousands of bills in one test: with coverage on, a busy machine takes longer than a test's usual 5 seconds. */
const MANY = { timeout: 120_000 };

describe('a supplier’s bill that goes back, whatever its rates, its freight and the order', MANY, () => {
	it('one to five pieces in every way, with freight at a rate of its own, claimed or in the cost', () => {
		const draw = seeded(20_270_105);
		function* cases(): Generator<readonly [Bill, BillAct[]]> {
			for (let rupees = 1; rupees <= 20_000; rupees += 199)
				for (const taxType of ['intra_state', 'inter_state', 'none'] as const)
					for (const ratePct of PERCENTS)
						for (let quantity = 1; quantity <= 5; quantity += 1)
							for (const way of ways(quantity))
								yield [
									{
										taxType,
										pricesIncludeGst: !!draw(2),
										claimed: !!draw(2),
										freightPaise: draw(50_000),
										freightRatePct: PERCENTS[draw(PERCENTS.length)] as number,
										lines: [{ unitPaise: rupees * 100 + draw(100), quantity, ratePct }],
									},
									oneByOne(way),
								];
		}
		expect(failures(cases())).toEqual([]);
	});

	it('one to four lines, free ones and metres among them, drafted together, cancelled and sent again', () => {
		const draw = seeded(20_270_106);
		function* cases(): Generator<readonly [Bill, BillAct[]]> {
			for (let at = 0; at < 40_000; at += 1) {
				const { bill, acts } = anyBill(draw);
				yield [bill, acts];
			}
		}
		expect(failures(cases())).toEqual([]);
	});

	it('gives the GST of a buyer who can’t claim it back as billed, and the freight’s at the freight’s own rate', () => {
		// ₹1,000 at 5% and ₹100 of freight at 18%: the bill is ₹1,168.
		const { entry, totalINR } = entered({
			taxType: 'intra_state',
			claimed: false,
			freightPaise: 10_000,
			freightRatePct: 18,
			lines: [{ unitPaise: 50_000, quantity: 2, ratePct: 5 }],
		});
		expect(totalINR).toBe(1_168);
		const whole = [{ entryLineId: 'l0', quantity: 2 }];
		expect(computeReturnTotals(entry, whole)).toMatchObject({
			lines: [{ taxableINR: 1_100, taxINR: 68, totalINR: 1_168, unitCostINR: 550 }],
			taxableINR: 1_100,
			cgstINR: 34,
			sgstINR: 34,
			igstINR: 0,
			totalINR: 1_168,
		});
		expect(billedUnitValue(entry.lines[0] as (typeof entry.lines)[number])).toBe(550);
	});

	it('counts what was sent, settled or written off; no draft, none that was cancelled, and never itself', () => {
		expect(
			(
				[
					['draft', null],
					['sent', null],
					['settled', null],
					['cancelled', null],
					['cancelled', {}],
				] as const
			).map(([status, writeOff]) => standsOnBill({ status, writeOff } as unknown as PurchaseReturn)),
		).toEqual([false, true, true, false, true]);
		const { entry } = entered({
			taxType: 'inter_state',
			claimed: true,
			lines: [{ unitPaise: 33_333, quantity: 3, ratePct: 5 }],
		});
		const pick = [{ entryLineId: 'l0', quantity: 1 }];
		const made = (id: string, status: PurchaseReturn['status'], before: PurchaseReturn[]) => {
			const { lines, ...totals } = computeReturnTotals(entry, pick, before);
			return {
				id,
				status,
				writeOff: null,
				...totals,
				lines: [{ ...pick[0], ...lines[0] }],
			} as unknown as PurchaseReturn;
		};
		const sent = made('one', 'sent', []);
		const second = made('two', 'sent', [sent]);
		// Drafted before the others were sent, it is worked out again when it goes: the last piece takes the rest.
		const draft = made('three', 'draft', []);
		expect(sent).toMatchObject({ taxableINR: 333.33, igstINR: 16.67, totalINR: 350 });
		const last = returnByItsBill(draft, entry, [sent, second, draft]);
		expect(last).toMatchObject({
			id: 'three',
			status: 'draft',
			taxableINR: 333.33,
			igstINR: 16.66,
			totalINR: 349.99,
		});
		expect(last.lines[0]).toMatchObject({ entryLineId: 'l0', quantity: 1, taxINR: 16.66 });
		expect(returnByItsBill(second, entry, [sent, second])).toEqual(second);
	});

	it('says what is wrong when something is', () => {
		const bill: Bill = { taxType: 'none', claimed: false, lines: [{ unitPaise: 10_000, quantity: 1, ratePct: 0 }] };
		const acts: BillAct[] = [
			{ do: 'draft', picks: [{ line: 0, pieces: 1 }], as: 0 },
			{ do: 'send', doc: 0 },
			{ do: 'draft', picks: [{ line: 0, pieces: -1 }], as: 1 },
			{ do: 'send', doc: 1 },
		];
		expect(playBill(bill, acts).wrong).not.toEqual([]);
	});
});
