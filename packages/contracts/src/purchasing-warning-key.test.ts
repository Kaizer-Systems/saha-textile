import { describe, expect, it } from 'vitest';

import { purchaseWarningKey } from './purchasing';

describe('purchaseWarningKey (F-09: the admin and the API name a warning the same way)', () => {
	it('joins the code and the line', () => {
		expect(purchaseWarningKey({ code: 'rate_mismatch', lineId: 'pel_1' })).toBe('rate_mismatch:pel_1');
	});

	it('leaves the line blank for a warning on the whole bill', () => {
		expect(purchaseWarningKey({ code: 'lookalike_bill', lineId: null })).toBe('lookalike_bill:');
		expect(purchaseWarningKey({ code: 'lookalike_bill', lineId: '' })).toBe('lookalike_bill:');
	});
});
