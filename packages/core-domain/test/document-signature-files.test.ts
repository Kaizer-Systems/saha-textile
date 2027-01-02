import type { DocumentBlock } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	SIGNATURE_MAX_BYTES,
	pngSize,
	signatureAt,
	signatureRefusal,
	signaturesOnSwitch,
} from '../src/documents/index';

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

	describe('on a format that is switched on', () => {
		const NOW = '2027-01-05T06:00:00.000Z';
		const sign = (over: Partial<DocumentBlock> = {}): DocumentBlock =>
			({ id: 'b_sign', type: 'signature', fields: ['signatory'], ...over }) as DocumentBlock;
		const note = { id: 'b_note', type: 'note', fields: [] } as unknown as DocumentBlock;
		const signer = (blocks: DocumentBlock[] | null) =>
			(blocks ?? []).find((block) => block.type === 'signature') as DocumentBlock;

		it('keeps the signatures the document was issued with until now, then signs with its own', () => {
			const off = [
				note,
				sign({
					id: 'b_old',
					signatureId: 'dsg_b',
					signatureHistory: [
						{ id: 'dsg_a', from: '2026-11-01T00:00:00.000Z' },
						{ id: 'dsg_b', from: '2026-12-01T00:00:00.000Z' },
					],
				}),
			];
			// A copy's own history began on the day of the copy: the papers before it were signed on the other format.
			const on = [
				sign({ signatureId: 'dsg_c', signatureHistory: [{ id: 'dsg_c', from: '2027-01-02T00:00:00.000Z' }] }),
				note,
			];
			const switched = signaturesOnSwitch(off, on, NOW);
			expect(switched?.[1]).toBe(note);
			expect(signer(switched).signatureId).toBe('dsg_c');
			expect(signatureAt(signer(switched), '2026-11-15T10:00:00.000Z')).toBe('dsg_a');
			expect(signatureAt(signer(switched), '2026-12-15T10:00:00.000Z')).toBe('dsg_b');
			expect(signatureAt(signer(switched), '2027-01-03T10:00:00.000Z')).toBe('dsg_b');
			expect(signatureAt(signer(switched), '2027-01-06T10:00:00.000Z')).toBe('dsg_c');
		});

		it('keeps a signature stamped before histories were kept, and the blank line of a format without one', () => {
			const stamped = signaturesOnSwitch([sign({ signatureId: 'dsg_a' })], [sign()], NOW);
			expect(signatureAt(signer(stamped), '2026-06-01T00:00:00.000Z')).toBe('dsg_a');
			expect(signatureAt(signer(stamped), '2027-02-01T00:00:00.000Z')).toBeNull();
			const unsigned = signaturesOnSwitch([note], [sign({ signatureId: 'dsg_c' })], NOW);
			expect(signatureAt(signer(unsigned), '2026-06-01T00:00:00.000Z')).toBeNull();
			expect(signatureAt(signer(unsigned), '2027-02-01T00:00:00.000Z')).toBe('dsg_c');
		});

		it('reads the block that prints, and changes nothing where nobody ever signed or nothing is signed now', () => {
			const hidden = sign({ id: 'b_hidden', hidden: true, signatureId: 'dsg_x' });
			const shown = sign({ signatureId: 'dsg_a' });
			const switched = signaturesOnSwitch([hidden, shown], [hidden, shown], NOW);
			expect(switched?.[0]).toBe(hidden);
			expect(switched?.[1]?.signatureHistory?.map(({ id }) => id)).toEqual(['dsg_a', 'dsg_a']);
			// A hidden one keeps them too, so they are there when it is shown again.
			expect(signer(signaturesOnSwitch([shown], [hidden], NOW)).signatureHistory).toHaveLength(2);
			expect(signaturesOnSwitch([sign()], [sign()], NOW)).toBeNull();
			expect(signaturesOnSwitch([shown], [note], NOW)).toBeNull();
		});
	});
});
