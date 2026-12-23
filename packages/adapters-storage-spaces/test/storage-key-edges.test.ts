import { describe, expect, it } from 'vitest';

import { assertValidStorageKey, encodeStorageKeyForUrl } from '../src/index.js';

/**
 * Edge cases of the key guard and the URL encoder, tested directly rather than through the
 * adapter: each limit is checked on both sides, so a guard that drifts by one character (or
 * starts refusing ordinary filenames) fails here.
 */
describe('assertValidStorageKey boundaries', () => {
	it('accepts a key of exactly 1024 characters and refuses 1025', () => {
		expect(() => assertValidStorageKey('a'.repeat(1024))).not.toThrow();
		expect(() => assertValidStorageKey('a'.repeat(1025))).toThrow(/at most 1024/);
	});

	it('refuses an empty key', () => {
		expect(() => assertValidStorageKey('')).toThrow(/must not be empty/);
	});

	it.each([
		['a lone dot segment', 'products/./a.webp'],
		['a key that is only a dot', '.'],
		['a key that is only two dots', '..'],
		['a trailing parent segment written without a slash', 'products/..'.concat('/a')],
	])('refuses %s', (_label, key) => {
		expect(() => assertValidStorageKey(key)).toThrow(/relative path segments/);
	});

	it.each([
		['a dotted filename', 'products/saree..final.webp'],
		['a hidden-style filename', 'products/.thumbnail.webp'],
		['three dots as a segment', 'products/.../a.webp'],
		['a space', 'products/red saree.webp'],
		['a hash and a question mark', 'products/look#1?.webp'],
		['Bengali letters', 'products/শাড়ি.webp'],
		['a single character', 'a'],
	])('accepts %s', (_label, key) => {
		expect(() => assertValidStorageKey(key)).not.toThrow();
	});

	it.each([
		['NUL', 0x00],
		['tab', 0x09],
		['newline', 0x0a],
		['carriage return', 0x0d],
		['unit separator (the last control code)', 0x1f],
		['DEL', 0x7f],
	])('refuses a %s character', (_label, code) => {
		expect(() => assertValidStorageKey(`products/a${String.fromCodePoint(code)}b.webp`)).toThrow(
			/control characters/,
		);
	});

	it('accepts the first printable character after the control range', () => {
		expect(() => assertValidStorageKey(`products/a${String.fromCodePoint(0x20)}b.webp`)).not.toThrow();
	});

	it('checks the leading slash before the empty-segment rule', () => {
		expect(() => assertValidStorageKey('//products/a.webp')).toThrow(/no leading "\/"/);
	});

	it('checks the trailing slash before the empty-segment rule', () => {
		expect(() => assertValidStorageKey('products//')).toThrow(/no trailing "\/"/);
	});

	it('refuses an empty segment in the middle of a key', () => {
		expect(() => assertValidStorageKey('products//a.webp')).toThrow(/empty path segment/);
	});
});

describe('encodeStorageKeyForUrl', () => {
	it('keeps the slashes between segments', () => {
		expect(encodeStorageKeyForUrl('products/2026/a.webp')).toBe('products/2026/a.webp');
	});

	it('escapes the characters a real filename carries, segment by segment', () => {
		expect(encodeStorageKeyForUrl('products/red saree#1?.webp')).toBe('products/red%20saree%231%3F.webp');
	});

	it('escapes a percent sign so an already-encoded name is not decoded twice', () => {
		expect(encodeStorageKeyForUrl('products/50%off.webp')).toBe('products/50%25off.webp');
	});

	it('encodes non-Latin letters as UTF-8', () => {
		expect(encodeStorageKeyForUrl('products/শাড়ি.webp')).toBe(`products/${encodeURIComponent('শাড়ি')}.webp`);
	});

	it('leaves a key of one segment unchanged when nothing needs escaping', () => {
		expect(encodeStorageKeyForUrl('a.webp')).toBe('a.webp');
	});
});
