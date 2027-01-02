import { describe, expect, it } from 'vitest';

import { type Act, playSale, RATES, type Sale } from './papers-of-a-sale';
import {
	anySale,
	draftedTogether,
	oneByOne,
	oneUndone,
	seeded,
	someWay,
	termsOf,
	ways,
	withACut,
} from './sales-to-play';

/**
 * Everything sold can come back, in any parts and any order, and the papers, the money, the books and GSTR-1 end at
 * nothing, to the paisa (developer, 2 Jan 2027: "thoroughly test it for all possible kinds of permutations and
 * combinations"). `playSale` says what must hold; this plays a share of the sales that the full sweep plays.
 */
function failures(cases: Iterable<readonly [Sale, readonly Act[]]>) {
	const wrong: string[] = [];
	let played = 0;
	for (const [sale, acts] of cases) {
		played += 1;
		const found = playSale(sale, acts).wrong;
		if (found.length && wrong.length < 5) wrong.push(`${JSON.stringify([sale, acts])} → ${found.join('; ')}`);
	}
	return { played, wrong };
}

/** The prices two pieces of which were refused, the worst of the full sweep, and a spread of the rest. */
const NAMED = [99_900, 165_000, 250_000, 330_000, 49_960, 4_950, 49_940, 99_950, 33_333, 129_950];
const PAISE = [...Array.from({ length: 100 }, (_, at) => at + 1), 101, 149, 199, 9_901, 9_905, 9_949, 9_950, 9_999];
const RUPEES = Array.from({ length: 200 }, (_, at) => 100 * (1 + at * 100 + (at % 100)));

/** Tens of thousands of sales in one test: with coverage on, a busy machine takes longer than a test's usual 5 seconds. */
const MANY = { timeout: 120_000 };

describe('what was sold and came back, whatever the price, the rate and the order', MANY, () => {
	it('reads its rates from the dated rule data', () => {
		expect(RATES.length).toBeGreaterThan(1);
	});

	it('one to five pieces in every way, at every rate and under none, to this State and another', () => {
		function* cases(): Generator<readonly [Sale, Act[]]> {
			for (const unitPaise of [...NAMED, ...PAISE, ...RUPEES])
				for (const interState of [false, true])
					for (let quantity = 1; quantity <= 5; quantity += 1)
						for (const way of ways(quantity)) {
							for (const rate of RATES.keys())
								yield [{ interState, lines: [{ unitPaise, quantity, rate }] }, oneByOne(way)];
							yield [
								{
									interState,
									untaxed: interState ? 'export' : 'composition',
									lines: [{ unitPaise, quantity, rate: 0 }],
								},
								oneByOne(way),
							];
						}
		}
		expect(failures(cases()).wrong).toEqual([]);
	});

	it('one to twelve pieces: drafted together, one undone and made again, a price agreed lower, discounts', () => {
		const draw = seeded(20_270_102);
		function* cases(): Generator<readonly [Sale, Act[]]> {
			for (const unitPaise of [...NAMED, ...RUPEES, ...PAISE])
				for (let quantity = 1; quantity <= 12; quantity += 1) {
					const sale = { interState: !!draw(2), lines: [{ unitPaise, quantity, rate: draw(RATES.length) }] };
					yield [sale, oneByOne(someWay(quantity, draw))];
					yield [sale, draftedTogether(someWay(quantity, draw), draw)];
					yield [sale, oneUndone(someWay(quantity, draw), draw)];
					if (unitPaise >= 100) yield [sale, withACut(someWay(quantity, draw), draw)];
				}
		}
		expect(failures(cases()).wrong).toEqual([]);
	});

	it('any sale of one to four lines: coupons, balances, delivery, every kind of note, some undone', () => {
		const draw = seeded(20_270_103);
		function* cases(): Generator<readonly [Sale, Act[]]> {
			for (let at = 0; at < 20_000; at += 1) {
				const { sale, acts } = anySale(draw);
				yield [sale, acts];
			}
		}
		const { played, wrong } = failures(cases());
		expect(wrong).toEqual([]);
		expect(played).toBe(20_000);
	});

	it('a coupon and balances on a line of a few pieces', () => {
		const draw = seeded(20_270_104);
		function* cases(): Generator<readonly [Sale, Act[]]> {
			for (const unitPaise of [...NAMED, ...RUPEES])
				for (let quantity = 2; quantity <= 6; quantity += 1)
					yield [
						{
							lines: [{ unitPaise, quantity, rate: draw(RATES.length) }],
							...termsOf(unitPaise * quantity, draw),
						},
						oneByOne(someWay(quantity, draw)),
					];
		}
		expect(failures(cases()).wrong).toEqual([]);
	});

	it('says what is wrong when something is', () => {
		const sale: Sale = { lines: [{ unitPaise: 99_900, quantity: 2, rate: 0 }] };
		const more: Act[] = [
			{ do: 'cut', line: 0, paise: 199_801, as: 0 },
			{ do: 'issue', note: 0 },
		];
		expect(() => playSale(sale, more)).toThrow('note 0: refused, more_than_the_line:SKU-0, more_than_invoiced');
	});
});
