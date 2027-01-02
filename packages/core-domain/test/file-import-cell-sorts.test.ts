import { describe, expect, it } from 'vitest';

import { columnHabits, fitsItsColumns, lacksAFilledOne, sortOf } from '../src/index';

describe('what stands in a cell', () => {
	it('is told by its signs alone', () => {
		const sorts: Record<string, readonly string[]> = {
			digits: ['7', ' 12 ', "'0091", '1234567'],
			long: ['12345678', "'410020034005"],
			amount: ['2.5', '1,23,456', '₹250', 'Rs. 90.00', '-45', '(45.00)', '1250/-'],
			day: [
				'02/01/2027',
				'2027-01-02',
				'2.1.27',
				'02-Jan-2027',
				'2 January 27',
				'2jan2027',
				'2027-01-02T10:30:00Z',
			],
			words: ['Nila Sen', 'তাঁত', 'late', 'n/a at the door'],
			mixed: ['SR1001', '12 Park Street', '0.5 kg', '12%', '1.2E+03', '২৫০', '12ABC3456', '10:30', '12,50'],
		};
		for (const [sort, cells] of Object.entries(sorts))
			for (const cell of cells) expect([cell, sortOf(cell)]).toEqual([cell, sort]);
		for (const cell of ['', '  ', '-', '—', '...', 'N/A', 'n.a.', 'NA', 'nil', 'NULL', 'None'])
			expect([cell, sortOf(cell)]).toEqual([cell, null]);
	});
});

describe('what the first rows show of each column', () => {
	it('takes the sorts from rows with all their cells alone', () => {
		const rows = [
			['SR1', 'Nila', '250.00', ''],
			['410020034005', 'Anu', '90', 'late'],
			// One cell was left out: the amount stands under the name.
			['SR3', '80.00', 'late'],
		];
		expect(columnHabits(rows, 4, 4)).toEqual({
			sorts: [['long', 'mixed'], ['words'], ['amount', 'digits'], ['words']],
			filled: [0, 1, 2],
		});
		// Columns behind the last name of the heading aren't looked at.
		expect(columnHabits([['SR1', '5', '']], 2, 3)).toEqual({ sorts: [['mixed'], ['digits']], filled: [0, 1] });
		expect(columnHabits([], 2, 2)).toEqual({ sorts: [[], []], filled: [] });
	});

	it('calls a column filled that hardly any row goes without', () => {
		const filled = (rows: number, without: number) =>
			columnHabits(
				Array.from({ length: rows }, (_, at) => ['SR1', at < without ? '' : '5']),
				2,
				2,
			).filled.includes(1);
		expect([filled(1, 0), filled(1, 1), filled(2, 1), filled(3, 1), filled(3, 2)]).toEqual([
			true,
			false,
			true,
			true,
			false,
		]);
		expect([filled(100, 10), filled(100, 11), filled(2500, 50), filled(2500, 51)]).toEqual([
			true,
			false,
			true,
			false,
		]);
	});
});

describe('a row measured by them', () => {
	const habits = (...sorts: Parameters<typeof fitsItsColumns>[1]['sorts']) => ({ sorts, filled: [0, 2] });

	it('fits where each cell is of a sort its column holds, or may be one of them', () => {
		const list = habits(['mixed'], ['words'], ['amount'], []);
		expect(fitsItsColumns(['SR1', 'Nila', '90', 'anything', 'at all'], list)).toBe(true);
		expect(fitsItsColumns(['SR1', '', 'N/A'], list)).toBe(true);
		expect(fitsItsColumns(['SR1', '250.00'], list)).toBe(false);
		expect(fitsItsColumns(['SR1', 'Nila', 'late'], list)).toBe(false);
		// Each pair by hand: what the column holds, what may stand there and what may not.
		const pairs: [Parameters<typeof habits>[0], string[], string[]][] = [
			[['digits'], ['2', '2.5', '12A'], ['Nila', '02/01/2027', '410020034005']],
			[['amount'], ['2', '2.50'], ['Nila', '02/01/2027', '410020034005', 'SR1']],
			[['long'], ['410020034005', 'SR1'], ['Nila', '2', '2.50', '02/01/2027']],
			[['day'], ['2 Jan 2027'], ['Nila', '2', '2.50', '410020034005', 'SR1']],
			[['words'], ['Nila', '12 Park Street'], ['2', '2.50', '410020034005', '02/01/2027']],
			[['mixed'], ['SR1', 'Nila', '1002', '410020034005'], ['2.50', '02/01/2027']],
			[
				['day', 'words'],
				['Nila', '2 Jan 2027'],
				['2', '2.50'],
			],
		];
		for (const [holds, may, mayNot] of pairs) {
			for (const cell of may)
				expect([holds, cell, fitsItsColumns([cell], habits(holds))]).toEqual([holds, cell, true]);
			for (const cell of mayNot)
				expect([holds, cell, fitsItsColumns([cell], habits(holds))]).toEqual([holds, cell, false]);
		}
	});

	it('lacks one where a filled column has nothing for it, unless it is blank', () => {
		expect(lacksAFilledOne(['SR1', '', '90'], habits())).toBe(false);
		expect(lacksAFilledOne(['SR1', '90'], habits())).toBe(true);
		expect(lacksAFilledOne(['SR1', '90', ' '], habits())).toBe(true);
		expect(lacksAFilledOne(['', '90', '5'], habits())).toBe(true);
		expect(lacksAFilledOne(['', ' '], habits())).toBe(false);
	});
});
