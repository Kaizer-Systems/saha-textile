/**
 * The smallest ZIP reader and writer a Word file needs (a .docx is a ZIP of XML parts). Written here so the CA
 * questionnaire tools need no package: Node's own zlib deflates and checks each part.
 *
 * The reader trusts nothing in the file: a returned questionnaire comes from outside, so it reads parts into memory
 * only (never onto disk), refuses entries that claim more than `maxBytes`, and reads sizes from the central directory.
 */
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
/** 1 Jan 2026, 00:00 in DOS time: a fixed stamp keeps two builds of the same text byte for byte equal. */
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** A ZIP holding `files` ({ name, data }) in the order given, each part deflated. */
export function writeZip(files) {
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const file of files) {
		const name = Buffer.from(file.name, 'utf8');
		const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
		const packed = deflateRawSync(data);
		const sum = crc32(data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(LOCAL, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6);
		local.writeUInt16LE(8, 8);
		local.writeUInt16LE(0, 10);
		local.writeUInt16LE(DOS_DATE, 12);
		local.writeUInt32LE(sum, 14);
		local.writeUInt32LE(packed.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(0, 28);
		locals.push(local, name, packed);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(CENTRAL, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(8, 10);
		central.writeUInt16LE(0, 12);
		central.writeUInt16LE(DOS_DATE, 14);
		central.writeUInt32LE(sum, 16);
		central.writeUInt32LE(packed.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, name);
		offset += local.length + name.length + packed.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(END, 0);
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

/** The parts of a ZIP, as a map of name to bytes. Throws `not_a_zip` or `zip_too_large` on a file it won't read. */
export function readZip(buffer, maxBytes = 50 * 1024 * 1024) {
	const endAt = findEnd(buffer);
	const count = buffer.readUInt16LE(endAt + 10);
	let at = buffer.readUInt32LE(endAt + 16);
	const parts = new Map();
	for (let index = 0; index < count; index++) {
		if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== CENTRAL) throw new Error('not_a_zip');
		const method = buffer.readUInt16LE(at + 10);
		const packedSize = buffer.readUInt32LE(at + 20);
		const size = buffer.readUInt32LE(at + 24);
		const nameLength = buffer.readUInt16LE(at + 28);
		const extraLength = buffer.readUInt16LE(at + 30);
		const commentLength = buffer.readUInt16LE(at + 32);
		const localAt = buffer.readUInt32LE(at + 42);
		const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
		at += 46 + nameLength + extraLength + commentLength;
		if (size > maxBytes || packedSize > maxBytes) throw new Error('zip_too_large');
		if (localAt + 30 > buffer.length || buffer.readUInt32LE(localAt) !== LOCAL) throw new Error('not_a_zip');
		const dataAt = localAt + 30 + buffer.readUInt16LE(localAt + 26) + buffer.readUInt16LE(localAt + 28);
		const packed = buffer.subarray(dataAt, dataAt + packedSize);
		if (method === 0) parts.set(name, Buffer.from(packed));
		else if (method === 8) parts.set(name, inflateRawSync(packed, { maxOutputLength: maxBytes }));
		else throw new Error('not_a_zip');
	}
	return parts;
}

function findEnd(buffer) {
	for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 22 - 65_535); at--)
		if (buffer.readUInt32LE(at) === END) return at;
	throw new Error('not_a_zip');
}
