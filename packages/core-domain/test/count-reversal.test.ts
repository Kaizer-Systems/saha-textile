import type { StockCount } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { countReversalLines, countReversalRefusal } from '../src/purchasing/count-reversal';

/** What reversing a posted stock count puts back: each difference turned round, on the layers it touched. */
const line = (variantId: string, difference: number | null, valueINR: number | null) => ({
	variantId,
	productId: `p_${variantId}`,
	sku: variantId,
	title: variantId,
	optionsLabel: '',
	imageUrl: null,
	soldBy: 'piece' as const,
	atStart: 10,
	soldDuring: 0,
	expected: 10,
	counted: difference === null ? null : 10 + difference,
	difference,
	valueINR,
	note: null,
	countedBy: null,
	countedAt: null,
	recount: false,
	beingChecked: 0,
	soldToShip: 0,
});
const lines: StockCount['lines'] = [
	line('short', -5, -650),
	line('over', 2, 300),
	line('same', 0, 0),
	line('blank', null, null),
];
const posting: StockCount['posting'] = {
	adjustmentNumber: 'SA/1',
	journalNumbers: ['JV/1'],
	itcReversedINR: 32.5,
	layers: [
		{ variantId: 'short', layerId: 'old', quantity: 4 },
		{ variantId: 'short', layerId: 'new', quantity: 1 },
		{ variantId: 'over', layerId: 'made', quantity: 2 },
	],
};
const reversal = { adjustmentNumber: 'SA/2', journalNumbers: [], reason: 'typed 5', by: null, byName: 'R', at: '' };

describe('reversing a posted stock count', () => {
	it('turns every difference round, onto exactly the layers it touched, at the value it was posted at', () => {
		const back = countReversalLines({ lines, posting });
		expect(back).toEqual([
			{
				variantId: 'short',
				productId: 'p_short',
				quantityDelta: 5,
				valueINR: 650,
				layers: [
					{ layerId: 'old', quantity: 4 },
					{ layerId: 'new', quantity: 1 },
				],
			},
			{
				variantId: 'over',
				productId: 'p_over',
				quantityDelta: -2,
				valueINR: 300,
				layers: [{ layerId: 'made', quantity: 2 }],
			},
		]);
		// The count and its reversal together move nothing.
		const net = back.reduce((sum, row) => sum + row.quantityDelta, 0);
		expect(net + lines.reduce((sum, row) => sum + (row.difference ?? 0), 0)).toBe(0);
	});

	it('knows no layers on a count posted before they were kept', () => {
		const before = { adjustmentNumber: 'SA/1', journalNumbers: [], itcReversedINR: 0 };
		expect(countReversalLines({ lines, posting: before }).map((row) => row.layers)).toEqual([null, null]);
	});

	it.each([
		['review', lines, null, 'count_not_posted'],
		['posted', lines, reversal, 'count_already_reversed'],
		['posted', [line('same', 0, 0), line('blank', null, null)], null, 'count_changed_nothing'],
		['posted', lines, null, null],
	] as const)('a %s count: %#', (status, rows, done, why) => {
		expect(countReversalRefusal({ status, lines: [...rows], reversal: done })).toBe(why);
	});
});
