import { describe, expect, it } from 'vitest';

import { PriceAdjustmentWrite } from '../src/returns';

/** Owner, 30 Nov 2026 (Q8): a price agreed lower names an amount; a fault of ours names the pieces the buyer keeps. */
describe('Price adjustment: an amount, or our fault', () => {
	const common = { reason: 'A defect', refundTo: 'original_payment' };
	const lines = [{ lineId: 'a', lowerByINR: 300 }];
	const fault = { reason: 'damaged_on_arrival', pieces: [{ lineId: 'a', quantity: 1 }] };
	const taken = (write: Record<string, unknown>) => PriceAdjustmentWrite.safeParse({ ...common, ...write }).success;

	it('takes one or the other, never both and never neither', () => {
		expect(PriceAdjustmentWrite.parse({ ...common, lines }).fault).toBeUndefined();
		expect(PriceAdjustmentWrite.parse({ ...common, fault })).toMatchObject({ lines: [], fault });
		expect(taken({ lines, fault })).toBe(false);
		expect(taken({})).toBe(false);
	});

	it('takes only a fault that is ours, for whole pieces, each line once', () => {
		expect(taken({ fault: { ...fault, reason: 'changed_mind' } })).toBe(false);
		expect(taken({ fault: { ...fault, pieces: [] } })).toBe(false);
		expect(taken({ fault: { ...fault, pieces: [{ lineId: 'a', quantity: 0 }] } })).toBe(false);
		expect(taken({ fault: { ...fault, pieces: [...fault.pieces, ...fault.pieces] } })).toBe(false);
	});
});
