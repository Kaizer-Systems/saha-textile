import { FormControl } from '@angular/forms';

import { describe, expect, it } from 'vitest';

import { phoneDigits } from './phone-digits';

const wrongIn = (typed: string | null) => Object.keys(new FormControl(typed, phoneDigits).errors ?? {});

describe('phoneDigits', () => {
	it.each(['9830012345', '98300 12345', '+91 98300-12345', '+44 (0)7700 900.123', '৯৮৩০০ ১২৩৪৫', '', null])(
		'takes %s',
		(typed) => expect(wrongIn(typed)).toEqual([]),
	);

	it.each(['call me', '98300x12345', 'asha@example.test', '98300/12345'])('says that %s is not a number', (typed) =>
		expect(wrongIn(typed)).toEqual(['pattern']),
	);
});
