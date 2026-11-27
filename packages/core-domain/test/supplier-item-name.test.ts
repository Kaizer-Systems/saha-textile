import { describe, expect, it } from 'vitest';

import { supplierItemName } from '../src';

/**
 * Brief 26 B12: a supplier's own wording of an item, kept beside their item codes so their next bill with the same
 * words finds our product: case and spacing never matter, and it never reads as an item code.
 */

describe('a supplier’s wording of an item (B12)', () => {
	it('is the same however the bill spaces or cases it', () => {
		const named = supplierItemName('SILK SAREE  KANJI 5.5M');
		expect(named).toBe('name:silk saree kanji 5.5m');
		expect(supplierItemName('  Silk\tsaree\nKanji   5.5m ')).toBe(named);
	});

	it('is kept apart from an item code of the same letters', () => {
		expect(supplierItemName('BW-77')).toBe('name:bw-77');
		expect(supplierItemName('BW-77')).not.toBe('BW-77');
	});
});
