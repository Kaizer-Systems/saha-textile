import { describe, expect, it } from 'vitest';

import { contentDisposition } from '../src/spaces-storage.adapter.js';

/**
 * The download header built from a staff-typed file name. Whatever the name holds, the header
 * stays one line, both name forms stay quoted or encoded, and the length stays bounded.
 */
describe('contentDisposition edges', () => {
	it('defaults to inline', () => {
		expect(contentDisposition('a.pdf')).toBe(`inline; filename="a.pdf"; filename*=UTF-8''a.pdf`);
	});

	it('uses attachment when asked', () => {
		expect(contentDisposition('a.pdf', 'attachment')).toMatch(/^attachment; /);
	});

	it('cuts a long name to 200 characters in both forms', () => {
		const header = contentDisposition('a'.repeat(250));

		expect(header).toBe(`inline; filename="${'a'.repeat(200)}"; filename*=UTF-8''${'a'.repeat(200)}`);
	});

	it('cuts after removing the characters that never reach the header', () => {
		const header = contentDisposition(`${'"'.repeat(60)}${'b'.repeat(200)}`);

		expect(header).toContain(`filename="${'b'.repeat(200)}"`);
	});

	it.each([
		['a tab', '\t'],
		['a NUL', '\u0000'],
		['DEL', '\u007f'],
	])('keeps %s out of the plain name and percent-encodes it in the UTF-8 name', (_label, character) => {
		const header = contentDisposition(`a${character}b.pdf`);

		expect(header).toContain('filename="a_b.pdf"');
		expect(header).toContain(`filename*=UTF-8''a${encodeURIComponent(character)}b.pdf`);
		expect(header).not.toContain(character);
	});

	it('writes each Bengali letter as one underscore in the plain name', () => {
		const header = contentDisposition('শাড়ি.pdf');

		expect(header).toContain(`filename="${'_'.repeat('শাড়ি'.length)}.pdf"`);
		expect(header).toContain(`filename*=UTF-8''${encodeURIComponent('শাড়ি')}.pdf`);
	});

	it('keeps a semicolon inside the quoted plain name and encodes it in the UTF-8 name', () => {
		const header = contentDisposition('a; filename=evil.exe');

		expect(header).toContain('filename="a; filename=evil.exe"');
		expect(header).toContain(`filename*=UTF-8''a%3B%20filename%3Devil.exe`);
	});

	it('falls back to "file" when nothing is left after cleaning', () => {
		expect(contentDisposition('"\\\r\n')).toBe(`inline; filename="file"; filename*=UTF-8''file`);
	});
});
