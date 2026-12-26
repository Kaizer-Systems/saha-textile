import type { StockCountLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { soldCostPosting } from '../src/invoicing/stock-adjustment-rules';
import { countReversalLines, countReversalRefusal } from '../src/purchasing/count-reversal';
import {
	countGainKey,
	foundLeft,
	gainLeftINR,
	gainOnINR,
	receiptAgainstCounts,
	takenByBills,
} from '../src/purchasing/late-receipt';

/** The developer's rule of 26 Dec 2026: only what a count found over is set against a bill entered after it. */
const MAY_FIRST = { id: 'may-1', day: '2026-05-01', over: 5 };
const receipt = (over: Partial<Parameters<typeof receiptAgainstCounts<typeof MAY_FIRST>>[0]>) =>
	receiptAgainstCounts({ units: 5, receivedOn: '2026-04-30', counts: [MAY_FIRST], counted: null, ...over });

describe('goods that came before a stock count, billed after it', () => {
	it('are the pieces the count found over', () => {
		expect(receipt({})).toEqual({ asks: null, takes: [{ count: MAY_FIRST, units: 5 }], unseen: null });
	});

	it('come into stock as far as the count found fewer over, and the item is counted again', () => {
		const some = { ...MAY_FIRST, over: 3 };
		expect(receipt({ counts: [some] })).toEqual({
			asks: null,
			takes: [{ count: some, units: 3 }],
			unseen: { count: some, units: 2 },
		});
		// The worked case of the Tant sarees: the books had 5, 5 were counted, and the bill brings 5 more.
		const none = { ...MAY_FIRST, over: 0 };
		expect(receipt({ counts: [none] })).toEqual({ asks: null, takes: [], unseen: { count: none, units: 5 } });
	});

	it('take only their own number, and the rest of what was found over stays found', () => {
		// Metres, in tenths: the count found 12.5 m over and the bill is for 10 m.
		const metres = { ...MAY_FIRST, over: 125 };
		expect(receipt({ units: 100, counts: [metres] })).toEqual({
			asks: null,
			takes: [{ count: metres, units: 100 }],
			unseen: null,
		});
	});

	it('are taken from the earliest count first, and the latest one says what nobody saw', () => {
		const later = { id: 'may-20', day: '2026-05-20', over: 4 };
		expect(receipt({ units: 12, counts: [later, MAY_FIRST] })).toEqual({
			asks: null,
			takes: [
				{ count: MAY_FIRST, units: 5 },
				{ count: later, units: 4 },
			],
			unseen: { count: later, units: 3 },
		});
	});

	it('have nothing to do with a count of an earlier day', () => {
		const before = { ...MAY_FIRST, day: '2026-04-29' };
		expect(receipt({ counts: [before] })).toEqual({ asks: null, takes: [], unseen: null });
		expect(receipt({ counts: [] })).toEqual({ asks: null, takes: [], unseen: null });
	});
});

describe('goods that came on the very day of a count', () => {
	const sameDay = { receivedOn: '2026-05-01' };

	it('are asked about when the count found some over: a day cannot say which was first', () => {
		expect(receipt(sameDay)).toEqual({ asks: MAY_FIRST, takes: [], unseen: null });
	});

	it('are the pieces it found when a person says they were counted', () => {
		expect(receipt({ ...sameDay, units: 8, counted: true })).toEqual({
			asks: null,
			takes: [{ count: MAY_FIRST, units: 5 }],
			unseen: { count: MAY_FIRST, units: 3 },
		});
	});

	it('come into stock as they are when they came after the count', () => {
		expect(receipt({ ...sameDay, counted: false })).toEqual({ asks: null, takes: [], unseen: null });
	});

	it('need no answer when the count found none over: they came after it', () => {
		expect(receipt({ ...sameDay, counts: [{ ...MAY_FIRST, over: 0 }] })).toEqual({
			asks: null,
			takes: [],
			unseen: null,
		});
	});

	it('still meet a later count while the answer is awaited', () => {
		const later = { id: 'may-20', day: '2026-05-20', over: 2 };
		expect(receipt({ ...sameDay, counts: [MAY_FIRST, later] })).toEqual({
			asks: MAY_FIRST,
			takes: [{ count: later, units: 2 }],
			unseen: { count: later, units: 3 },
		});
	});
});

type CameWith = NonNullable<StockCountLine['cameWith']>;
const bill = (units: number, gainINR: number | null): CameWith[number] => ({
	entryId: `pi_${units}`,
	number: `PE/${units}`,
	units,
	goodsOn: '2026-04-30',
	enteredOn: '2026-05-08',
	gainINR,
});

describe('what later bills leave of the pieces found over', () => {
	const found = { difference: 7, valueINR: 1_000 };

	it('is all of them before any bill, with the whole gain', () => {
		expect(takenByBills({})).toEqual({ units: 0, gainINR: 0 });
		expect(foundLeft(found)).toBe(7);
		expect(gainLeftINR(found)).toBe(1_000);
	});

	it('shares the gain by the piece, and the last pieces take what is left, so the paise add up', () => {
		// ₹1,000 on 7: 3 of them are ₹428.57 (3 × 142.857…), 3 more of the 4 left are 571.43 × 3 ÷ 4 = ₹428.57, the last ₹142.86.
		const first = gainOnINR(found, 3);
		const afterFirst = { ...found, cameWith: [bill(3, first)] };
		const second = gainOnINR(afterFirst, 3);
		const afterSecond = { ...found, cameWith: [bill(3, first), bill(3, second)] };
		const last = gainOnINR(afterSecond, 1);
		expect([first, second, last]).toEqual([428.57, 428.57, 142.86]);
		expect(Math.round((first + second + last) * 100)).toBe(100_000);
		expect(foundLeft(afterSecond)).toBe(1);
		expect(gainLeftINR(afterSecond)).toBe(142.86);
	});

	it('is none on a shortage or a line nobody counted', () => {
		expect(foundLeft({ difference: -5, valueINR: -650 })).toBe(0);
		expect(gainOnINR({ difference: -5, valueINR: -650 }, 0)).toBe(0);
		expect(foundLeft({ difference: null, valueINR: null })).toBe(0);
		expect(gainLeftINR({ difference: null, valueINR: null })).toBe(0);
	});

	it('counts a bill whose gain the reader may not see as pieces only', () => {
		expect(takenByBills({ cameWith: [bill(2, null)] })).toEqual({ units: 2, gainINR: 0 });
	});
});

describe('reversing a count whose pieces later bills took', () => {
	const line = (variantId: string, difference: number, valueINR: number, cameWith?: CameWith): StockCountLine => ({
		variantId,
		productId: `p_${variantId}`,
		sku: variantId,
		title: variantId,
		optionsLabel: '',
		imageUrl: null,
		soldBy: 'piece',
		atStart: 5,
		soldDuring: 0,
		expected: 5,
		counted: 5 + difference,
		difference,
		valueINR,
		note: null,
		countedBy: null,
		countedAt: null,
		recount: false,
		beingChecked: 0,
		soldToShip: 0,
		...(cameWith ? { cameWith } : {}),
	});
	const posting = {
		adjustmentNumber: 'SA/1',
		journalNumbers: [],
		itcReversedINR: 0,
		layers: [
			{ variantId: 'found', layerId: 'made', quantity: 5 },
			{ variantId: 'short', layerId: 'old', quantity: 2 },
		],
	};

	it('takes out only what the bills left, at the gain that is left', () => {
		const lines = [line('found', 5, 5_000, [bill(3, 3_000)]), line('short', -2, -400)];
		expect(countReversalLines({ lines, posting })).toEqual([
			{
				variantId: 'found',
				productId: 'p_found',
				quantityDelta: -2,
				valueINR: 2_000,
				layers: [{ layerId: 'made', quantity: 2 }],
			},
			{
				variantId: 'short',
				productId: 'p_short',
				quantityDelta: 2,
				valueINR: 400,
				layers: [{ layerId: 'old', quantity: 2 }],
			},
		]);
	});

	it('leaves out an item whose every piece came with a bill, and is refused when there is nothing else', () => {
		const taken = line('found', 5, 5_000, [bill(2, 2_000), bill(3, 3_000)]);
		expect(countReversalLines({ lines: [taken, line('short', -2, -400)], posting })).toHaveLength(1);
		expect(countReversalRefusal({ status: 'posted', reversal: null, lines: [taken] })).toBe('count_taken_by_bills');
		expect(countReversalRefusal({ status: 'posted', reversal: null, lines: [line('same', 0, 0)] })).toBe(
			'count_changed_nothing',
		);
	});
});

describe('the books of pieces sold before their bill came', () => {
	it('put what they cost more onto the cost of goods sold, off stock', () => {
		// 2 sold at the count's ₹1,000; the bill says ₹1,100: ₹200 more.
		expect(soldCostPosting(200)).toEqual([
			{ role: 'cost_of_goods_sold', debitPaise: 20_000 },
			{ role: 'stock_in_hand', creditPaise: 20_000 },
		]);
	});

	it('put it back when they cost less, and say nothing for no difference', () => {
		expect(soldCostPosting(-150.5)).toEqual([
			{ role: 'stock_in_hand', debitPaise: 15_050 },
			{ role: 'cost_of_goods_sold', creditPaise: 15_050 },
		]);
		expect(soldCostPosting(0)).toEqual([]);
	});

	it('keep a bill and a count under one key', () => {
		expect(countGainKey('pi_1', 'sc_9')).toBe('purchaseEntry:pi_1:count:sc_9');
	});
});
