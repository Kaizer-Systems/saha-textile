import { describe, expect, it } from 'vitest';

import { CcavenueCipher, CcavenueDecryptionError } from '../src/ccavenue/ccavenue-cipher';
import { formatAmount, parseAmount, parsePairs } from '../src/ccavenue/ccavenue-wire';
import { paypalValue } from '../src/index';
import { TEST_WORKING_KEY } from './support';

/** The exact decimal text of a minor amount, written with integer arithmetic only. */
const exactText = (minor: number): string => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;

describe('money text edge cases', () => {
	it('writes every amount up to ₹2,000 to PayPal with no floating-point drift', () => {
		for (let minor = 0; minor <= 200_000; minor += 1) {
			if (paypalValue(minor) !== exactText(minor))
				throw new Error(`paypalValue(${minor}) = ${paypalValue(minor)}`);
		}
	});

	it.each([1_005, 1_015, 2_675, 999_999, 123_456_789, 999_999_999_999])(
		'writes the half-paise-prone amount %d exactly for PayPal',
		(minor) => {
			expect(paypalValue(minor)).toBe(exactText(minor));
		},
	);

	it('reads back every amount CCAvenue is sent, unchanged', () => {
		for (let minor = 1; minor <= 200_000; minor += 1) {
			const text = formatAmount(minor);
			if (text === null || parseAmount(text) !== minor) throw new Error(`round trip broke at ${minor}`);
		}
		expect(parseAmount(formatAmount(999_999_999_999) ?? '')).toBe(999_999_999_999);
	});

	it('agrees with PayPal on the text of every amount both accept', () => {
		for (const minor of [1, 99, 100, 149_910, 999_999_999_999]) {
			expect(formatAmount(minor)).toBe(paypalValue(minor));
		}
	});

	it('reads a zero amount as 0, which the wire helpers leave to callers to refuse', () => {
		expect(parseAmount('0')).toBe(0);
		expect(parseAmount('0.00')).toBe(0);
		expect(formatAmount(0)).toBeNull();
	});

	it('refuses an amount with a sign, a currency symbol or inner spaces', () => {
		for (const value of ['+1.00', '₹1.00', '1 000.00', '1.0 0', '0x10', 'Infinity', 'NaN']) {
			expect(parseAmount(value)).toBeNull();
		}
	});
});

describe('decrypted pair edge cases', () => {
	it('reads an empty message as no fields', () => {
		expect(parsePairs('')).toEqual({});
	});

	it('refuses a repeated amount even when both copies agree', () => {
		expect(parsePairs('amount=1.00&amount=1.00')).toBeNull();
	});

	it('keeps names case-sensitive, so Amount and amount are two fields', () => {
		expect(parsePairs('amount=1.00&Amount=9.00')).toEqual({ amount: '1.00', Amount: '9.00' });
	});
});

describe('cipher edge cases', () => {
	const cipher = new CcavenueCipher(TEST_WORKING_KEY);

	it('decrypts its own ciphertext written in upper-case hex', () => {
		const text = 'order_id=attempt-1&amount=1499.10&';
		expect(cipher.decrypt(cipher.encrypt(text).toUpperCase())).toBe(text);
	});

	it.each([
		['empty text', ''],
		['half a block', 'ab'.repeat(8)],
		['a block and a half', 'ab'.repeat(24)],
		['hex with a space', `${'ab'.repeat(15)} a`],
	])('refuses %s with the one shared error', (_label, value) => {
		expect(() => cipher.decrypt(value)).toThrow(CcavenueDecryptionError);
	});

	it('pads a message of exactly one block with a whole extra block', () => {
		expect(cipher.encrypt('0123456789abcdef')).toHaveLength(64);
		expect(cipher.encrypt('')).toHaveLength(32);
	});

	it('gives the same text the same ciphertext under the fixed CCAvenue IV', () => {
		expect(cipher.encrypt('amount=1.00&')).toBe(new CcavenueCipher(TEST_WORKING_KEY).encrypt('amount=1.00&'));
	});
});
