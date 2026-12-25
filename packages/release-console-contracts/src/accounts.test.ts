import { describe, expect, it } from 'vitest';

import {
	accountDetailsSchema,
	addAccountSchema,
	findAccountSchema,
	pinSchema,
	savePhotoSchema,
	setPasswordSchema,
	unlockSchema,
} from './accounts.js';

describe('accounts', () => {
	it('keeps an email and a login ID in small letters, without the spaces around them', () => {
		expect(
			accountDetailsSchema.parse({ name: ' Asha Sen ', email: ' Asha@Example.com ', login: ' Asha.Sen ' }),
		).toEqual({ name: 'Asha Sen', email: 'asha@example.com', login: 'asha.sen' });
		const ok = { name: 'Asha', email: 'asha@example.com', login: 'asha' };
		for (const wrong of [
			{ name: '  ' },
			{ email: 'asha' },
			// No @ in a login ID, so what is typed at sign-in is never both; nor one character, a space or another script.
			{ login: 'asha@example.com' },
			{ login: 'a' },
			{ login: 'asha sen' },
			{ login: '.asha' },
		])
			expect(accountDetailsSchema.safeParse({ ...ok, ...wrong }).success).toBe(false);
		expect(addAccountSchema.safeParse(ok).success).toBe(false);
		expect(addAccountSchema.safeParse({ ...ok, pin: '482913' }).success).toBe(true);
	});

	it('signs in an account with its PIN or its password; no account only for the console’s first', () => {
		const account = 'A'.repeat(22);
		expect(unlockSchema.parse({ account, pin: '482913' })).toEqual({ account, pin: '482913' });
		expect(unlockSchema.parse({ password: 'a long password' })).toEqual({
			account: null,
			password: 'a long password',
		});
		expect(unlockSchema.safeParse({ account: '../x', pin: '482913' }).success).toBe(false);
		expect(unlockSchema.safeParse({ account, pin: '48291' }).success).toBe(false);
		expect(findAccountSchema.safeParse({ id: '   ' }).success).toBe(false);
		expect(pinSchema.safeParse({ pin: '48291a' }).success).toBe(false);
		expect(setPasswordSchema.safeParse({ pin: '482913', password: 'short' }).success).toBe(false);
	});

	it('takes a photo as base64 of a small picture only', () => {
		expect(savePhotoSchema.safeParse({ image: '/9j/4AAQ==' }).success).toBe(true);
		expect(savePhotoSchema.safeParse({ image: 'data:image/png;base64,AAAA' }).success).toBe(false);
		expect(savePhotoSchema.safeParse({ image: 'A'.repeat(340_001) }).success).toBe(false);
	});
});
