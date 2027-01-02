import { createHash, webcrypto } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { fileMark } from './file-mark';

const PIECE = 16 * 1024 * 1024;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest();

/** The mark a file is known by, so that an upload goes on with the very same file only. */
describe('the mark of a file', () => {
	// The page of the tests has no digest of its own; every browser has one on a secure page, which the admin is.
	beforeAll(() => void vi.stubGlobal('crypto', webcrypto));
	afterAll(() => void vi.unstubAllGlobals());

	it('is made from every byte of it, piece by piece', async () => {
		const bytes = new Uint8Array(PIECE + 5).map((_, at) => at % 251);
		const marks = new Set([await fileMark(new Blob([bytes]))]);
		// Worked out a second time, by another program: the digest of the digests of its pieces.
		const pieces = Buffer.concat([sha(bytes.subarray(0, PIECE)), sha(bytes.subarray(PIECE))]);
		expect([...marks]).toEqual([sha(pieces).toString('hex')]);
		// One byte that is changed anywhere gives another mark, also where one piece ends and the next begins.
		const places = [0, 1_000_003, PIECE - 1, PIECE, PIECE + 4];
		for (const place of places) {
			const changed = bytes.slice();
			changed[place] = 255;
			marks.add(await fileMark(new Blob([changed])));
		}
		expect(marks.size).toBe(places.length + 1);
	}, 60_000);

	it('stays the same for the same bytes under another name', async () => {
		const [one, other] = [new File(['AWB,Freight'], 'a.csv'), new File(['AWB,Freight'], 'b.csv')];
		expect(await fileMark(one)).toBe(await fileMark(other));
		expect(await fileMark(new File(['AWB;Freight'], 'a.csv'))).not.toBe(await fileMark(one));
	});
});
