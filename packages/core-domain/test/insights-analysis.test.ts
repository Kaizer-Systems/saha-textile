import { describe, expect, it } from 'vitest';

import {
	abcClasses,
	addSums,
	basketPairs,
	boxStats,
	cohortTable,
	itemAt,
	deliveryZone,
	demandScores,
	emptySums,
	gmroi,
	InsightStaleRevisionError,
	growthRate,
	lift,
	mean,
	measureValue,
	median,
	priceVolumeMix,
	quantile,
	ratio,
	repeatGapHistogram,
	restockAdvice,
	rfmSegment,
	rfmSegments,
	safetyStock,
	seasonalEstimate,
	sellThrough,
	standardDeviation,
	stockDays,
	stockOutRuns,
	sum,
	tidy,
	weeksOfCover,
	xyzClass,
} from '../src';

/** Business Insights brief, Deep dive D1–D33: the sums each chart rests on, checked by hand. */

describe('basic statistics', () => {
	it('sums, averages and spreads', () => {
		expect(sum([1, 2, 3])).toBe(6);
		expect(mean([])).toBe(0);
		expect(mean([2, 4])).toBe(3);
		expect(standardDeviation([5])).toBe(0);
		expect(standardDeviation([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
	});

	it('reads quantiles, the median and a box plot', () => {
		expect(quantile([], 0.5)).toBe(0);
		expect(quantile([4, 1, 3, 2], 0.25)).toBeCloseTo(1.75);
		expect(median([3, 1, 2])).toBe(2);
		expect(boxStats([])).toBeNull();
		expect(boxStats([1, 2, 3, 4, 5])).toEqual([1, 2, 3, 4, 5]);
	});

	it('refuses a position that is not there', () => {
		expect(itemAt([1], 0)).toBe(1);
		expect(() => itemAt([1], 3)).toThrow(RangeError);
	});

	it('divides safely', () => {
		expect(ratio(1, 0)).toBeNull();
		expect(ratio(1, 4)).toBe(0.25);
	});
});

describe('D1 price, volume and mix', () => {
	it('splits the change in sales into its three causes', () => {
		const previous = [
			{ key: 'a', pieces: 10, sales: 1000 },
			{ key: 'b', pieces: 0, sales: 0 },
		];
		const current = [
			{ key: 'a', pieces: 12, sales: 1320 },
			{ key: 'c', pieces: 2, sales: 100 },
			{ key: 'b', pieces: 0, sales: 0 },
		];
		const bridge = priceVolumeMix(previous, current);
		expect(bridge.previous).toBe(1000);
		expect(bridge.current).toBe(1420);
		expect(bridge.volume).toBe(400); // 4 more pieces × ₹100 before
		expect(bridge.price).toBe(120); // ₹10 more on each of 12 pieces of a
		expect(bridge.mix).toBe(-100);
	});

	it('reads zero pieces before as no average price', () => {
		expect(priceVolumeMix([], [{ key: 'a', pieces: 1, sales: 50 }])).toEqual({
			previous: 0,
			volume: 0,
			price: 0,
			mix: 50,
			current: 50,
		});
	});
});

describe('D7, D8 ABC and XYZ', () => {
	it('gives A to the sarees that make the first 80% of sales', () => {
		const out = abcClasses([
			{ id: 'c', sales: 5 },
			{ id: 'a', sales: 80 },
			{ id: 'b', sales: 15 },
		]);
		expect(out.map((item) => [item.id, item.abc])).toEqual([
			['a', 'A'],
			['b', 'B'],
			['c', 'C'],
		]);
		expect(itemAt(out, 0).share).toBe(0.8);
		expect(itemAt(out, 2).cumulative).toBeCloseTo(1);
		expect(abcClasses([{ sales: 0 }])[0]).toMatchObject({ share: 0, abc: 'A' });
	});

	it('sorts steadiness into X, Y and Z', () => {
		expect(xyzClass([10, 10, 11, 9])).toBe('X');
		expect(xyzClass([2, 8, 4, 10])).toBe('Y');
		expect(xyzClass([0, 0, 0, 20])).toBe('Z');
		expect(xyzClass([0, 0])).toBe('Z');
	});
});

describe('C restocking', () => {
	it('works out safety stock for a 95% service level', () => {
		expect(safetyStock([1, 3, 1, 3], 4)).toBeCloseTo(1.65 * standardDeviation([1, 3, 1, 3]) * 2);
		expect(safetyStock([2, 2], -3)).toBe(0);
	});

	it('marks a saree red when it sells out before an order can arrive', () => {
		const advice = restockAdvice({ inStock: 6, onOrder: 0, dailyPieces: [1, 1, 1, 1], leadDays: 10 });
		expect(advice).toMatchObject({ perDay: 1, perWeek: 7, daysLeft: 6, reorderPoint: 10, status: 'critical' });
		expect(advice.suggestQty).toBe(46); // 42 days + 10 − 6
	});

	it('marks amber within two weeks of that, and green otherwise', () => {
		expect(
			restockAdvice({ inStock: 20, onOrder: 0, dailyPieces: [1, 1], leadDays: 10, coverWeeks: 2 }).status,
		).toBe('warn');
		expect(
			restockAdvice({ inStock: 40, onOrder: 5, dailyPieces: [1, 1], leadDays: 10, coverWeeks: 2 }),
		).toMatchObject({ status: 'ok', suggestQty: 0 });
	});

	it('treats a saree that does not sell as fine, with nothing to order', () => {
		expect(restockAdvice({ inStock: 3, onOrder: 0, dailyPieces: [0, 0], leadDays: 7 })).toMatchObject({
			daysLeft: null,
			status: 'ok',
			suggestQty: 0,
		});
	});

	it('works out cover, sell-through and GMROI', () => {
		expect(weeksOfCover(20, 4)).toBe(5);
		expect(weeksOfCover(20, 0)).toBeNull();
		expect(sellThrough(30, 40, 20)).toBe(0.5);
		expect(sellThrough(1, 0, 0)).toBeNull();
		expect(gmroi(300, 100)).toBe(3);
	});

	it('finds the stretches with nothing in stock', () => {
		const days = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'];
		expect(stockOutRuns(days, [2, 0, 0, 3, 0, 0])).toEqual([
			{ from: 'd2', to: 'd3' },
			{ from: 'd5', to: 'd6' },
		]);
		expect(stockOutRuns(days, [1, 1, 1, 1, 1, 1])).toEqual([]);
		// Not there yet, in stock, sold out for two days, in stock again.
		const arrived = [null, null, 2, 0, 0, 1];
		expect(stockOutRuns(days, arrived)).toEqual([{ from: itemAt(days, 3), to: itemAt(days, 4) }]);
		expect(stockDays(arrived)).toEqual({ inStock: 2, soldOut: 2 });
	});
});

describe('D20 customer groups', () => {
	it('names each group from the scores', () => {
		expect(rfmSegment(5, 1, 1, 1, 30)).toBe('new');
		expect(rfmSegment(5, 5, 5, 6, 10)).toBe('best');
		expect(rfmSegment(3, 3, 2, 3, 60)).toBe('loyal');
		expect(rfmSegment(1, 3, 5, 3, 400)).toBe('at_risk');
		expect(rfmSegment(1, 1, 2, 1, 400)).toBe('quiet');
		expect(rfmSegment(3, 2, 3, 2, 150)).toBe('nudge');
	});

	it('counts customers and their sales in each group', () => {
		const customers = [
			{ recencyDays: 5, orders: 9, sales: 90000 },
			{ recencyDays: 8, orders: 7, sales: 70000 },
			{ recencyDays: 20, orders: 1, sales: 3000 },
			{ recencyDays: 400, orders: 1, sales: 2000 },
			{ recencyDays: 380, orders: 4, sales: 60000 },
		];
		const out = rfmSegments(customers);
		expect(out.map((segment) => segment.key)).toEqual(['best', 'loyal', 'new', 'nudge', 'at_risk', 'quiet']);
		expect(sum(out.map((segment) => segment.customers))).toBe(5);
		expect(out.find((segment) => segment.key === 'new')?.customers).toBe(1);
		expect(out.find((segment) => segment.key === 'quiet')?.sales).toBe(2000);
	});
});

describe('D21 cohorts and D22 repeat gap', () => {
	it('shares of each first-order month buying again k months later', () => {
		const table = cohortTable(
			[
				{ months: ['2026-09', '2026-10'] },
				{ months: ['2026-09'] },
				{ months: ['2026-10', '2026-11', '2026-09'] },
				{ months: [] },
			],
			'2026-11',
			3,
		);
		expect(table).toEqual([{ month: '2026-09', customers: 3, retained: [2 / 3, 1 / 3, null] }]);
		expect(
			cohortTable([{ months: ['2026-10'] }, { months: ['2026-08'] }], '2026-11').map((row) => row.month),
		).toEqual(['2026-08', '2026-10']);
	});

	it('puts gaps between first and second order into buckets', () => {
		const histogram = repeatGapHistogram([10, 40, 400, 30]);
		expect(histogram[0]).toEqual({ key: '0_30', share: 0.5 });
		expect(histogram[1]).toEqual({ key: '31_60', share: 0.25 });
		expect(histogram[7]).toEqual({ key: 'over_365', share: 0.25 });
		expect(itemAt(repeatGapHistogram([]), 0).share).toBe(0);
	});
});

describe('D14 bought together', () => {
	it('keeps pairs that go together more than by chance', () => {
		const orders = [
			...Array.from({ length: 12 }, () => ['banarasi', 'blouse']),
			...Array.from({ length: 8 }, () => ['tant']),
			...Array.from({ length: 10 }, () => ['tant', 'tant', 'linen']),
			['banarasi'],
		];
		const pairs = basketPairs(orders);
		expect(pairs).toHaveLength(2);
		expect(pairs[0]).toMatchObject({ a: 'banarasi', b: 'blouse', orders: 12 });
		expect(itemAt(pairs, 0).confidence).toBeCloseTo(12 / 13);
		expect(itemAt(pairs, 0).lift).toBeCloseTo((12 * 31) / (13 * 12));
		expect(pairs[1]).toMatchObject({ a: 'linen', b: 'tant', orders: 10 });
		expect(basketPairs(orders, 5, 1)).toHaveLength(0);
		const ties = [
			...Array.from({ length: 10 }, () => ['x', 'y']),
			...Array.from({ length: 10 }, () => ['p', 'q']),
			['z'],
		];
		expect(basketPairs(ties).map((pair) => pair.a)).toEqual(['p', 'x']);
	});
});

describe('D4, D5 lift, growth and estimates', () => {
	it('compares a window with the days before it', () => {
		expect(lift([30, 30], [10, 10])).toBe(2);
		expect(lift([5], [])).toBeNull();
		expect(growthRate(130, 100)).toBeCloseTo(0.3);
		expect(growthRate(5, 0)).toBe(0);
	});

	it('estimates the coming weeks with a widening range', () => {
		const out = seasonalEstimate([100, 100], 0.2, [90, 110]);
		expect(itemAt(out, 0).estimate).toBeCloseTo(120);
		expect(itemAt(out, 1).high - itemAt(out, 1).low).toBeGreaterThan(itemAt(out, 0).high - itemAt(out, 0).low);
		expect(seasonalEstimate([100], 0, [])[0]).toEqual({ estimate: 100, low: 85, high: 115 });
		expect(itemAt(seasonalEstimate([10], 0, [1, 30, 1, 30]), 0).low).toBeGreaterThanOrEqual(0);
	});
});

describe('D31 demand score', () => {
	it('scales each signal against the leader and adds them up', () => {
		const out = demandScores(
			[
				{ id: 'a', parts: { faster: 10, hearts: 4, searches: 0, alerts: 2, soldOut: 0 } },
				{ id: 'b', parts: { faster: 5, hearts: 8, searches: 0, alerts: 0, soldOut: -3 } },
			],
			{ faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
		);
		expect(out[0]).toMatchObject({ id: 'a', score: 25 + 13 + 25 });
		expect(out[1]).toMatchObject({
			id: 'b',
			points: { faster: 13, hearts: 25, searches: 0, alerts: 0, soldOut: 0 },
		});
	});
});

describe('D29 delivery zones', () => {
	it.each([
		['US', 'CA', 'Austin', '73301', 'abroad'],
		['IN', 'IN-WB', 'Kolkata', '700001', 'kolkata'],
		['IN', 'WB', 'Durgapur', '700102', 'kolkata'],
		['IN', 'WB', 'Siliguri', '734001', 'rest_of_bengal'],
		['IN', 'TR', 'Agartala', '799001', 'north_east'],
		['IN', 'MH', 'Mumbai', '400001', 'metro'],
		['IN', 'UP', 'Lucknow', '226001', 'rest_of_india'],
		[null, null, null, null, 'rest_of_india'],
	])('%s %s %s reads as %s', (country, state, city, pin, zone) => {
		expect(deliveryZone(country, state, city, pin)).toBe(zone);
	});
});

describe('the number dictionary', () => {
	const sums = {
		...emptySums(),
		sales: 1050,
		taxable: 1000,
		gst: 50,
		coupon: 20,
		saleDiscount: 30,
		pieces: 3,
		cost: 600,
		orders: 2,
		customers: 2,
		newCustomers: 1,
	};

	it.each([
		['sales', 1050],
		['orders', 2],
		['pieces', 3],
		['aov', 525],
		['customers', 2],
		['newCustomers', 1],
		['discounts', 50],
		['gst', 50],
		['margin', 400],
		['marginPct', 40],
		['cost', 600],
	])('%s', (measure, value) => {
		expect(measureValue(measure as never, sums)).toBe(value);
	});

	it('adds two groups together', () => {
		expect(addSums(sums, sums)).toMatchObject({ sales: 2100, orders: 4, newCustomers: 2 });
	});

	it('reads empty sums as zero', () => {
		expect(measureValue('aov', emptySums())).toBe(0);
		expect(measureValue('marginPct', emptySums())).toBe(0);
		expect(tidy(10.456)).toBe(10.46);
	});
});

describe('stale saves', () => {
	it('names the refusal', () => {
		const error = new InsightStaleRevisionError();
		expect(error).toBeInstanceOf(Error);
		expect(error.message).toBe('stale_revision');
	});
});
