import { describe, expect, it } from 'vitest';

import { phoneCodeOptions } from './phone-code-options';

/** The theme's own markup of one line. */
const line = (flag: string, code: string) =>
	`<div class="country"><div class="flag-box"><div class="iti-flag ${flag}"></div></div><span class="dial-code">+${code}</span></div>`;

describe('phoneCodeOptions', () => {
	it('draws a line with the flag’s class and the code, and no flag for a code without a country', () => {
		expect(
			phoneCodeOptions([
				{ phoneCode: '1268', country: 'AG' },
				{ phoneCode: '91', country: null },
			]),
		).toEqual([
			{ value: '1268', label: line('ag', '1268'), data: { class: 'ag', code: '+1268' } },
			{ value: '91', label: line('', '91'), data: { class: '', code: '+91' } },
		]);
	});
});
