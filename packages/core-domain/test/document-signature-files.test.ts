import { describe, expect, it } from 'vitest';

import { SIGNATURE_MAX_BYTES, pngSize, signatureAt, signatureRefusal } from '../src/documents/index';

/** PD6 (payroll documents brief, approved 2 Dec 2026): a saved signature's file, and which one a document prints. */
describe('saved signatures', () => {
	const png = (width: number, height: number, length = 64) => {
		const bytes = new Uint8Array(length);
		bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
		const view = new DataView(bytes.buffer);
		view.setUint32(16, width);
		view.setUint32(20, height);
		return bytes;
	};

	it('reads a PNG’s size and refuses anything that isn’t the picker’s 900 × 300 cut', () => {
		expect(pngSize(png(900, 300))).toEqual({ width: 900, height: 300 });
		expect(pngSize(new Uint8Array(10))).toBeNull();
		const jpeg = png(900, 300);
		jpeg[0] = 0xff;
		expect(pngSize(jpeg)).toBeNull();
		const noHeader = png(900, 300);
		noHeader[12] = 0x58;
		expect(pngSize(noHeader)).toBeNull();
		expect(signatureRefusal(png(900, 300))).toBeNull();
		expect(signatureRefusal(jpeg)).toBe('not_png');
		expect(signatureRefusal(png(600, 600))).toBe('wrong_size');
		expect(signatureRefusal(png(900, 200))).toBe('wrong_size');
		expect(signatureRefusal(png(900, 300, SIGNATURE_MAX_BYTES + 1))).toBe('too_big');
	});

	it('prints the signature a document was issued with, and today’s for one with no date', () => {
		const block = {
			signatureId: 'dsg_new',
			signatureHistory: [
				{ id: 'dsg_old', from: '2026-11-01T00:00:00.000Z' },
				{ id: null, from: '2026-11-20T00:00:00.000Z' },
				{ id: 'dsg_new', from: '2026-12-01T00:00:00.000Z' },
			],
		};
		expect(signatureAt(block, '2026-11-15T10:00:00.000Z')).toBe('dsg_old');
		expect(signatureAt(block, '2026-11-25T10:00:00.000Z')).toBeNull();
		expect(signatureAt(block, '2026-12-02T10:00:00.000Z')).toBe('dsg_new');
		// Issued before the format had any signature: a blank line, as it printed then.
		expect(signatureAt(block, '2026-10-01T10:00:00.000Z')).toBeNull();
		expect(signatureAt(block)).toBe('dsg_new');
		expect(signatureAt({ signatureId: 'dsg_a' }, '2026-10-01T10:00:00.000Z')).toBe('dsg_a');
		expect(signatureAt({})).toBeNull();
	});
});
