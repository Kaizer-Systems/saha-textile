import { indiaStampOf } from '@saha-textile/core-domain/days';

/** A finished file and the name it has inside the zip. */
export interface ZipPart {
	name: string;
	data: Blob;
}

/** The checksum a zip keeps of each file (CRC-32), which an unzipper compares with what it read. */
function checksum(bytes: Uint8Array): number {
	let crc = 0xffff_ffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb8_8320 : crc >>> 1;
	}
	return (crc ^ 0xffff_ffff) >>> 0;
}

/** Numbers as a zip writes them, the lowest byte first: `[how many bytes, the number]`. */
function written(...numbers: [bytes: 2 | 4, value: number][]): Uint8Array<ArrayBuffer> {
	const all = new ArrayBuffer(numbers.reduce((sum, [bytes]) => sum + bytes, 0));
	const view = new DataView(all);
	let at = 0;
	for (const [bytes, value] of numbers) {
		if (bytes === 2) view.setUint16(at, value, true);
		else view.setUint32(at, value, true);
		at += bytes;
	}
	return new Uint8Array(all);
}

/** The version of the zip format an unzipper must know: 2.0, the oldest in use. */
const VERSION = 20;

/**
 * Files put into one zip as they are, without compressing them again: a PDF and an Excel file are compressed already. They
 * are read one at a time for their checksum, and the zip is made of the files themselves, not of copies. A zip keeps the
 * day and clock of each file without a time zone: India's, as everywhere.
 */
export async function zipFile(parts: readonly ZipPart[], at = new Date()): Promise<Blob> {
	const stamp = indiaStampOf(at);
	const read = (from: number, to: number) => Number(stamp.slice(from, to));
	// Counted from 1980, and in steps of two seconds.
	const day = ((read(0, 4) - 1980) << 9) | (read(5, 7) << 5) | read(8, 10);
	const time = (read(11, 13) << 11) | (read(14, 16) << 5) | (read(17, 19) >> 1);
	const files: BlobPart[] = [];
	const list: Uint8Array<ArrayBuffer>[] = [];
	let place = 0;
	for (const { name: called, data } of parts) {
		const name = new TextEncoder().encode(called);
		// What stands before the file, and again in the list at the end: no flags, kept as it is, when, checksum, sizes.
		const about: [2 | 4, number][] = [
			[2, VERSION],
			[2, 0],
			[2, 0],
			[2, time],
			[2, day],
			[4, checksum(new Uint8Array(await data.arrayBuffer()))],
			[4, data.size],
			[4, data.size],
			[2, name.length],
			[2, 0],
		];
		const before = written([4, 0x0403_4b50], ...about);
		files.push(before, name, data);
		// No remark, the first disk, no attributes, and where the file begins.
		list.push(written([4, 0x0201_4b50], [2, VERSION], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, place]), name);
		place += before.length + name.length + data.size;
	}
	const { length } = parts;
	const listed = list.reduce((sum, bytes) => sum + bytes.length, 0);
	const end = written([4, 0x0605_4b50], [2, 0], [2, 0], [2, length], [2, length], [4, listed], [4, place], [2, 0]);
	return new Blob([...files, ...list, end], { type: 'application/zip' });
}
