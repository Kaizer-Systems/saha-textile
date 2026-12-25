import { describe, expect, it } from 'vitest';

import { purposeKeys, seal, unseal } from '../src/common/sealing';

/** Text kept sealed in the database (a gift card's code, a message waiting to be sent), and what a key change does to it. */

const NOW_KEY = 'a-made-up-token-key-for-this-test-only';
const OLD_KEY = 'the-made-up-key-of-the-month-before';
const settings = (cookies: object, jwt: object = { refreshSecret: 'made-up-refresh-key' }) =>
	({ cookies, jwt }) as unknown as Parameters<typeof purposeKeys>[0];
const keys = (cookies: object, jwt?: object) => purposeKeys(settings(cookies, jwt), 'cards', 'code');

describe('sealed text', () => {
	it('opens again under the same key, and is never the same twice', () => {
		const at = keys({ csrfSecret: NOW_KEY });
		const [one, two] = [seal(at, 'ST-1234 ₹500'), seal(at, 'ST-1234 ₹500')];
		expect(one).not.toBe(two);
		expect(one).not.toContain('1234');
		expect([unseal(at, one), unseal(at, two)]).toEqual(['ST-1234 ₹500', 'ST-1234 ₹500']);
	});

	it('still opens in the days after a planned key change, and is sealed under the new key from then on', () => {
		const before = seal(keys({ csrfSecret: OLD_KEY }), 'ST-1234');
		const during = keys({ csrfSecret: NOW_KEY, csrfSecretPrevious: OLD_KEY });
		expect(during).toHaveLength(2);
		expect(unseal(during, before)).toBe('ST-1234');
		const after = keys({ csrfSecret: NOW_KEY });
		expect(unseal(after, before)).toBeNull();
		expect(unseal(after, seal(during, 'ST-1234'))).toBe('ST-1234');
	});

	it('has one key while the previous one is the current one, and reads the sign-in key where no other is set', () => {
		expect(keys({ csrfSecret: NOW_KEY, csrfSecretPrevious: NOW_KEY })).toHaveLength(1);
		const signIn = keys({}, { refreshSecret: NOW_KEY, refreshSecretPrevious: OLD_KEY });
		expect(signIn).toEqual(keys({ csrfSecret: NOW_KEY, csrfSecretPrevious: OLD_KEY }));
	});

	it('of one purpose does not open under another’s key', () => {
		const other = purposeKeys(settings({ csrfSecret: NOW_KEY }), 'messages', 'code');
		expect(unseal(other, seal(keys({ csrfSecret: NOW_KEY }), 'ST-1234'))).toBeNull();
	});

	it('changed by anyone, or never sealed at all, gives nothing back', () => {
		const at = keys({ csrfSecret: NOW_KEY });
		const parts = seal(at, 'ST-1234').split('.');
		const flipped = parts[3]?.startsWith('A') ? 'B' : 'A';
		expect(unseal(at, [...parts.slice(0, 3), flipped + parts[3]?.slice(1)].join('.'))).toBeNull();
		expect(unseal(at, 'ST-1234')).toBeNull();
		expect(unseal(at, ['v2', ...parts.slice(1)].join('.'))).toBeNull();
	});
});
