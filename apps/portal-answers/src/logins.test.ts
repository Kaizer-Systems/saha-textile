import { describe, expect, it } from 'vitest';

import { LOGINS, PIN } from '../test/kit.js';
import { LOGIN_ID, ROLE_LABELS, hashPin, normalId, packLogins, pinMatches, unpackLogins } from './logins.js';

const line = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('a PIN', () => {
	it('is kept as a salted one-way hash that only the same PIN matches', () => {
		const first = hashPin(PIN);
		expect(first).toMatch(/^argon2id\$19456\$2\$1\$/);
		expect(first).not.toContain(PIN);
		expect(hashPin(PIN)).not.toBe(first);
		expect(pinMatches(PIN, first)).toBe(true);
		expect(pinMatches('204817', first)).toBe(false);
		expect(pinMatches('', first)).toBe(false);
	});
});

describe('a login ID', () => {
	it('is found however it was typed, and may be an email', () => {
		expect(normalId('  Super Admin ')).toBe('superadmin');
		expect(normalId('Owner@Example.test')).toBe('owner@example.test');
		for (const id of ['superadmin', 'a1', 'asha.roy', 'accounts@example.test'])
			expect(LOGIN_ID.test(id)).toBe(true);
		for (const id of ['', 'a', '-asha', 'asha roy', 'Asha', 'two@@example.test'])
			expect(LOGIN_ID.test(id)).toBe(false);
	});

	it('says who each role is', () => {
		expect(ROLE_LABELS).toEqual({ developer: 'the developer', owner: 'the owner', ca: 'the CA' });
	});
});

describe('the list on one line', () => {
	it('comes back as it was, with nothing a shell or Compose would read into', () => {
		const packed = packLogins(LOGINS);
		expect(packed).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(unpackLogins(`${packed}\n`)).toEqual(LOGINS);
	});

	it('is refused, without repeating it, when it is broken, holds a plain PIN, or two people share a name', () => {
		const [dev, owner] = LOGINS;
		if (dev === undefined || owner === undefined) throw new Error('no logins');
		expect(() => unpackLogins('not json')).toThrow(/cannot be read/);
		expect(() => unpackLogins(line([{ ...dev, pin: PIN }]))).toThrow(/a PIN hash made by/);
		expect(() => unpackLogins(line([dev, { ...owner, email: dev.email }]))).toThrow(/share a login ID or an email/);
		expect(() => unpackLogins(line([dev, { ...owner, id: 'x@y.test', email: dev.id }]))).toThrow(
			/an email address/,
		);
		expect(() => unpackLogins(line([owner]))).toThrow(/one login at least is a developer/);
		expect(() => packLogins([])).toThrow(/one login at least is a developer/);
	});
});
