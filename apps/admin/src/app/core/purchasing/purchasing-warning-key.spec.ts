import { describe, expect, it } from 'vitest';

import { purchaseWarningKey } from './purchasing-format';

describe('purchaseWarningKey (F-09: the Post button names each warning as the API does)', () => {
	it('joins the code and the line, and leaves the line blank for the whole bill', () => {
		expect([
			purchaseWarningKey({ code: 'rate_mismatch', lineId: 'pel_1' }),
			purchaseWarningKey({ code: 'lookalike_bill', lineId: null }),
			purchaseWarningKey({ code: 'lookalike_bill', lineId: '' }),
		]).toEqual(['rate_mismatch:pel_1', 'lookalike_bill:', 'lookalike_bill:']);
	});
});
