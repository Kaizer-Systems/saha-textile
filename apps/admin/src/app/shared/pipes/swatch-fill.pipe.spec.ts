import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { SwatchFillPipe } from './swatch-fill.pipe';

/** One table for the shop and the admin: each colour list and the drawing both lay over the circle. */
const CASES = JSON.parse(readFileSync('../../scripts/test-support/swatch-cases.json', 'utf8')) as {
	case: string;
	colours: string[];
	drawing: string | null;
}[];

describe('the round swatch of a value of several colours', () => {
	const fill = new SwatchFillPipe();

	it.each(CASES)('$case', ({ colours: [first, ...more], drawing }) => {
		expect(fill.transform(first, more)).toBe(drawing && `url("data:image/svg+xml,${encodeURIComponent(drawing)}")`);
	});

	it('takes a value whose further colours are left out as one of one colour', () => {
		expect(fill.transform('#000000')).toBeNull();
		expect(fill.transform(null, undefined)).toBeNull();
	});
});
