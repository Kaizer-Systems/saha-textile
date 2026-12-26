import { describe, expect, it } from 'vitest';

import { phoneCodeOptions } from './phone-code-options';

describe('phoneCodeOptions', () => {
	it('draws a line with the flag’s class and the code, and no flag for a code without a country', () => {
		expect(
			phoneCodeOptions([
				{ phoneCode: '1268', country: 'AG' },
				{ phoneCode: '91', country: null },
			]),
		).toEqual([
			{ value: '1268', label: '+1268', data: { class: 'ag', code: '+1268' } },
			{ value: '91', label: '+91', data: { class: '', code: '+91' } },
		]);
	});
});
