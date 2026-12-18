import { describe, expect, it } from 'vitest';

import { hostedState, merchantApiState, refundState } from '../src/ccavenue/ccavenue-status-map';
import { ccavenueMerchantReference } from '../src/index';

describe('CCAvenue merchant reference edge cases', () => {
	it('keeps a reference that already fits unchanged', () => {
		expect(ccavenueMerchantReference('PR-2026_0001')).toBe('PR-2026_0001');
	});

	it('cuts a long reference to exactly 25 characters', () => {
		expect(ccavenueMerchantReference('A'.repeat(40))).toBe('A'.repeat(25));
		expect(ccavenueMerchantReference('A'.repeat(25))).toHaveLength(25);
	});

	it('turns spaces, slashes and non-Latin letters into hyphens, one per code unit', () => {
		expect(ccavenueMerchantReference('PR 1/2')).toBe('PR-1-2');
		expect(ccavenueMerchantReference('শাড়ি')).toBe('-----');
		expect(ccavenueMerchantReference('a😀b')).toBe('a--b');
	});

	it('replaces before cutting, so the result never exceeds 25 characters', () => {
		const reference = ccavenueMerchantReference(`${'x'.repeat(20)} / ${'y'.repeat(20)}`);
		expect(reference).toHaveLength(25);
		expect(reference).toMatch(/^[A-Za-z0-9_-]{25}$/);
	});

	it('leaves an empty reference empty', () => {
		expect(ccavenueMerchantReference('')).toBe('');
	});
});

describe('CCAvenue status vocabulary edge cases', () => {
	it.each([' Success', 'Success ', 'SUCCESS', 'toString', 'hasOwnProperty'])(
		'never reads the hosted status %j as paid',
		(status) => {
			expect(hostedState(status)).toBe('review');
		},
	);

	it.each([' Shipped', 'shipped', 'valueOf'])('never reads the merchant status %j as captured', (status) => {
		expect(merchantApiState(status, null)).toBe('review');
	});

	it('holds a high fraud rating even on a shipped order', () => {
		expect(merchantApiState('Shipped', 'High')).toBe('review');
		expect(merchantApiState('Refunded', 'High')).toBe('review');
	});

	it.each(['ts-refc', 'TS-REFC ', 'TS-REF', '', 'constructor'])(
		'never reads the refund status %j as completed',
		(status) => {
			expect(refundState(status)).toBe('review');
		},
	);
});
