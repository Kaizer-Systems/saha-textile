import { describe, expect, it } from 'vitest';

import { BELL_LINES_KEPT, BellLine, BellRead, BellReadRequest } from '../src/admin-bell';

/** What a person read in the admin's bell: each line by what it is about, with the number it said then. */
describe('the bell’s read lines', () => {
	const line = { line: 'stock-late-po_1', count: 1 };

	it('takes a line named by letters, digits and . : _ - only, with a whole number', () => {
		expect(BellLine.parse(line)).toEqual(line);
		for (const bad of [
			{ line: '', count: 1 },
			{ line: '$where', count: 1 },
			{ line: 'two words', count: 1 },
			{ line: 'x'.repeat(161), count: 1 },
			{ line: 'worklist', count: -1 },
			{ line: 'worklist', count: 1.5 },
			{ ...line, words: 'Order late' },
		])
			expect(BellLine.safeParse(bad).success).toBe(false);
	});

	it('marks one line or as many as are kept, never none', () => {
		const lines = (n: number) => ({ lines: Array.from({ length: n }, () => line) });
		expect(
			[0, 1, BELL_LINES_KEPT, BELL_LINES_KEPT + 1].map((n) => BellReadRequest.safeParse(lines(n)).success),
		).toEqual([false, true, true, false]);
		expect(BellRead.parse({ lines: [] })).toEqual({ lines: [] });
	});
});
