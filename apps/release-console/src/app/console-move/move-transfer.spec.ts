import { createHash, webcrypto } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TransferStopped, base64Of, copyFileName, saveCopy, sendCopy, sha256Hex } from './move-transfer';

import type { MoveCopy } from '@saha-textile/release-console-contracts';

const bytes = new TextEncoder().encode('a console copy, in three parts');
const copy: MoveCopy = {
	id: 'copy-20261206-093012-abc123',
	at: '2026-12-06T09:30:12.000Z',
	bytes: bytes.length,
	sha256: createHash('sha256').update(bytes).digest('hex'),
	parts: 3,
	partBytes: 12,
	tables: {},
	agents: {},
};
const partOf = (n: number) => new Blob([bytes.slice(n * 12, (n + 1) * 12)]);

// jsdom has no SubtleCrypto; the browser's and Node's are the same Web Crypto.
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('the copy travelling through this device (M1 A)', () => {
	it('saves every part as one file, and says how far it is', async () => {
		const seen: string[] = [];
		const saved = vi.fn();
		const file = await saveCopy(
			{ movePart: async (_id, n) => partOf(n) },
			copy,
			(p) => seen.push(`${p.part}/${p.parts} ${p.percent}%`),
			saved,
		);
		expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
		expect(saved).toHaveBeenCalledWith(file, 'copy-20261206-093012-abc123.db.gz');
		expect(seen).toEqual(['1/3 0%', '2/3 40%', '3/3 80%', '3/3 100%']);
		expect(copyFileName(copy)).toBe('copy-20261206-093012-abc123.db.gz');
	});

	it('refuses a copy that did not arrive whole, and stops when told', async () => {
		await expect(
			saveCopy({ movePart: async () => new Blob(['x']) }, copy, () => undefined, vi.fn()),
		).rejects.toThrow('The copy did not arrive whole (3 of 30 bytes); save it again.');
		await expect(
			saveCopy(
				{ movePart: async (_id, n) => partOf(n) },
				copy,
				() => undefined,
				vi.fn(),
				() => true,
			),
		).rejects.toBeInstanceOf(TransferStopped);
	});

	it('hashes and encodes a file as the console checks it', async () => {
		expect(await sha256Hex(new Blob([bytes]))).toBe(copy.sha256);
		expect(await base64Of(new Blob([bytes]))).toBe(Buffer.from(bytes).toString('base64'));
		vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
			this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>);
		});
		await expect(base64Of(new Blob([bytes]))).rejects.toThrow('This device could not read the copy.');
	});

	it('sends a saved copy in parts after its size and hash', async () => {
		const start = vi.fn(async () => ({ id: 'in-20261206-1', parts: 3, partBytes: 12 }));
		const put = vi.fn(async () => ({}));
		const seen: number[] = [];
		const id = await sendCopy({ moveInStart: start, moveInPart: put }, new Blob([bytes]), (p) =>
			seen.push(p.percent),
		);
		expect(id).toBe('in-20261206-1');
		expect(start).toHaveBeenCalledWith(30, copy.sha256);
		expect(put.mock.calls.map((c) => Buffer.from(c[2] as string, 'base64').toString())).toEqual([
			'a console co',
			'py, in three',
			' parts',
		]);
		expect(seen).toEqual([0, 40, 80, 100]);
		await expect(
			sendCopy(
				{ moveInStart: start, moveInPart: put },
				new Blob([bytes]),
				() => undefined,
				() => true,
			),
		).rejects.toBeInstanceOf(TransferStopped);
	});
});
