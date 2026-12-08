import { describe, expect, it } from 'vitest';

import { locationsInUse } from '../src/company/feature-use';

describe('what keeps "More than one location" on (accounts brief J3)', () => {
	it('counts the locations once there are two or more, and none with one or none', () => {
		expect([locationsInUse(4), locationsInUse(2), locationsInUse(1), locationsInUse(0)]).toEqual([4, 2, 0, 0]);
	});
});
