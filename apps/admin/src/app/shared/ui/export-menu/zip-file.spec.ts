import { todayInIndia } from '@saha-textile/core-domain/days';
import { describe, expect, it } from 'vitest';

import { zipFile } from './zip-file';

/** Files put into one zip, read back as an unzipper does: from the list at the end to each file. */

async function unzip(zip: Blob) {
	const bytes = new Uint8Array(await zip.arrayBuffer());
	const view = new DataView(bytes.buffer);
	const two = (at: number) => view.getUint16(at, true);
	const four = (at: number) => view.getUint32(at, true);
	const text = (at: number, length: number) => new TextDecoder().decode(bytes.slice(at, at + length));
	const end = bytes.length - 22;
	expect(four(end)).toBe(0x06054b50);
	const files = [];
	let at = four(end + 16);
	expect(at + four(end + 12)).toBe(end);
	for (let i = 0; i < two(end + 10); i += 1) {
		expect(four(at)).toBe(0x02014b50);
		const [length, name, place] = [four(at + 24), two(at + 28), four(at + 42)];
		expect(four(place)).toBe(0x04034b50);
		// What stands before the file says the same of it as the list does.
		expect(bytes.slice(place + 4, place + 30)).toEqual(bytes.slice(at + 6, at + 32));
		files.push({
			name: text(at + 46, name),
			holds: text(place + 30 + name, length),
			checksum: four(at + 16).toString(16),
			day: [1980 + (two(at + 14) >> 9), (two(at + 14) >> 5) & 15, two(at + 14) & 31],
			clock: [two(at + 12) >> 11, (two(at + 12) >> 5) & 63, 2 * (two(at + 12) & 31)],
			packed: two(at + 10),
		});
		at += 46 + name;
	}
	return files;
}

describe('a zip', () => {
	it('gives every file back as it was put in, under its name, with the checksum an unzipper looks at', async () => {
		const parts = [
			{ name: 'day-book-part-1-of-3.pdf', data: new Blob(['123456789']) },
			{ name: 'day-book-part-2-of-3.pdf', data: new Blob([]) },
			{ name: 'day-book-part-3-of-3.pdf', data: new Blob(['শাড়ি']) },
		];
		// 31 March, 19:37 in London: in India the new year's first day has begun.
		const zip = await zipFile(parts, new Date('2027-03-31T18:37:09.000Z'));
		expect(zip.type).toBe('application/zip');
		const made = { day: [2027, 4, 1], clock: [0, 7, 8], packed: 0 };
		// CRC-32 of "123456789" is the check value its definition gives.
		expect(await unzip(zip)).toEqual([
			{ name: 'day-book-part-1-of-3.pdf', holds: '123456789', checksum: 'cbf43926', ...made },
			{ name: 'day-book-part-2-of-3.pdf', holds: '', checksum: '0', ...made },
			{ name: 'day-book-part-3-of-3.pdf', holds: 'শাড়ি', checksum: expect.any(String), ...made },
		]);
	});

	it('carries the time it was made when none is given', async () => {
		const [file] = await unzip(await zipFile([{ name: 'a.csv', data: new Blob(['a']) }]));
		expect(file?.day).toEqual(todayInIndia().split('-').map(Number));
	});

	it('fails when a file can no longer be read', async () => {
		const gone = Object.assign(new Blob(['a']), { arrayBuffer: () => Promise.reject(new Error('gone')) });
		await expect(zipFile([{ name: 'a.pdf', data: gone }])).rejects.toThrow('gone');
	});
});
