import { describe, expect, it } from 'vitest';

import { ONCE_KEY_HEADER, OnceKey } from '../src/index';

/** The once-only key as its header carries it: a UUID in double quotes (RFC 9651), read without them. */
describe('the once-only key of a save', () => {
	const uuid = '0b0f7a52-9d5c-4d2b-8f0e-6f0f3a1c2d4e';

	it('is read without its quotes', () => {
		expect(OnceKey.parse(`"${uuid}"`)).toBe(uuid);
	});

	it.each([
		['nothing', undefined],
		['two headers', [`"${uuid}"`, `"${uuid}"`]],
		['a key without quotes', uuid],
		['capital letters', `"${uuid.toUpperCase()}"`],
		['another text', '"save-1"'],
		['more behind it', `"${uuid}";q=1`],
	])('refuses %s', (_name, sent) => {
		expect(OnceKey.safeParse(sent).success).toBe(false);
	});

	it('goes in the header of the draft standard, spelled as Node names headers', () => {
		expect(ONCE_KEY_HEADER).toBe('idempotency-key');
	});
});
